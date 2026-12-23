import { CasingCache } from '~/casing.ts';
import { Column } from '~/column.ts';
import { entityKind, is } from '~/entity.ts';
import type { MigrationConfig, MigrationMeta } from '~/migrator.ts';
import { Param, SQL, sql } from '~/sql/sql.ts';
import type { Placeholder, QueryWithTypings, SQLChunk } from '~/sql/sql.ts';
import { Subquery } from '~/subquery.ts';
import { Table } from '~/table.ts';
import { type Casing, orderSelectedFields, type UpdateSet } from '~/utils.ts';
import { ClickHouseColumn } from './columns/common.ts';
import type { ClickHouseDeleteConfig } from './query-builders/delete.ts';
import type { ClickHouseInsertConfig } from './query-builders/insert.ts';
import type { ClickHouseSelectConfig, SelectedFieldsOrdered } from './query-builders/select.types.ts';
import type { ClickHouseUpdateConfig } from './query-builders/update.ts';
import type { ClickHouseSession } from './session.ts';
import { ClickHouseTable } from './table.ts';

export interface ClickHouseDialectConfig {
	casing?: Casing;
}

export class ClickHouseDialect {
	static readonly [entityKind]: string = 'ClickHouseDialect';

	/** @internal */
	readonly casing: CasingCache;

	constructor(config?: ClickHouseDialectConfig) {
		this.casing = new CasingCache(config?.casing);
	}

	async migrate(
		migrations: MigrationMeta[],
		session: ClickHouseSession,
		config: Omit<MigrationConfig, 'migrationsSchema'>,
	): Promise<void> {
		const migrationsTable = config.migrationsTable ?? '__drizzle_migrations';
		const migrationTableCreate = sql`
			create table if not exists ${sql.identifier(migrationsTable)} (
				hash String,
				created_at UInt64
			) engine = MergeTree order by created_at
		`;
		await session.execute(migrationTableCreate);

		const dbMigrations = await session.all<{
			created_at: string;
		}>(
			sql`select created_at from ${sql.identifier(migrationsTable)} order by created_at desc limit 1`,
		);

		const lastDbMigration = dbMigrations[0];

		for (const migration of migrations) {
			if (!lastDbMigration || Number(lastDbMigration.created_at) < migration.folderMillis) {
				for (const stmt of migration.sql) {
					await session.execute(sql.raw(stmt));
				}
				await session.execute(
					sql`insert into ${sql.identifier(migrationsTable)} (\`hash\`, \`created_at\`) values(${migration.hash}, ${migration.folderMillis})`,
				);
			}
		}
	}

