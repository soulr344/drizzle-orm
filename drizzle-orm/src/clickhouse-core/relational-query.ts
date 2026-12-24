import { aliasedTable as aliasedTableFn } from '~/alias.ts';
import { Column } from '~/column.ts';
import { entityKind, is } from '~/entity.ts';
import { DrizzleError } from '~/errors.ts';
import {
	AggregatedField,
	collectSubquery,
	EmptyFilter,
	getTableAsAliasSQL,
	operators,
	parseRelationsOrderValue,
	Relation,
	relationalQueryWhereToSQL,
	relationsFilterToSQL,
	relationsOrderToSQL,
	relationToSQL,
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
import type {
	ClickHouseAsyncPreparedQuery,
	ClickHousePreparedQueryConfig,
	ClickHouseQueryResultHKT,
	ClickHouseSession,
} from './session.ts';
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
		strategy: rootStrategy,
	}: BuildRelationalQueryConfig,
): BuildRelationalQueryResult {
	const collector: RelationalWithSubqueries = { subqueries: new Map() };
	const ctx = { aliasCounter: 0, depth: 0, path: '' };
	const params = queryConfig === true ? undefined : queryConfig;
	const strategy = params?.strategy ?? rootStrategy;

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
		strategy,
	});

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
	strategy?: 'basic' | 'optimized';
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

function resolveAggregateRelation(
	fieldName: string,
	field: AggregatedField,
	tableConfig: TableRelationalConfig,
	errorPath: string,
): AnyRelation {
	const path = `${errorPath.length ? `${errorPath}.` : ''}${fieldName}`;
	const explicitName = (field as any).relationName ?? (field as any).relationKey;
	const relations = Object.entries(tableConfig.relations).filter(
		(entry): entry is [string, AnyRelation] => is(entry[1], Relation),
	);

	if (explicitName !== undefined) {
		const relation = tableConfig.relations[explicitName];
		if (!relation || !is(relation, Relation)) {
			throw new DrizzleError({
				message: `Unknown relation "${tableConfig.name}" -> "${explicitName}" for aggregate field "${path}"`,
			});
		}
		return relation;
	}

	const lowerFieldName = fieldName.toLowerCase();
	const normalized = lowerFieldName.replace(/^_+/, '');
	for (const [relationName, relation] of relations) {
		const relationLower = relationName.toLowerCase();
		if (
			normalized === relationLower
			|| normalized === `${relationLower}count`
			|| normalized === `${relationLower}_count`
			|| normalized === `count${relationLower}`
			|| normalized === `count_${relationLower}`
		) {
			return relation;
		}
	}

	if (relations.length === 1) {
		return relations[0]![1];
	}

	throw new DrizzleError({
		message:
			`Aggregate count field "${tableConfig.name}"."${fieldName}" (at "${path}") is ambiguous; create it with r.aggs.count('relationName') to specify the relation`,
	});
}

function buildAggregateCountExpr(args: {
	relation: AnyRelation;
	alias: string;
	table: SchemaEntry;
	collector: RelationalWithSubqueries;
	ctx: { aliasCounter: number; depth: number; path: string };
}): SQL {
	const { relation, alias, table, collector, ctx } = args;
	collectSubquery(collector, relation.targetTable);
	collectSubquery(collector, relation.throughTable);

	const targetAlias = `a${ctx.aliasCounter++}`;
	const targetTable = aliasedTableFn(relation.targetTable as any, targetAlias) as any;
	const throughAlias = relation.throughTable ? `at${ctx.aliasCounter++}` : undefined;
	const throughTable = relation.throughTable
		? aliasedTableFn(relation.throughTable as any, throughAlias!) as any
		: undefined;

	const sourceTable = aliasedTableFn(table as any, alias) as any;
	const { filter, joinCondition } = relationToSQL(
		relation,
		sourceTable,
		targetTable,
		throughTable,
	);

	let fromSql = sql.join(getTableAsAliasSQL(targetTable, []), sql` `);
	if (throughTable && joinCondition) {
		fromSql = sql`${fromSql} inner join ${new SQL(getTableAsAliasSQL(throughTable, []))} on ${new SQL(joinCondition)}`;
	}

	return sql`ifNull((select count(*) from ${fromSql} where ${new SQL(filter)}), 0)`.mapWith(Number);
}

