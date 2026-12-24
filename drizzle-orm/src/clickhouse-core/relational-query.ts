import { aliasedTable as aliasedTableFn } from '~/alias.ts';
import { Column } from '~/column.ts';
import { entityKind, is } from '~/entity.ts';
import { DrizzleError } from '~/errors.ts';
import {
	collectSubquery,
	EmptyFilter,
	getTableAsAliasSQL,
	operators,
	relationalQueryWhereToSQL,
	relationsFilterToSQL,
	relationsOrderToSQL,
	type AnyOne,
	type AnyRelation,
	type BuildRelationalQueryConfig,
	type BuildRelationalQueryResult,
	type BuildQueryResult,
	type DBQueryConfigRoot,
	type RelationalWithSubqueries,
	type TableRelationalConfig,
	type TablesRelationalConfig,
} from '~/relations.ts';
import { SQL, sql, type SQLChunk, type SQLWrapper } from '~/sql/sql.ts';
import { Subquery } from '~/subquery.ts';
import { Qualifier, Table, TableColumns } from '~/table.ts';
import { ViewBaseConfig } from '~/view-common.ts';
import { View } from '~/view.ts';
import type { ClickHouseColumn } from './columns/common.ts';
import type { ClickHouseDialect } from './dialect.ts';
import type { ClickHouseDatabase } from './db.ts';
import type { ClickHouseQueryResultHKT, ClickHouseSession } from './session.ts';
import type { ClickHouseTable } from './table.ts';
import { ClickHouseViewBase } from './view-base.ts';

class ClickHouseEntityKind {
	static readonly [entityKind]: string = 'ClickHouseEntityKind';
}

type SchemaEntry = ClickHouseTable | ClickHouseViewBase | Subquery | View | Table;

function getEntryFields(entry: SchemaEntry): Record<string, unknown> {
	if (is(entry, View)) return entry[ViewBaseConfig].selectedFields as Record<string, unknown>;
	if (is(entry, Subquery)) return entry._.selectedFields as Record<string, unknown>;
	return entry[TableColumns] as Record<string, unknown>;
}

function getRelationFieldName(field: { _: { column: unknown; key: string } }): string {
	const column = field._.column;
	const kind = (column as any)?.constructor?.[entityKind];
	if (is(column as any, Column)) return (column as Column).name;
	if (kind === 'SQL.Aliased' || (column as any)?.fieldAlias !== undefined) return (column as any).fieldAlias;
	return field._.key;
}

function relationColumnExpr(alias: string, field: { _: { column: unknown; key: string } }): SQL {
	return sql`${sql.identifier(alias)}.${sql.identifier(getRelationFieldName(field))}`;
}

function tableColumnExpr(alias: string, column: Column): SQL {
	return sql`${sql.identifier(alias)}.${sql.identifier(column.name)}`;
}

function sqlLiteral(dialect: { escapeString: (value: string) => string }, value: string): SQL {
	return sql.raw(dialect.escapeString(value));
}

function buildJsonExpr(
	dialect: ClickHouseDialect,
	entries: NodeEntry[],
	prefix: string,
): SQL {
	const parts: SQL[] = [sqlLiteral(dialect, '{')];
	for (let i = 0; i < entries.length; ++i) {
		const entry = entries[i]!;
		if (i > 0) parts.push(sqlLiteral(dialect, ','));
		parts.push(sqlLiteral(dialect, `${JSON.stringify(entry.key)}:`));
		const fieldAlias = `__v${i}`;
		if (entry.kind === 'field') {
			parts.push(
				sql`ifNull(toJSONString(${sql.raw(prefix)}${sql.identifier(fieldAlias)}), ${sqlLiteral(dialect, 'null')})`,
			);
		} else {
			parts.push(sql`${sql.raw(prefix)}${sql.identifier(fieldAlias)}`);
		}
	}
	parts.push(sqlLiteral(dialect, '}'));
	return sql`concat(${sql.join(parts, sql.raw(', '))})`;
}

