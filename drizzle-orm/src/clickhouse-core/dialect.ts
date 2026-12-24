import type { CodecsCollection } from '~/codecs.ts';
import { DrizzleError } from '~/errors.ts';
import { CodecsCollection as CodecsCollectionImpl } from '~/codecs.ts';
import { Column } from '~/column.ts';
import { entityKind, is } from '~/entity.ts';
import { Param, SQL, sql, unqualifyColumns } from '~/sql/sql.ts';
import type { JsonArray, JsonObject, Placeholder, Query, SQLChunk } from '~/sql/sql.ts';
import { Subquery } from '~/subquery.ts';
import { makeDefaultRqbMapper, type BuildRelationalQueryConfig, type BuildRelationalQueryResult, type RelationalRowsMapperGenerator } from '~/relations.ts';
import { buildClickHouseRelationalQuery } from './relational-query.ts';
import { makeDefaultQueryMapper, type RowsMapperGenerator } from '~/utils.ts';
import { Table } from '~/table.ts';
import { orderSelectedFields, type UpdateSet } from '~/utils.ts';
import { aliasedTableSQL, aliasedViewSQL } from '~/alias.ts';
import { ViewBaseConfig } from '~/view-common.ts';
import { ClickHouseViewBase } from './view-base.ts';
import { ClickHouseColumn } from './columns/common.ts';
import { ClickHouseNested } from './columns/complex.ts';
import type { ClickHouseDeleteConfig } from './query-builders/delete.ts';
import type { ClickHouseInsertConfig } from './query-builders/insert.ts';
import type { ClickHouseSelectConfig, SelectedFieldsOrdered } from './query-builders/select.types.ts';
import type { ClickHouseUpdateConfig } from './query-builders/update.ts';
import { ClickHouseTable } from './table.ts';

export class ClickHouseDialect {
	static readonly [entityKind]: string = 'ClickHouseDialect';

	readonly codecs: CodecsCollection<string> = new CodecsCollectionImpl<string>('clickhouse', (type) => type);

	readonly mapperGenerators: {
		rows: RowsMapperGenerator;
		relationalRows: RelationalRowsMapperGenerator;
	} = {
		rows: makeDefaultQueryMapper,
		relationalRows: makeDefaultRqbMapper,
	};