type OrderSummaryOutput = {
	alias: string;
	expr: SQL;
	direction: 'asc' | 'desc';
	aggregate?: string;
};

function getOrderFieldExpr(alias: string, table: SchemaEntry, fieldKey: string): SQL {
	const fieldsMap = getEntryFields(table) as Record<string, unknown>;
	const field = fieldsMap[fieldKey];
	if (is(field, Column)) return tableColumnExpr(alias, field);
	if (is(field, SQL.Aliased)) return sql`${sql.identifier(alias)}.${sql.identifier(field.fieldAlias)}`;
	if (is(field, SQL)) return field;
	return sql`${sql.identifier(alias)}.${sql.identifier(fieldKey)}`;
}

function validateRelationOrderValue(
	value: unknown,
	relation: AnyRelation,
	path: string,
): { direction: 'asc' | 'desc'; aggregate?: string } {
	const parsed = parseRelationsOrderValue(value, path);
	if (typeof value === 'string') {
		if (relation.relationType !== 'many' || parsed.aggregate !== 'count') {
			if (relation.relationType !== 'many') {
				throw new DrizzleError({
					message: `Invalid order "${path}": expected an object with fields of relation to order by, got "${value}"`,
				});
			}
			throw new DrizzleError({
				message: `Invalid order "${path}": expected an object with fields of relation to order by, "asc(count)" or "desc(count)", got "${value}"`,
			});
		}
	}
	return parsed;
}

function processOrderObject(args: {
	depth: number;
	pathPrefix: string;
	table: SchemaEntry;
	tableConfig: TableRelationalConfig;
	alias: string;
	orders: Record<string, unknown>;
	isAggregated: boolean;
	schema: TablesRelationalConfig;
	collector: RelationalWithSubqueries;
	ctx: { aliasCounter: number; depth: number; path: string };
	fromChunks: SQLChunk[];
	whereChunks: SQL[];
	outputs: OrderSummaryOutput[];
}): void {
	const {
		pathPrefix,
		table,
		tableConfig,
		alias,
		orders,
		isAggregated,
		schema,
		collector,
		ctx,
		fromChunks,
		whereChunks,
		outputs,
	} = args;
	const fieldsMap = getEntryFields(table) as Record<string, unknown>;

	for (const [target, value] of Object.entries(orders)) {
		if (!value) continue;
		const path = pathPrefix ? `${pathPrefix}.${target}` : target;

		if (Object.prototype.hasOwnProperty.call(fieldsMap, target) && fieldsMap[target] !== undefined) {
			const { direction, aggregate } = parseRelationsOrderValue(value, path);
			if (!!aggregate !== isAggregated) {
				throw new DrizzleError({
					message: `Invalid order "${path}": expected ${
						isAggregated
							? '"asc(<aggregate>)" or "desc(<aggregate>)", with aggregate being one of: min, max, count, avg, first'
							: '"asc" or "desc"'
					}, got "${value}"`,
				});
			}
			const fieldExpr = getOrderFieldExpr(alias, table, target);
			let expr: SQL;
			if (!isAggregated || aggregate === 'first') {
				expr = sql`any(${fieldExpr})`;
			} else if (aggregate === 'count') {
				expr = sql`count(${fieldExpr})`;
			} else {
				expr = sql`${sql.raw(aggregate!)}(${fieldExpr})`;
			}
			outputs.push({ alias: `__o${outputs.length}`, expr, direction, aggregate });
			continue;
		}

		const relation = Object.prototype.hasOwnProperty.call(tableConfig.relations, target)
			? tableConfig.relations[target]
			: undefined;
		if (!relation || !is(relation, Relation)) {
			throw new DrizzleError({ message: `Unknown relational order field: "${path}"` });
		}

		if (typeof value === 'string') {
			const { direction } = validateRelationOrderValue(value, relation, path);
			outputs.push({ alias: `__o${outputs.length}`, expr: sql`count(*)`, direction, aggregate: 'count' });
			continue;
		}

		const childTableConfig = Object.prototype.hasOwnProperty.call(schema, relation.targetTableName)
			? schema[relation.targetTableName]
			: undefined;
		if (!childTableConfig) {
			throw new DrizzleError({
				message: `Unknown target table "${relation.targetTableName}" for relation "${tableConfig.name}" -> "${target}"`,
			});
		}
		collectSubquery(collector, relation.targetTable);
		collectSubquery(collector, relation.throughTable);

		const childAlias = `o${ctx.aliasCounter++}`;
		const childTable = aliasedTableFn(relation.targetTable as any, childAlias) as any;
		fromChunks.push(sql` cross join `, ...getTableAsAliasSQL(childTable, []));

		if (relation.through && relation.throughTable) {
			const throughAlias = `ot${ctx.aliasCounter++}`;
			const throughTable = aliasedTableFn(relation.throughTable as any, throughAlias) as any;
			const joinConditions: SQL[] = [];
			for (let i = 0; i < relation.through.target.length; ++i) {
				joinConditions.push(
					sql`${relationColumnExpr(throughAlias, relation.through.target[i]!)} = ${
						relationColumnExpr(childAlias, relation.targetColumns[i]!)
					}`,
				);
				whereChunks.push(sql`${relationColumnExpr(alias, relation.sourceColumns[i]!)} = ${
					relationColumnExpr(throughAlias, relation.through.source[i]!)
				}`);
			}
			fromChunks.push(
				sql` inner join `,
				...getTableAsAliasSQL(throughTable, []),
				sql` on `,
				sql.join(joinConditions, sql` and `),
			);
		} else {
			for (let i = 0; i < relation.sourceColumns.length; ++i) {
				whereChunks.push(
					sql`${relationColumnExpr(alias, relation.sourceColumns[i]!)} = ${
						relationColumnExpr(childAlias, relation.targetColumns[i]!)
					}`,
				);
			}
		}

		if (relation.where !== EmptyFilter) {
			const wherePart: SQLChunk[] = [];
			if (relation.isFilterReversed) {
				relationsFilterToSQL(
					aliasedTableFn(table as any, alias) as any,
					relation.where as any,
					tableConfig.relations,
					schema,
					collector,
					ctx.depth,
					wherePart,
				);
			} else {
				relationsFilterToSQL(
					childTable as any,
					relation.where as any,
					childTableConfig.relations,
					schema,
					collector,
					ctx.depth + 1,
					wherePart,
				);
			}
			if (wherePart.length > 0) whereChunks.push(new SQL(wherePart));
		}

		processOrderObject({
			depth: args.depth + 1,
			pathPrefix: path,
			table: relation.targetTable as SchemaEntry,
			tableConfig: childTableConfig,
			alias: childAlias,
			orders: value as Record<string, unknown>,
			isAggregated: isAggregated || relation.relationType === 'many',
			schema,
			collector,
			ctx,
			fromChunks,
			whereChunks,
			outputs,
		});
	}
}