type NodeEntry = {
	key: string;
	kind: 'field' | 'relation';
	expr: SQL;
	selection: BuildRelationalQueryResult['selection'][number];
};

export interface ClickHouseRelationalQueryBuilderConfig {
	schema: TablesRelationalConfig;
	table: SchemaEntry;
	tableConfig: TableRelationalConfig;
	queryConfig?: any;
	mode: 'first' | 'many';
}

export function buildClickHouseRelationalQuery(
	dialect: ClickHouseDialect,
	{
		schema,
		table,
		tableConfig,
		queryConfig,
		mode,
	}: BuildRelationalQueryConfig,
): BuildRelationalQueryResult {
	const collector: RelationalWithSubqueries = { subqueries: new Map() };
	const ctx = { aliasCounter: 0, depth: 0, path: '' };

	const rootAlias = `d0`;
	const node = buildNode({
		dialect,
		schema,
		table,
		tableConfig,
		queryConfig,
		mode,
		alias: rootAlias,
		depth: 0,
		errorPath: '',
		collector,
		ctx,
	});

	const params = queryConfig === true ? undefined : queryConfig;
	const projection = node.entries.map((entry, index) => sql`${entry.expr} as ${sql.identifier(`__c${index}`)}`);
	const selectSql = sql`select ${sql.join(projection, sql`, `)}`;

	const fromSql = sql.join(node.fromChunks, sql` `);
	const whereSql = node.whereChunks.length > 0 ? sql` where ${new SQL(node.whereChunks)}` : undefined;
	const orderSql = node.orderByChunks && node.orderByChunks.length > 0
		? sql` order by ${new SQL(node.orderByChunks)}`
		: undefined;
	const limitSql = typeof node.limit === 'number'
		? sql` limit ${sql.raw(String(node.limit))}`
		: node.limit !== undefined
		? sql` limit ${node.limit}`
		: undefined;
	const offsetSql = typeof node.offset === 'number'
		? sql` offset ${sql.raw(String(node.offset))}`
		: node.offset !== undefined
		? sql` offset ${node.offset}`
		: undefined;
	const commentSql = params?.comment ? sql` ${sql.comment(params.comment)}` : undefined;

	const withSql = dialect.buildWithCTE([...collector.subqueries.values()]);
	const body = sql`${selectSql} from ${fromSql}${whereSql}${orderSql}${limitSql}${offsetSql}${commentSql}`;
	const finalSql = withSql ? sql`${withSql}${body}` : body;

	return {
		sql: finalSql,
		selection: node.selection,
	};
}

interface BuildNodeArgs {
	dialect: ClickHouseDialect;
	schema: TablesRelationalConfig;
	table: SchemaEntry;
	tableConfig: TableRelationalConfig;
	queryConfig?: any;
	mode: 'first' | 'many';
	alias: string;
	depth: number;
	errorPath: string;
	collector: RelationalWithSubqueries;
	ctx: { aliasCounter: number; depth: number; path: string };
	baseFromChunks?: SQLChunk[];
	extraWhere?: SQLChunk[];
}

interface BuiltNode {
	entries: NodeEntry[];
	selection: BuildRelationalQueryResult['selection'];
	fromChunks: SQLChunk[];
	whereChunks: SQLChunk[];
	orderByChunks: SQLChunk[] | undefined;
	limit: number | any | undefined;
	offset: number | any | undefined;
}