	escapeName(name: string): string {
		return `\`${name.replace(/`/g, '``')}\``;
	}

	escapeParam(num: number, value: unknown): string {
		return `{p${num}:${clickHouseParamType(value)}}`;
	}

	escapeString(str: string): string {
		return `'${str.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
	}

	buildJsonObject(object: JsonObject): SQLChunk[] {
		const chunks: SQLChunk[] = [sql`map(`];
		let first = true;
		for (const key in object.selection) {
			if (!first) chunks.push(sql`, `);
			first = false;
			chunks.push(sql.raw(this.escapeString(key)));
			chunks.push(sql`, `);
			chunks.push(object.selection[key] as SQLChunk);
		}
		chunks.push(sql`)`);
		return chunks;
	}

	buildJsonArray(array: JsonArray): SQLChunk[] {
		return [sql`[`, array.item as SQLChunk, sql`]`];
	}

	sqlToQuery(sql: SQL, invokeSource?: 'indexes' | 'mssql-check' | 'mssql-view-with-schemabinding' | undefined): Query {
		return sql.toQuery({
			escapeName: this.escapeName,
			escapeParam: this.escapeParam,
			escapeString: this.escapeString,
			buildJsonObject: this.buildJsonObject,
			buildJsonArray: this.buildJsonArray,
			codecs: this.codecs,
			invokeSource,
		});
	}

	/**
	 * Builds selection SQL with provided fields/expressions.
	 *
	 * If `isSingleTable` is true, then columns won't be prefixed with table name.
	 */
	private buildSelection(
		fields: SelectedFieldsOrdered,
		{ isSingleTable = false }: { isSingleTable?: boolean } = {},
	): SQL {
		const columnsLen = fields.length;

		const chunks = fields.flatMap(({ field }, i) => {
			const chunk: SQLChunk[] = [];

			if (is(field, SQL.Aliased) && field.isSelectionField) {
				chunk.push(sql.identifier(field.fieldAlias));
			} else if (is(field, SQL.Aliased) || is(field, SQL)) {
				const query = is(field, SQL.Aliased) ? field.sql : field;

				if (isSingleTable) {
					chunk.push(
						new SQL(
							query.queryChunks.map((c) => {
								if (is(c, ClickHouseColumn)) {
									return sql.identifier(c.name);
								}
								return c;
							}),
						),
					);
				} else {
					chunk.push(query);
				}

				if (is(field, SQL.Aliased)) {
					chunk.push(sql` as ${sql.identifier(field.fieldAlias)}`);
				}
			} else if (is(field, Column)) {
				if (isSingleTable) {
					chunk.push(sql.identifier(field.name));
				} else {
					chunk.push(field);
				}
			} else if (is(field, Subquery)) {
				const entries = Object.entries(field._.selectedFields) as [string, SQL.Aliased | Column | SQL][];

				if (entries.length === 1) {
					const entry = entries[0]![1];

					const fieldDecoder = is(entry, SQL)
						? entry.decoder
						: is(entry, Column)
						? { mapFromDriverValue: (v: any) => entry.mapFromDriverValue(v) }
						: entry.sql.decoder;

					if (fieldDecoder) {
						field._.sql.decoder = fieldDecoder;
					}
				}
				chunk.push(field);
			}

			if (i < columnsLen - 1) {
				chunk.push(sql`, `);
			}

			return chunk;
		});

		return sql.join(chunks);
	}

	private buildLimit(limit: number | Placeholder | undefined): SQL | undefined {
		if (limit === undefined) {
			return undefined;
		}
		if (typeof limit === 'number') {
			return limit >= 0 ? sql` limit ${sql.raw(String(limit))}` : undefined;
		}
		return sql` limit ${limit}`;
	}

	private buildOffset(offset: number | Placeholder | undefined): SQL | undefined {
		if (offset === undefined) {
			return undefined;
		}
		if (typeof offset === 'number') {
			return offset >= 0 ? sql` offset ${sql.raw(String(offset))}` : undefined;
		}
		return sql` offset ${offset}`;
	}

	private buildOrderBy(
		orderBy: (ClickHouseColumn | SQL | SQL.Aliased)[] | undefined,
	): SQL | undefined {
		return orderBy && orderBy.length > 0
			? sql` order by ${sql.join(orderBy, sql`, `)}`
			: undefined;
	}

	buildWithCTE(queries: Subquery[] | undefined): SQL | undefined {
		if (!queries?.length) return undefined;

		const queriesLen = queries.length;
		const withSqlChunks: SQLChunk[] = new Array(queriesLen + 1);
		let writeIdx = 0;
		withSqlChunks[writeIdx++] = sql.raw('with ');

		for (let i = 0; i < queriesLen; ++i) {
			const w = queries[i]!;
			const comma = i < queriesLen - 1 ? sql.raw(', ') : sql.raw(' ');
			withSqlChunks[writeIdx++] = sql`${sql.identifier(w._.alias)} as (${w._.sql})${comma}`;
		}

		return new SQL(withSqlChunks);
	}

	buildSelectQuery({
		withList,
		fields,
		fieldsFlat,
		where,
		having,
		table,
		joins,
		orderBy,
		groupBy,
		limit,
		offset,
		distinct,
		setOperators,
		comment,
	}: ClickHouseSelectConfig): SQL {
		const fieldsList = fieldsFlat ?? orderSelectedFields<ClickHouseColumn>(fields, undefined, this.codecs);
		const isSingleTable = !joins || joins.length === 0;
		const selection = this.buildSelection(fieldsList, { isSingleTable });

		const withSql = this.buildWithCTE(withList);

		const distinctSql = distinct ? sql` distinct` : undefined;

		const tableSql = (() => {
			if (is(table, ClickHouseTable) && table[Table.Symbol.IsAlias]) return aliasedTableSQL(table);
			if (is(table, ClickHouseViewBase) && table[ViewBaseConfig].isAlias) return aliasedViewSQL(table as any);
			return table;
		})();

		const joinsArray: SQL[] = [];
		if (joins) {
			for (const [index, joinMeta] of joins.entries()) {
				if (index === 0) {
					joinsArray.push(sql` `);
				}
				const joinedTable = joinMeta.table;
				const onSql = joinMeta.on ? sql` on ${joinMeta.on}` : undefined;
				const tableSql = is(joinedTable, ClickHouseTable) && joinedTable[Table.Symbol.IsAlias]
					? aliasedTableSQL(joinedTable)
					: is(joinedTable, ClickHouseViewBase) && joinedTable[ViewBaseConfig].isAlias
					? aliasedViewSQL(joinedTable as any)
					: joinedTable;
				joinsArray.push(
					sql`${sql.raw(joinMeta.joinType)} join ${tableSql}${onSql}`,
				);
				if (index < joins.length - 1) {
					joinsArray.push(sql` `);
				}
			}
		}
		const joinsSql = sql.join(joinsArray);

		const whereSql = where ? sql` where ${where}` : undefined;

		const groupBySql = groupBy && groupBy.length > 0
			? sql` group by ${sql.join(groupBy, sql`, `)}`
			: undefined;

		const havingSql = having ? sql` having ${having}` : undefined;

		const orderBySql = this.buildOrderBy(orderBy);

		const limitSql = this.buildLimit(limit);

		const offsetSql = this.buildOffset(offset);

		const commentSql = comment ? sql` ${comment}` : undefined;

		let query = sql`select${distinctSql} ${selection} from ${tableSql}${joinsSql}${whereSql}${groupBySql}${havingSql}${orderBySql}${limitSql}${offsetSql}${commentSql}`;

		if (setOperators && setOperators.length > 0) {
			query = this.buildSetOperations(query, fieldsList, setOperators);
		}

		return withSql ? sql`${withSql}${query}` : query;
	}

	buildSetOperations(
		leftSelect: SQL,
		leftSelection: SelectedFieldsOrdered,
		setOperators: ClickHouseSelectConfig['setOperators'],
	): SQL {
		const outputSelection = leftSelection.map((it) => ({ ...it }));
		for (let i = 0; i < setOperators.length; ++i) {
			const setOperator = setOperators[i];
			if (!setOperator) {
				throw new Error('Cannot pass undefined values to any set operator');
			}

			leftSelect = this.buildSetOperationQuery({ leftSelect, setOperator });
			const rightSelection = orderSelectedFields<ClickHouseColumn>(
				setOperator.rightSelect.getSelectedFields(),
				undefined,
				this.codecs,
			);
			for (let j = 0; j < outputSelection.length; ++j) {
				const l = outputSelection[j]!;
				const lPath = l.path.join('.');
				const r = rightSelection.find((e) => e.path.join('.') === lPath)!;
				const lc = l.codecOverride ?? l.column?.codec;
				const rc = r?.codecOverride ?? r?.column?.codec;
				outputSelection[j]!.codecOverride = lc && rc ? lc : lc;
			}
		}

		return leftSelect;
	}

	buildSetOperationQuery({
		leftSelect,
		setOperator: { type, isAll, rightSelect, limit, orderBy, offset },
	}: {
		leftSelect: SQL;
		setOperator: ClickHouseSelectConfig['setOperators'][number];
	}): SQL {
		const orderBySql = this.buildSetOrderBy(orderBy);

		const limitSql = limit === undefined
			? undefined
			: typeof limit === 'number'
			? sql` limit ${sql.raw(String(limit))}`
			: sql` limit ${limit}`;

		const offsetSql = offset === undefined
			? undefined
			: typeof offset === 'number'
			? sql` offset ${sql.raw(String(offset))}`
			: sql` offset ${offset}`;

		const operatorChunk = sql.raw(`${type}${isAll ? ' all' : ' distinct'}`);
		const unionSql = sql`${leftSelect} ${operatorChunk} ${rightSelect.getSQL()}`;

		// ClickHouse attaches a trailing ORDER BY / LIMIT to the last branch of a UNION.
		// Wrapping the whole set operation makes them apply to the combined result.
		if (orderBySql || limitSql || offsetSql) {
			return sql`select * from (${unionSql})${orderBySql}${limitSql}${offsetSql}`;
		}
		return unionSql;
	}

	private buildSetOrderBy(
		orderBy: (ClickHouseColumn | SQL | SQL.Aliased)[] | undefined,
	): SQL | undefined {
		if (!orderBy || orderBy.length === 0) return undefined;
		const orderByValues = orderBy.map((singleOrderBy) => {
			if (is(singleOrderBy, ClickHouseColumn)) {
				return sql.identifier(singleOrderBy.name);
			}
			if (is(singleOrderBy, SQL)) {
				return unqualifyColumns(singleOrderBy);
			}
			if (is(singleOrderBy, SQL.Aliased)) {
				return sql.identifier(singleOrderBy.fieldAlias);
			}
			return singleOrderBy;
		});
		return sql` order by ${sql.join(orderByValues, sql`, `)}`;
	}

	buildInsertQuery({
		withList,
		table,
		values: valuesOrSelect,
		select,
	}: ClickHouseInsertConfig): { sql: SQL; generatedIds: Record<string, unknown>[] } {
		const valuesSqlList: ((SQLChunk | SQL)[] | SQL)[] = [];
		const columns: Record<string, ClickHouseColumn> = table[Table.Symbol.Columns];
		const colEntries: [string, ClickHouseColumn][] = Object.entries(columns).filter(
			([_, col]) => !col.shouldDisableInsert(),
		);
		const insertEntries: {
			fieldName: string;
			column: ClickHouseColumn;
			subKey?: string;
			subColumn?: ClickHouseColumn;
			insertName: string;
		}[] = colEntries.flatMap(([fieldName, col]): {
			fieldName: string;
			column: ClickHouseColumn;
			subKey?: string;
			subColumn?: ClickHouseColumn;
			insertName: string;
		}[] => {
			if (is(col, ClickHouseNested)) {
				return col.subColumns.map(({ key, column, name }) => ({
					fieldName,
					column: col,
					subKey: key,
					subColumn: column,
					insertName: name,
				}));
			}
			return [{ fieldName, column: col, insertName: col.name }];
		});

		const insertOrder = insertEntries.map((entry) => sql.identifier(entry.insertName));

		if (select) {
			if (insertEntries.some((entry) => entry.subColumn)) {
				throw new Error(
					'INSERT ... SELECT is not supported for tables with nested() columns; insert values or select the flattened subcolumns manually',
				);
			}
			const select = valuesOrSelect as SQL;
			valuesSqlList.push(select);
		} else {
			const values = valuesOrSelect as Record<string, Param | SQL>[];
			valuesSqlList.push(sql.raw('values '));

			for (const [valueIndex, value] of values.entries()) {
				const valueList: (SQLChunk | SQL)[] = [];
				for (const entry of insertEntries) {
					const { fieldName, column: col, subKey, subColumn } = entry;
					const colValue = value[fieldName];
					const isMissing = colValue === undefined || (is(colValue, Param) && colValue.value === undefined);

					if (subColumn && is(col, ClickHouseNested)) {
						if (isMissing) {
							const defaultSource = col.defaultFn !== undefined
								? col.defaultFn
								: !col.default && col.onUpdateFn !== undefined
								? col.onUpdateFn
								: undefined;
							if (defaultSource) {
								const defaultValue = defaultSource();
								if (is(defaultValue, SQL)) {
									valueList.push(defaultValue);
									continue;
								}
								if (defaultValue !== null && typeof defaultValue === 'object') {
									const flattened = col.flattenValue(defaultValue);
									valueList.push(new Param(flattened[subKey!] ?? [], subColumn));
									continue;
								}
							}
							valueList.push(sql`default`);
							continue;
						}
						if (!is(colValue, Param)) {
							throw new Error(
								`Nested column "${col.name}" in table "${table[Table.Symbol.Name]}" only supports values (an array of row objects or an object of field arrays) in INSERT`,
							);
						}
						const rawValue = colValue.value;
						if (rawValue === null || typeof rawValue !== 'object') {
							throw new Error(
								`Nested column "${col.name}" expects an array of row objects or an object of field arrays`,
							);
						}
						const flattened = col.flattenValue(rawValue);
						valueList.push(new Param(flattened[subKey!] ?? [], subColumn));
						continue;
					}

					if (isMissing) {
						const fallback = this.getInsertDefaultValue(col);
						if (fallback) {
							valueList.push(fallback);
						} else {
							valueList.push(sql`default`);
						}
					} else {
						valueList.push(colValue);
					}
				}

				valuesSqlList.push(valueList);
				if (valueIndex < values.length - 1) {
					valuesSqlList.push(sql`, `);
				}
			}
		}

		const valuesSql = sql.join(valuesSqlList);
		const withSql = this.buildWithCTE(withList);

		return {
			sql: sql`${withSql}insert into ${table} ${insertOrder} ${valuesSql}`,
			generatedIds: [],
		};
	}

	private getInsertDefaultValue(col: ClickHouseColumn): Param | SQL | undefined {
		if (col.defaultFn !== undefined) {
			const defaultFnResult = col.defaultFn();
			return is(defaultFnResult, SQL) ? defaultFnResult : sql.param(defaultFnResult, col);
		}
		if (!col.default && col.onUpdateFn !== undefined) {
			const onUpdateFnResult = col.onUpdateFn();
			return is(onUpdateFnResult, SQL) ? onUpdateFnResult : sql.param(onUpdateFnResult, col);
		}
		return undefined;
	}

	buildUpdateSet(table: Table, set: UpdateSet): SQL {
		const tableColumns = table[Table.Symbol.Columns];

		const columnNames = Object.keys(tableColumns).filter(
			(colName) =>
				set[colName] !== undefined
				|| tableColumns[colName]?.onUpdateFn !== undefined,
		);

		const assignments: SQL[] = [];
		for (const colName of columnNames) {
			const col = tableColumns[colName]!;

			const onUpdateFnResult = col.onUpdateFn?.();
			const value = set[colName]
				?? (is(onUpdateFnResult, SQL)
					? onUpdateFnResult
					: sql.param(onUpdateFnResult, col));

			if (is(col, ClickHouseNested)) {
				if (!is(value, Param)) {
					throw new Error(
						`Nested column "${col.name}" in UPDATE only supports values (an array of row objects or an object of field arrays)`,
					);
				}
				const rawValue = value.value;
				if (rawValue !== null && typeof rawValue !== 'object') {
					throw new Error(
						`Nested column "${col.name}" expects an array of row objects or an object of field arrays`,
					);
				}
				const flattened = col.flattenValue(rawValue);
				for (const { key, column, name } of col.subColumns) {
					assignments.push(
						sql`${sql.identifier(name)} = ${new Param(flattened[key] ?? [], column)}`,
					);
				}
				continue;
			}

			assignments.push(sql`${sql.identifier(col.name)} = ${value}`);
		}

		return sql.join(assignments, sql`, `);
	}

	buildUpdateQuery({ withList, table, set, where }: ClickHouseUpdateConfig): SQL {
		if (withList?.length) {
			throw new DrizzleError({
				message: 'ClickHouse does not support leading WITH clauses on ALTER TABLE ... UPDATE; use subqueries instead',
			});
		}
		const setSql = this.buildUpdateSet(table, set);
		const whereSql = where ? sql` where ${where}` : sql` where 1`;
		return sql`alter table ${table} update ${setSql}${whereSql} settings mutations_sync = 1`;
	}

	buildDeleteQuery({ withList, table, where }: ClickHouseDeleteConfig): SQL {
		if (withList?.length) {
			throw new DrizzleError({
				message: 'ClickHouse does not support leading WITH clauses on DELETE; use subqueries instead',
			});
		}
		const whereSql = where ? sql` where ${where}` : sql` where 1`;
		return sql`delete from ${table}${whereSql}`;
	}

	buildRelationalQuery(config: Omit<BuildRelationalQueryConfig, 'through'>): BuildRelationalQueryResult {
		return buildClickHouseRelationalQuery(this, config);
	}

}

function clickHouseParamType(value: unknown): string {
	if (value === null || value === undefined) {
		return 'Nullable(String)';
	}
	if (typeof value === 'string') {
		return 'String';
	}
	if (typeof value === 'number') {
		if (Number.isNaN(value) || !Number.isFinite(value)) return 'Float64';
		return Number.isSafeInteger(value) ? 'Int64' : 'Float64';
	}
	if (typeof value === 'bigint') {
		if (value > 9223372036854775807n || value < -9223372036854775808n) {
			return 'Int128';
		}
		return 'Int64';
	}
	if (typeof value === 'boolean') {
		return 'Bool';
	}
	if (value instanceof Date) {
		return 'DateTime64(3)';
	}
	if (value instanceof Uint8Array) {
		return 'String';
	}
	if (value instanceof Map) {
		const entries = [...value.entries()];
		if (entries.length === 0) return 'Map(String, String)';
		const keys = entries.map(([k]) => clickHouseParamType(k));
		const values = entries.map(([, v]) => clickHouseParamType(v));
		return `Map(${unifyClickHouseParamTypes(keys)}, ${unifyClickHouseParamTypes(values)})`;
	}
	if (value instanceof Set) {
		return clickHouseArrayParamType([...value]);
	}
	if (Array.isArray(value)) {
		return clickHouseArrayParamType(value);
	}
	if (typeof value === 'object') {
		// Plain objects and unknown objects are sent as JSON-compatible strings by the client.
		return 'String';
	}
	return 'String';
}

function unifyClickHouseParamTypes(types: string[]): string {
	const unique = [...new Set(types)];
	if (unique.length === 0) return 'String';
	if (unique.length === 1) return unique[0]!;
	const nullable = unique.includes('Nullable(String)') && unique.length === 2 && types.includes('Nullable(String)');
	if (nullable) {
		const other = unique.find((it) => it !== 'Nullable(String)')!;
		return other.startsWith('Nullable(') ? other : `Nullable(${other})`;
	}
	const numbers = new Set(['Int8', 'Int16', 'Int32', 'Int64', 'UInt8', 'UInt16', 'UInt32', 'UInt64', 'Int128', 'UInt128', 'Int256', 'UInt256', 'Float32', 'Float64', 'BFloat16']);
	if (unique.every((it) => numbers.has(it))) {
		if (unique.some((it) => it.startsWith('Float') || it === 'BFloat16')) return 'Float64';
		if (unique.some((it) => it.startsWith('UInt'))) return 'Int128';
		return 'Int64';
	}
	return 'String';
}

function clickHouseArrayParamType(values: unknown[]): string {
	if (values.length === 0) return 'Array(String)';
	const hasNull = values.some((it) => it === null || it === undefined);
	const nonNull = values.filter((it) => it !== null && it !== undefined);
	const inner = nonNull.length === 0 ? 'String' : unifyClickHouseParamTypes(nonNull.map((it) => clickHouseParamType(it)));
	const nullableInner = hasNull && !inner.startsWith('Nullable(') ? `Nullable(${inner})` : inner;
	return `Array(${nullableInner})`;
}