function buildClickHouseRelationOrder(args: {
	table: SchemaEntry;
	tableConfig: TableRelationalConfig;
	alias: string;
	orders: unknown;
	schema: TablesRelationalConfig;
	collector: RelationalWithSubqueries;
	ctx: { aliasCounter: number; depth: number; path: string };
	depth: number;
}): { orderByChunks?: SQLChunk[]; joinChunks: SQLChunk[] } {
	const { table, tableConfig, alias, orders, schema, collector, ctx, depth } = args;
	if (typeof orders === 'function') {
		const aliasedTable = aliasedTableFn(table as any, alias) as any;
		const result = relationsOrderToSQL(
			aliasedTable,
			orders as any,
			tableConfig.relations,
			schema,
			collector,
		);
		return { orderByChunks: result, joinChunks: [] };
	}
	if (!orders || typeof orders !== 'object') {
		return { joinChunks: [] };
	}

	const orderByChunks: SQLChunk[] = [];
	const joinChunks: SQLChunk[] = [];
	const fieldsMap = getEntryFields(table) as Record<string, unknown>;
	const pushOrderChunk = (chunk: SQLChunk) => {
		if (orderByChunks.length > 0) orderByChunks.push(sql`, `);
		orderByChunks.push(chunk);
	};

	for (const [target, value] of Object.entries(orders as Record<string, unknown>)) {
		if (!value) continue;

		if (Object.prototype.hasOwnProperty.call(fieldsMap, target) && fieldsMap[target] !== undefined) {
			const { direction, aggregate } = parseRelationsOrderValue(value, target);
			if (aggregate) {
				throw new DrizzleError({
					message: `Invalid order "${target}": expected "asc" or "desc", got "${value}"`,
				});
			}
			pushOrderChunk(sql`${getOrderFieldExpr(alias, table, target)} ${sql.raw(direction)}`);
			continue;
		}

		const relation = Object.prototype.hasOwnProperty.call(tableConfig.relations, target)
			? tableConfig.relations[target]
			: undefined;
		if (!relation || !is(relation, Relation)) {
			throw new DrizzleError({ message: `Unknown relational order field: "${target}"` });
		}

		collectSubquery(collector, relation.targetTable);
		collectSubquery(collector, relation.throughTable);
		const targetConfig = Object.prototype.hasOwnProperty.call(schema, relation.targetTableName)
			? schema[relation.targetTableName]!
			: undefined;
		if (!targetConfig) {
			throw new DrizzleError({
				message: `Unknown target table "${relation.targetTableName}" for relation "${tableConfig.name}" -> "${target}"`,
			});
		}

		const fromChunks: SQLChunk[] = [];
		const whereChunks: SQL[] = [];
		const outputs: OrderSummaryOutput[] = [];
		const groupKeyExprs: SQL[] = [];

		const targetAlias = `o${ctx.aliasCounter++}`;
		const targetTable = aliasedTableFn(relation.targetTable as any, targetAlias) as any;
		fromChunks.push(...getTableAsAliasSQL(targetTable, []));

		let throughAlias: string | undefined;
		if (relation.through && relation.throughTable) {
			throughAlias = `ot${ctx.aliasCounter++}`;
			const throughTable = aliasedTableFn(relation.throughTable as any, throughAlias) as any;
			const joinConditions: SQL[] = [];
			for (let i = 0; i < relation.through.target.length; ++i) {
				joinConditions.push(
					sql`${relationColumnExpr(throughAlias, relation.through.target[i]!)} = ${
						relationColumnExpr(targetAlias, relation.targetColumns[i]!)
					}`,
				);
				groupKeyExprs.push(relationColumnExpr(throughAlias, relation.through.source[i]!));
			}
			fromChunks.push(
				sql` inner join `,
				...getTableAsAliasSQL(throughTable, []),
				sql` on `,
				sql.join(joinConditions, sql` and `),
			);
		} else {
			for (const targetColumn of relation.targetColumns) {
				groupKeyExprs.push(relationColumnExpr(targetAlias, targetColumn));
			}
		}

		const reversedOuterWhere: SQLChunk[] = [];
		if (relation.where !== EmptyFilter) {
			if (relation.isFilterReversed) {
				relationsFilterToSQL(
					aliasedTableFn(table as any, alias) as any,
					relation.where as any,
					tableConfig.relations,
					schema,
					collector,
					depth,
					reversedOuterWhere,
				);
			} else {
				const wherePart: SQLChunk[] = [];
				relationsFilterToSQL(
					targetTable as any,
					relation.where as any,
					targetConfig.relations,
					schema,
					collector,
					depth + 1,
					wherePart,
				);
				if (wherePart.length > 0) whereChunks.push(new SQL(wherePart));
			}
		}

		if (typeof value === 'string') {
			const { direction } = validateRelationOrderValue(value, relation, target);
			outputs.push({ alias: '__o0', expr: sql`count(*)`, direction, aggregate: 'count' });
		} else {
			processOrderObject({
				depth: depth + 1,
				pathPrefix: target,
				table: relation.targetTable as SchemaEntry,
				tableConfig: targetConfig,
				alias: targetAlias,
				orders: value as Record<string, unknown>,
				isAggregated: relation.relationType === 'many',
				schema,
				collector,
				ctx,
				fromChunks,
				whereChunks,
				outputs,
			});
		}

		if (outputs.length === 0) continue;

		const selectItems: SQL[] = groupKeyExprs.map((expr, index) =>
			sql`${expr} as ${sql.identifier(`__k${index}`)}`
		);
		for (const output of outputs) {
			selectItems.push(sql`${output.expr} as ${sql.identifier(output.alias)}`);
		}
		const summaryChunks: SQLChunk[] = [
			sql.raw('select '),
			sql.join(selectItems, sql`, `),
			sql.raw(' from '),
			...fromChunks,
		];
		if (whereChunks.length > 0) {
			summaryChunks.push(sql` where ${sql.join(whereChunks, sql` and `)}`);
		}
		if (groupKeyExprs.length > 0) {
			summaryChunks.push(
				sql` group by ${sql.join(groupKeyExprs.map((_, i) => sql.identifier(`__k${i}`)), sql`, `)}`,
			);
		}

		const summaryAlias = `ord${ctx.aliasCounter++}`;
		const joinConditions: SQL[] = [];
		for (let i = 0; i < relation.sourceColumns.length; ++i) {
			joinConditions.push(
				sql`${relationColumnExpr(alias, relation.sourceColumns[i]!)} = ${
					sql.identifier(summaryAlias)
				}.${sql.identifier(`__k${i}`)}`,
			);
		}
		if (reversedOuterWhere.length > 0) {
			joinConditions.push(new SQL(reversedOuterWhere));
		}

		joinChunks.push(
			sql` left join (${new SQL(summaryChunks)}) as ${sql.identifier(summaryAlias)} on ${
				sql.join(joinConditions, sql` and `)
			}`,
		);

		for (const output of outputs) {
			let expr: SQL = sql`${sql.identifier(summaryAlias)}.${sql.identifier(output.alias)}`;
			if (output.aggregate === 'count') {
				expr = sql`ifNull(${expr}, 0)`;
			}
			pushOrderChunk(sql`${expr} ${sql.raw(output.direction)}`);
		}
	}

	return {
		orderByChunks: orderByChunks.length > 0 ? orderByChunks : undefined,
		joinChunks,
	};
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
		strategy,
	} = args;
	const params = queryConfig === true ? undefined : queryConfig;

	collectSubquery(collector, table);

	const aliasedTable = aliasedTableFn(table as any, alias) as any;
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
			const columnExpr = tableColumnExpr(alias, field as Column);
			const jsonSelectIdentifier = (field as any).jsonSelectIdentifier as
				| ((identifier: SQL, sql: typeof import('~/sql/sql.ts').sql, dimensions?: number) => SQL)
				| undefined;
			expr = depth > 0 && jsonSelectIdentifier
				? jsonSelectIdentifier.call(field, columnExpr, sql, (field as any).dimensions)
				: columnExpr;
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

	const whereResult = relationalQueryWhereToSQL(
		aliasedTable as any,
		params,
		tableConfig.relations,
		schema,
		collector,
		extraWhere,
		[],
	);
	const whereChunks = whereResult.sql ?? [];
	const orderResult = params?.orderBy
		? buildClickHouseRelationOrder({
			table,
			tableConfig,
			alias,
			orders: params.orderBy,
			schema,
			collector,
			ctx,
			depth,
		})
		: { orderByChunks: undefined, joinChunks: [] };
	const orderByChunks = orderResult.orderByChunks;
	const orderJoinChunks = orderResult.joinChunks;

	const limit = mode === 'first' ? 1 : params?.limit;
	const offset = mode === 'first' ? undefined : params?.offset;

	const withConfig = params?.with as Record<string, boolean | Record<string, any> | undefined> | undefined;
	const withKeys = withConfig
		? Object.keys(withConfig).filter((key) => !!withConfig[key])
		: [];
	const isOptimized = strategy !== 'basic';
	const isRoot = depth === 0;
	const hasFilters = whereResult.hasRelationFilters || whereChunks.length > 0;
	const isWrapped = !baseFromChunks
		&& withKeys.length > 0
		&& isOptimized
		&& (
			hasFilters
			|| (isRoot && (limit !== undefined || offset !== undefined))
		);
	const isPaginationPushedDown = isWrapped && isRoot && orderJoinChunks.length === 0;

	const fromChunks: SQLChunk[] = [];
	if (baseFromChunks) {
		fromChunks.push(...baseFromChunks);
	} else if (isWrapped) {
		const innerChunks: SQLChunk[] = [
			sql.raw('select * from '),
			...getTableAsAliasSQL(aliasedTable, []),
		];
		if (whereChunks.length > 0) {
			innerChunks.push(sql` where ${new SQL(whereChunks)}`);
		}
		if (isPaginationPushedDown) {
			if (orderByChunks && orderByChunks.length > 0) {
				innerChunks.push(sql` order by ${new SQL(orderByChunks)}`);
			}
			if (limit !== undefined) {
				innerChunks.push(
					typeof limit === 'number'
						? sql` limit ${sql.raw(String(limit))}`
						: sql` limit ${limit}`,
				);
			}
			if (offset !== undefined) {
				innerChunks.push(
					typeof offset === 'number'
						? sql` offset ${sql.raw(String(offset))}`
						: sql` offset ${offset}`,
				);
			}
		}
		fromChunks.push(sql`(${new SQL(innerChunks)}) as ${sql.identifier(alias)}`);
	} else {
		fromChunks.push(...getTableAsAliasSQL(aliasedTable, []));
	}

	if (withConfig && withKeys.length > 0) {
		for (const relationKey of withKeys) {
			const relationQueryConfig = withConfig[relationKey];
			if (!relationQueryConfig) continue;
			const relationEntry = Object.prototype.hasOwnProperty.call(tableConfig.relations, relationKey)
				? tableConfig.relations[relationKey]
				: undefined;
			if (!relationEntry) {
				throw new DrizzleError({ message: `Unknown relation "${tableConfig.name}" -> "${relationKey}"` });
			}

			if (is(relationEntry, AggregatedField)) {
				const relation = resolveAggregateRelation(relationKey, relationEntry, tableConfig, errorPath);
				const expr = buildAggregateCountExpr({
					relation,
					alias,
					table,
					collector,
					ctx,
				});
				const meta: BuildRelationalQueryResult['selection'][number] = {
					key: relationKey,
					field: expr,
					fieldType: 'SQL',
				};
				entries.push({ key: relationKey, kind: 'field', expr, selection: meta });
				selection.push(meta);
				continue;
			}

			const relation = relationEntry as AnyRelation;
			const childTableConfig = Object.prototype.hasOwnProperty.call(schema, relation.targetTableName)
				? schema[relation.targetTableName]
				: undefined;
			if (!childTableConfig) {
				throw new DrizzleError({
					message: `Unknown target table "${relation.targetTableName}" for relation "${tableConfig.name}" -> "${relationKey}"`,
				});
			}

			const reversedWhereChunks: SQLChunk[] = [];
			if (relation.where !== EmptyFilter && relation.isFilterReversed) {
				relationsFilterToSQL(
					aliasedTable as any,
					relation.where as any,
					tableConfig.relations,
					schema,
					collector,
					depth,
					reversedWhereChunks,
				);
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
				strategy,
			});

			const joinConditions: SQL[] = [];
			for (let i = 0; i < relation.sourceColumns.length; ++i) {
				const sourceExpr = relationColumnExpr(alias, relation.sourceColumns[i]!);
				const keyAlias = child.keyAliases[i]!;
				joinConditions.push(sql`${sourceExpr} = ${sql.identifier(joinAlias)}.${sql.identifier(keyAlias)}`);
			}
			if (reversedWhereChunks.length > 0) {
				joinConditions.push(new SQL(reversedWhereChunks));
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

	if (orderJoinChunks.length > 0) {
		fromChunks.push(...orderJoinChunks);
	}

	return {
		entries,
		selection,
		fromChunks,
		whereChunks: isWrapped ? [] : whereChunks,
		orderByChunks,
		limit: isPaginationPushedDown ? undefined : limit,
		offset: isPaginationPushedDown ? undefined : offset,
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
	strategy?: 'basic' | 'optimized';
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
		strategy,
	} = args;
	const params = queryConfig === true ? undefined : queryConfig;
	collectSubquery(collector, table);
	collectSubquery(collector, relation.throughTable);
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
	if (relation.where !== EmptyFilter && !relation.isFilterReversed) {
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
		strategy,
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

	async *iterator(
		placeholderValues?: Record<string, unknown>,
	): AsyncGenerator<TResult extends (infer TRow)[] ? TRow : TResult> {
		const query = this._getQuery();
		const builtQuery = this.dialect.sqlToQuery(query.sql);
		const mapper = this.dialect.mapperGenerators.relationalRows({
			isFirst: false,
			parseJson: true,
			parseJsonIfString: false,
			rootJsonMappers: false,
			arrayModeRoot: true,
			selection: query.selection,
		});
		const prepared = this.session.prepareQuery(builtQuery, 'arrays', mapper) as ClickHouseAsyncPreparedQuery<
			ClickHousePreparedQueryConfig & { iterator: TResult extends (infer TRow)[] ? TRow : TResult }
		>;
		yield* prepared.iterator(placeholderValues);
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