function buildNode(args: BuildNodeArgs): BuiltNode {
	const {
		dialect,
		schema,
		table,
		tableConfig,
		queryConfig,
		mode,
		alias,
		depth,
		errorPath,
		collector,
		ctx,
		baseFromChunks,
		extraWhere,
	} = args;
	const params = queryConfig === true ? undefined : queryConfig;
	const aliasedTable = aliasedTableFn(table as any, alias) as any;
	const aliased = is(aliasedTable, View) || is(aliasedTable, ClickHouseViewBase)
		? aliasedTable
		: aliasedTable;
	const fromChunks: SQLChunk[] = baseFromChunks
		? [...baseFromChunks]
		: [...getTableAsAliasSQL(aliased as any, [])];

	const entries: NodeEntry[] = [];
	const selection: BuildRelationalQueryResult['selection'] = [];
	const fieldsMap = getEntryFields(table) as Record<string, unknown>;
	const columnsConfig = params?.columns as Record<string, boolean | undefined> | undefined;

	const selectedKeys: string[] = [];
	if (!columnsConfig) {
		selectedKeys.push(...Object.keys(fieldsMap));
	} else {
		let hasTrue = false;
		for (const [key, value] of Object.entries(columnsConfig)) {
			if (value === true) {
				hasTrue = true;
				if (Object.prototype.hasOwnProperty.call(fieldsMap, key)) selectedKeys.push(key);
			}
		}
		if (!hasTrue) {
			for (const key of Object.keys(fieldsMap)) {
				if (columnsConfig[key] === false) continue;
				selectedKeys.push(key);
			}
		}
	}

	for (const key of selectedKeys) {
		const field = fieldsMap[key];
		if (field === undefined) continue;
		let expr: SQL;
		let meta: BuildRelationalQueryResult['selection'][number];

		if (is(field, Column)) {
			expr = tableColumnExpr(alias, field as Column);
			meta = {
				key,
				field: field as ClickHouseColumn,
				fieldType: 'Column',
				codec: undefined,
				arrayDimensions: (field as any).dimensions,
			};
		} else if (is(field, SQL.Aliased)) {
			expr = sql`${sql.identifier(alias)}.${sql.identifier(field.fieldAlias)}`;
			meta = {
				key,
				field,
				fieldType: 'SQL.Aliased',
				codec: undefined,
				arrayDimensions: undefined,
			};
		} else if (is(field, SQL)) {
			expr = field;
			meta = {
				key,
				field,
				fieldType: 'SQL',
				codec: undefined,
			};
		} else if (is(field, Column) === false && (field as any).getSQL) {
			expr = sql`${aliasedTable[key]}`;
			meta = {
				key,
				field: field as SQLWrapper,
				fieldType: 'SQLWrapper',
			};
		} else {
			expr = sql`${sql.identifier(alias)}.${sql.identifier(key)}`;
			meta = {
				key,
				field: field as ClickHouseColumn,
				fieldType: 'Column',
			};
		}

		entries.push({ key, kind: 'field', expr, selection: meta });
		selection.push(meta);
	}

	const extras = params?.extras as Record<string, any> | undefined;
	if (extras) {
		for (const [key, definition] of Object.entries(extras)) {
			if (definition === undefined) continue;
			const extra = typeof definition === 'function'
				? definition(aliasedTable as any, { sql: operators.sql })
				: definition;
			if (!extra) continue;

			const subq = (extra as SQLWrapper).getSQL();
			const query = new SQL([sql.raw('('), subq, sql.raw(')')]);
			query.decoder = subq.decoder;
			const meta: BuildRelationalQueryResult['selection'][number] = {
				key,
				field: query,
				fieldType: 'SQL',
			};
			entries.push({ key, kind: 'field', expr: query, selection: meta });
			selection.push(meta);
		}
	}

	const withConfig = params?.with as Record<string, boolean | Record<string, any> | undefined> | undefined;
	if (withConfig) {
		for (const [relationKey, relationQueryConfig] of Object.entries(withConfig)) {
			if (!relationQueryConfig) continue;
			const relation = Object.prototype.hasOwnProperty.call(tableConfig.relations, relationKey)
				? tableConfig.relations[relationKey]
				: undefined;
			if (!relation) {
				throw new DrizzleError({ message: `Unknown relation "${tableConfig.name}" -> "${relationKey}"` });
			}
			const childTableConfig = Object.prototype.hasOwnProperty.call(schema, relation.targetTableName)
				? schema[relation.targetTableName]
				: undefined;
			if (!childTableConfig) {
				throw new DrizzleError({
					message: `Unknown target table "${relation.targetTableName}" for relation "${tableConfig.name}" -> "${relationKey}"`,
				});
			}

			const joinAlias = `r${ctx.aliasCounter++}`;
			const childAlias = `d${depth + 1}_${ctx.aliasCounter++}`;
			const isSingle = relation.relationType === 'one';
			const childQueryConfig = relationQueryConfig === true ? undefined : relationQueryConfig;
			const childMode = isSingle ? 'first' : 'many';

			const child = buildRelationSubquery({
				dialect,
				schema,
				relation,
				table: relation.targetTable as SchemaEntry,
				tableConfig: childTableConfig,
				queryConfig: childQueryConfig,
				mode: childMode,
				alias: childAlias,
				depth: depth + 1,
				errorPath: `${errorPath.length ? `${errorPath}.` : ''}${relationKey}`,
				collector,
				ctx,
			});

			const joinConditions: SQL[] = [];
			for (let i = 0; i < relation.sourceColumns.length; ++i) {
				const sourceExpr = relationColumnExpr(alias, relation.sourceColumns[i]!);
				const keyAlias = child.keyAliases[i]!;
				joinConditions.push(sql`${sourceExpr} = ${sql.identifier(joinAlias)}.${sql.identifier(keyAlias)}`);
			}

			fromChunks.push(
				sql` left join (${child.sql}) as ${sql.identifier(joinAlias)} on ${
					sql.join(joinConditions, sql` and `)
				}`,
			);

			const defaultJson = isSingle ? 'null' : '[]';
			const expr = sql`ifNull(nullIf(${sql.identifier(joinAlias)}.__json, ${
				sqlLiteral(dialect, '')
			}), ${sqlLiteral(dialect, defaultJson)})`;
			const meta: BuildRelationalQueryResult['selection'][number] = {
				key: relationKey,
				field: relation.targetTable,
				fieldType: 'Nested',
				selection: child.selection,
				isArray: !isSingle,
				isOptional: ((relation as AnyOne).optional ?? false)
					|| (relationQueryConfig !== true && !!(relationQueryConfig as any)?.where),
			};
			entries.push({ key: relationKey, kind: 'relation', expr, selection: meta });
			selection.push(meta);
		}
	}

	if (entries.length === 0) {
		throw new DrizzleError({
			message: `No fields selected for table "${tableConfig.name}"${errorPath ? ` ("${errorPath}")` : ''}`,
		});
	}

	const { sql: whereSql } = relationalQueryWhereToSQL(
		aliasedTable as any,
		params,
		tableConfig.relations,
		schema,
		collector,
		extraWhere,
		[],
	);
	const whereChunks = whereSql ?? [];
	const orderByChunks = params?.orderBy
		? relationsOrderToSQL(
			aliasedTable as any,
			params.orderBy,
			tableConfig.relations,
			schema,
			collector,
		)
		: undefined;

	const limit = mode === 'first' ? 1 : params?.limit;
	const offset = mode === 'first' ? undefined : params?.offset;

	return {
		entries,
		selection,
		fromChunks,
		whereChunks,
		orderByChunks,
		limit,
		offset,
	};
}