	escapeName(name: string): string {
		return `\`${name.replace(/`/g, '``')}\``;
	}

	escapeParam(num: number): string {
		return `{p${num}:__type__}`;
	}

	escapeString(str: string): string {
		return `'${str.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
	}

	sqlToQuery(sql: SQL, invokeSource?: 'indexes' | undefined): QueryWithTypings {
		const query = sql.toQuery({
			casing: this.casing,
			escapeName: this.escapeName,
			escapeParam: this.escapeParam,
			escapeString: this.escapeString,
			invokeSource,
		});

		let querySql = query.sql;
		for (const [i, param] of query.params.entries()) {
			querySql = querySql.replace(`{p${i}:__type__}`, `{p${i}:${clickHouseParamType(param)}}`);
		}

		return { ...query, sql: querySql };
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
									return sql.identifier(this.casing.getColumnCasing(c));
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
					chunk.push(sql.identifier(this.casing.getColumnCasing(field)));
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

	buildSelectQuery({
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
	}: ClickHouseSelectConfig): SQL {
		const fieldsList = fieldsFlat ?? orderSelectedFields<ClickHouseColumn>(fields);
		const isSingleTable = !joins || joins.length === 0;
		const selection = this.buildSelection(fieldsList, { isSingleTable });

		const distinctSql = distinct ? sql` distinct` : undefined;

		const tableSql = table;

		const joinsArray: SQL[] = [];
		if (joins) {
			for (const [index, joinMeta] of joins.entries()) {
				if (index === 0) {
					joinsArray.push(sql` `);
				}
				const table = joinMeta.table;
				const onSql = joinMeta.on ? sql` on ${joinMeta.on}` : undefined;

				if (is(table, ClickHouseTable)) {
					const tableName = table[Table.Symbol.Name];
					const tableSchema = table[Table.Symbol.Schema];
					const origTableName = table[Table.Symbol.OriginalName];
					const alias = tableName === origTableName ? undefined : joinMeta.alias;
					joinsArray.push(
						sql`${sql.raw(joinMeta.joinType)} join ${
							tableSchema ? sql`${sql.identifier(tableSchema)}.` : undefined
						}${sql.identifier(origTableName)}${alias && sql` ${sql.identifier(alias)}`}${onSql}`,
					);
				} else {
					joinsArray.push(
						sql`${sql.raw(joinMeta.joinType)} join ${table}${onSql}`,
					);
				}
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

		return sql`select${distinctSql} ${selection} from ${tableSql}${joinsSql}${whereSql}${groupBySql}${havingSql}${orderBySql}${limitSql}${offsetSql}`;
	}

	buildInsertQuery({
		table,
		values: valuesOrSelect,
		select,
	}: ClickHouseInsertConfig): SQL {
		const valuesSqlList: ((SQLChunk | SQL)[] | SQL)[] = [];
		const columns: Record<string, ClickHouseColumn> = table[Table.Symbol.Columns];
		const colEntries: [string, ClickHouseColumn][] = Object.entries(columns).filter(
			([_, col]) => !col.shouldDisableInsert(),
		);

		const insertOrder = colEntries.map(([, column]) => sql.identifier(this.casing.getColumnCasing(column)));

		if (select) {
			const select = valuesOrSelect as SQL;
			valuesSqlList.push(select);
		} else {
			const values = valuesOrSelect as Record<string, Param | SQL>[];
			valuesSqlList.push(sql.raw('values '));

			for (const [valueIndex, value] of values.entries()) {
				const valueList: (SQLChunk | SQL)[] = [];
				for (const [fieldName, col] of colEntries) {
					const colValue = value[fieldName];
					if (
						colValue === undefined
						|| (is(colValue, Param) && colValue.value === undefined)
					) {
						if (col.defaultFn !== undefined) {
							const defaultFnResult = col.defaultFn();
							const defaultValue = is(defaultFnResult, SQL)
								? defaultFnResult
								: sql.param(defaultFnResult, col);
							valueList.push(defaultValue);
						} else if (!col.default && col.onUpdateFn !== undefined) {
							const onUpdateFnResult = col.onUpdateFn();
							const newValue = is(onUpdateFnResult, SQL)
								? onUpdateFnResult
								: sql.param(onUpdateFnResult, col);
							valueList.push(newValue);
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

		return sql`insert into ${table} ${insertOrder} ${valuesSql}`;
	}

	buildUpdateSet(table: Table, set: UpdateSet): SQL {
		const tableColumns = table[Table.Symbol.Columns];

		const columnNames = Object.keys(tableColumns).filter(
			(colName) =>
				set[colName] !== undefined
				|| tableColumns[colName]?.onUpdateFn !== undefined,
		);

		const setSize = columnNames.length;
		return sql.join(
			columnNames.flatMap((colName, i) => {
				const col = tableColumns[colName]!;

				const onUpdateFnResult = col.onUpdateFn?.();
				const value = set[colName]
					?? (is(onUpdateFnResult, SQL)
						? onUpdateFnResult
						: sql.param(onUpdateFnResult, col));
				const res = sql`${sql.identifier(this.casing.getColumnCasing(col))} = ${value}`;

				if (i < setSize - 1) {
					return [res, sql.raw(', ')];
				}
				return [res];
			}),
		);
	}

	buildUpdateQuery({ table, set, where }: ClickHouseUpdateConfig): SQL {
		const setSql = this.buildUpdateSet(table, set);
		const whereSql = where ? sql` where ${where}` : sql` where 1`;
		return sql`alter table ${table} update ${setSql}${whereSql} settings mutations_sync = 1`;
	}

	buildDeleteQuery({ table, where }: ClickHouseDeleteConfig): SQL {
		const whereSql = where ? sql` where ${where}` : sql` where 1`;
		return sql`delete from ${table}${whereSql}`;
	}
}

function clickHouseParamType(value: unknown): string {
	if (value === null || value === undefined) {
		return 'Nullable(String)';
	}
	switch (typeof value) {
		case 'string':
			return 'String';
		case 'number':
			return Number.isInteger(value) ? 'Int64' : 'Float64';
		case 'bigint':
			return 'Int64';
		case 'boolean':
			return 'Bool';
		case 'object':
			if (value instanceof Date) {
				return 'DateTime64(3)';
			}
			if (Array.isArray(value)) {
				const first = value.find((item) => item !== null && item !== undefined);
				return `Array(${first === undefined ? 'String' : clickHouseParamType(first)})`;
			}
			return 'String';
		default:
			return 'String';
	}
}