interface BuiltRelationSubquery {
	sql: SQL;
	selection: BuildRelationalQueryResult['selection'];
	keyAliases: string[];
}

function buildRelationSubquery(args: {
	dialect: ClickHouseDialect;
	schema: TablesRelationalConfig;
	relation: AnyRelation;
	table: SchemaEntry;
	tableConfig: TableRelationalConfig;
	queryConfig: any;
	mode: 'first' | 'many';
	alias: string;
	depth: number;
	errorPath: string;
	collector: RelationalWithSubqueries;
	ctx: { aliasCounter: number; depth: number; path: string };
}): BuiltRelationSubquery {
	const {
		dialect,
		schema,
		relation,
		table,
		tableConfig,
		queryConfig,
		mode,
		alias,
		depth,
		errorPath,
		collector,
		ctx,
	} = args;
	const params = queryConfig === true ? undefined : queryConfig;
	const aliasedTarget = aliasedTableFn(table as any, alias) as any;

	const keyColumns: { alias: string; field: { _: { column: unknown; key: string } } }[] = [];
	let baseFromChunks: SQLChunk[] | undefined;
	let throughAlias: string | undefined;

	if (relation.through && relation.throughTable) {
		throughAlias = `tr${ctx.aliasCounter++}`;
		const throughTable = aliasedTableFn(relation.throughTable as any, throughAlias) as any;
		const onConditions: SQL[] = [];
		for (let i = 0; i < relation.through.target.length; ++i) {
			const throughField = relation.through.target[i]!;
			const targetField = relation.targetColumns[i]!;
			onConditions.push(
				sql`${relationColumnExpr(throughAlias, throughField)} = ${
					relationColumnExpr(alias, targetField)
				}`,
			);
		}
		baseFromChunks = [
			...getTableAsAliasSQL(throughTable, []),
			sql` inner join `,
			...getTableAsAliasSQL(aliasedTarget, []),
			sql` on `,
			sql.join(onConditions, sql` and `),
		];
		for (let i = 0; i < relation.through.source.length; ++i) {
			keyColumns.push({
				alias: `__k${i}`,
				field: relation.through.source[i]!,
			});
		}
	} else {
		for (let i = 0; i < relation.targetColumns.length; ++i) {
			keyColumns.push({
				alias: `__k${i}`,
				field: relation.targetColumns[i]!,
			});
		}
	}

	const relationWhereChunks: SQLChunk[] = [];
	if (relation.where !== EmptyFilter) {
		const whereTable = aliasedTarget as any;
		relationsFilterToSQL(
			whereTable,
			relation.where as any,
			tableConfig.relations,
			schema,
			collector,
			depth,
			relationWhereChunks,
		);
	}

	const node = buildNode({
		dialect,
		schema,
		table,
		tableConfig,
		queryConfig,
		mode,
		alias,
		depth,
		errorPath,
		collector,
		ctx,
		baseFromChunks,
		extraWhere: relationWhereChunks,
	});

	const keyExprs: SQL[] = [];
	const keyAliases: string[] = [];
	for (const keyCol of keyColumns) {
		const expr = relationColumnExpr(throughAlias ?? alias, keyCol.field as any);
		keyExprs.push(expr);
		keyAliases.push(keyCol.alias);
	}

	const entryAliases = node.entries.map((_, i) => `__v${i}`);
	const innerSelectItems: SQL[] = [];
	for (let i = 0; i < keyExprs.length; ++i) {
		innerSelectItems.push(sql`${keyExprs[i]} as ${sql.identifier(keyAliases[i]!)}`);
	}
	for (let i = 0; i < node.entries.length; ++i) {
		innerSelectItems.push(sql`${node.entries[i]!.expr} as ${sql.identifier(entryAliases[i]!)}`);
	}
	const fromSql = sql.join(node.fromChunks, sql` `);
	const whereSql = node.whereChunks.length > 0
		? sql` where ${new SQL(node.whereChunks)}`
		: undefined;
	const orderBySql = node.orderByChunks && node.orderByChunks.length > 0
		? new SQL(node.orderByChunks)
		: undefined;

	let rowQuery: SQL;
	const containsPagination = node.limit !== undefined || node.offset !== undefined;
	if (containsPagination) {
		const partitionBy = sql.join(keyExprs, sql`, `);
		const orderByWindow = orderBySql ?? sql`tuple()`;
		const innerWindowItems = [
			...innerSelectItems,
			sql`row_number() over (partition by ${partitionBy} order by ${orderByWindow}) as ${sql.identifier('__rn')}`,
		];
		const innerWindowSelect = sql`select ${sql.join(innerWindowItems, sql`, `)} from ${fromSql}${whereSql}`;
		const offset = node.offset ?? 0;
		const limit = node.limit;
		const configurableConditions: SQL[] = [];
		if (offset !== 0 && offset !== undefined) {
			configurableConditions.push(sql`${sql.identifier('__rn')} > ${offset}`);
		}
		if (limit !== undefined) {
			const upper = (typeof offset === 'number' && typeof limit === 'number') ? offset + limit : limit;
			configurableConditions.push(sql`${sql.identifier('__rn')} <= ${upper}`);
		}
		const paginationWhere = configurableConditions.length > 0
			? sql` where ${sql.join(configurableConditions, sql` and `)}`
			: undefined;
		const rowOrder = sql.join(
			[...keyAliases.map((it) => sql.identifier(it)), sql.identifier('__rn')],
			sql`, `,
		);
		rowQuery = sql`select ${
			sql.join(
				[...keyExprs.map((expr, i) => sql`${sql.identifier(keyAliases[i]!)}`), ...entryAliases.map((it) => sql.identifier(it))],
				sql`, `,
			)
		} from (${innerWindowSelect}) as ${sql.identifier('__w')}${paginationWhere} order by ${rowOrder}`;
	} else {
		const rowOrderItems = keyAliases.map((it) => sql.identifier(it));
		if (orderBySql) {
			const orderRows = sql` order by ${sql.join(keyItems(keyAliases), sql`, `)}${
				orderBySql ? sql`, ${orderBySql}` : undefined
			}`;
			rowQuery = sql`select ${sql.join(innerSelectItems, sql`, `)} from ${fromSql}${whereSql}${orderRows}`;
		} else {
			rowQuery = sql`select ${sql.join(innerSelectItems, sql`, `)} from ${fromSql}${whereSql}${
				rowOrderItems.length ? sql` order by ${sql.join(rowOrderItems, sql`, `)}` : undefined
			}`;
		}
	}

	const jsonSelectItems: SQL[] = [];
	for (const keyAlias of keyAliases) {
		jsonSelectItems.push(sql`${sql.identifier(keyAlias)}`);
	}
	jsonSelectItems.push(sql`${buildJsonExpr(dialect, node.entries, '__row.')} as ${sql.identifier('__json')}`);
	const jsonSelect = sql`select ${
		sql.join(jsonSelectItems, sql`, `)
	} from (${rowQuery}) as ${sql.identifier('__row')}`;

	const groupBySql = sql.join(keyAliases.map((it) => sql.identifier(it)), sql`, `);
	const aggregateExpr = mode === 'first'
		? sql`any(${sql.identifier('__json')})`
		: sql`concat(${sqlLiteral(dialect, '[')}, arrayStringConcat(groupArray(${sql.identifier('__json')}), ${
			sqlLiteral(dialect, ',')
		}), ${sqlLiteral(dialect, ']')})`;
	const aggregateSql = sql`select ${
		sql.join(
			[...keyAliases.map((it) => sql.identifier(it)), sql`${aggregateExpr} as ${sql.identifier('__json')}`],
			sql`, `,
		)
	} from (${jsonSelect}) as ${sql.identifier('__j')} group by ${groupBySql}`;

	return {
		sql: aggregateSql,
		selection: node.selection,
		keyAliases,
	};
}

function keyItems(aliases: string[]): SQL[] {
	return aliases.map((it) => sql`${sql.identifier(it)}`);
}

export type ClickHouseDBQueryConfigRoot<
	TRelationType extends 'one' | 'many' = 'one' | 'many',
	TSchema extends TablesRelationalConfig = TablesRelationalConfig,
	TTableConfig extends TableRelationalConfig = TableRelationalConfig,
> = DBQueryConfigRoot<TRelationType, TSchema, TTableConfig>;

export class ClickHouseRelationalQueryBuilder<
	TSchema extends TablesRelationalConfig,
	TFields extends TableRelationalConfig,
> {
	static readonly [entityKind]: string = 'ClickHouseRelationalQueryBuilderV2';
	static [Symbol.hasInstance](value: unknown): boolean {
		return is(value, this);
	}

	constructor(
		private schema: TSchema,
		private table: ClickHouseTable | View,
		private tableConfig: TFields,
		private dialect: ClickHouseDialect,
		private session: ClickHouseSession,
	) {}

	findMany<TConfig extends ClickHouseDBQueryConfigRoot<'many', TSchema, TFields>>(
		config?: ClickHouseDBQueryConfigRoot<'many', TSchema, TFields> extends TConfig ? TConfig
			: ClickHouseDBQueryConfigRoot<'many', TSchema, TFields>,
	): ClickHouseRelationalQuery<BuildQueryResult<TSchema, TFields, TConfig>[]> {
		return new ClickHouseRelationalQueryBase(
			this.schema,
			this.table,
			this.tableConfig,
			this.dialect,
			this.session,
			(config as any) ?? true,
			'many',
		) as any;
	}

	findFirst<TConfig extends ClickHouseDBQueryConfigRoot<'one', TSchema, TFields>>(
		config?: ClickHouseDBQueryConfigRoot<'one', TSchema, TFields> extends TConfig ? TConfig
			: ClickHouseDBQueryConfigRoot<'one', TSchema, TFields>,
	): ClickHouseRelationalQuery<BuildQueryResult<TSchema, TFields, TConfig> | undefined> {
		return new ClickHouseRelationalQueryBase(
			this.schema,
			this.table,
			this.tableConfig,
			this.dialect,
			this.session,
			(config as any) ?? true,
			'first',
		) as any;
	}
}

export type ClickHouseRelationalQuery<TResult = any> = ClickHouseRelationalQueryBase<TResult>;

export class ClickHouseRelationalQueryBase<TResult = any> implements Promise<TResult> {
	static readonly [entityKind]: string = 'ClickHouseRelationalQueryV2';
	static [Symbol.hasInstance](value: unknown): boolean {
		return is(value, this);
	}

	[Symbol.toStringTag] = 'ClickHouseRelationalQuery';

	constructor(
		protected schema: TablesRelationalConfig,
		protected table: SchemaEntry,
		protected tableConfig: TableRelationalConfig,
		protected dialect: ClickHouseDialect,
		protected session: ClickHouseSession,
		protected config: any,
		protected mode: 'many' | 'first',
	) {}

	_getQuery(): BuildRelationalQueryResult {
		return this.dialect.buildRelationalQuery({
			schema: this.schema,
			table: this.table as any,
			tableConfig: this.tableConfig,
			queryConfig: this.config,
			mode: this.mode,
		});
	}

	getSQL(): SQL {
		return this._getQuery().sql;
	}

	toSQL(): ReturnType<ClickHouseDialect['sqlToQuery']> {
		return this.dialect.sqlToQuery(this.getSQL());
	}

	_prepare() {
		const query = this._getQuery();
		const builtQuery = this.dialect.sqlToQuery(query.sql);
		const mapper = this.dialect.mapperGenerators.relationalRows({
			isFirst: this.mode === 'first',
			parseJson: true,
			parseJsonIfString: false,
			rootJsonMappers: false,
			arrayModeRoot: true,
			selection: query.selection,
		});
		return this.session.prepareQuery(builtQuery, 'arrays', mapper);
	}

	prepare() {
		return this._prepare();
	}

	execute(placeholderValues?: Record<string, unknown>): Promise<TResult> {
		return this._prepare().execute(placeholderValues) as Promise<TResult>;
	}

	then<TResult1 = TResult, TResult2 = never>(
		onfulfilled?: ((value: TResult) => TResult1 | PromiseLike<TResult1>) | null | undefined,
		onrejected?: ((reason: any) => TResult2 | PromiseLike<TResult2>) | null | undefined,
	): Promise<TResult1 | TResult2> {
		return this.execute().then(onfulfilled, onrejected);
	}

	catch<TResult2 = never>(
		onrejected?: ((reason: any) => TResult2 | PromiseLike<TResult2>) | null | undefined,
	): Promise<TResult | TResult2> {
		return this.execute().catch(onrejected);
	}

	finally(onfinally?: (() => void) | null | undefined): Promise<TResult> {
		return this.execute().finally(onfinally);
	}
}
