import { getTableName, is, SQL } from 'drizzle-orm';
import { Relations } from 'drizzle-orm/_relations';
import type {
	AnyClickHouseColumn,
	AnyClickHouseTable,
	AnyClickHouseView,
	ClickHouseView,
} from 'drizzle-orm/clickhouse-core';
import {
	ClickHouseColumn,
	ClickHouseCustomColumn,
	ClickHouseDialect,
	ClickHouseTable,
	ClickHouseView as ClickHouseViewClass,
	getTableConfig,
	getViewConfig,
} from 'drizzle-orm/clickhouse-core';
import { splitExpressions } from '../../utils';
import { loadModule } from '../../utils/utils-node';
import { findViewDependencies } from '../drizzle';
import { entityKey } from '../utils';
import type { EntityKey, SchemaMetadata } from '../utils';
import type { Column, Index, InterimSchema, Projection } from './ddl';
import { makeColumn, makeIndex, makeProjection, makeTable, makeView } from './ddl';
import {
	cleanDdlExpressionSql,
	normalizeDefaultExpression,
	normalizeExpression,
	normalizeProjectionDefinition,
	normalizeSettings,
	normalizeType,
	parseClickHouseType,
	renderClickHouseType,
	settingFromDrizzle,
	stripOuterParens,
} from './grammar';

const dialect = new ClickHouseDialect();

const sqlExpression = (sql: SQL): string => {
	return cleanDdlExpressionSql(dialect.sqlToQuery(sql.inlineParams()).sql);
};

const literalToSql = (value: unknown): string => {
	if (value === null) return 'NULL';
	if (typeof value === 'string') return `'${value.replaceAll('\\', '\\\\').replaceAll('\'', '\\\'')}'`;
	if (typeof value === 'number' || typeof value === 'bigint') return String(value);
	if (typeof value === 'boolean') return value ? 'true' : 'false';
	if (value instanceof Date) {
		return `'${value.toISOString().replace('T', ' ').slice(0, 19)}'`;
	}
	if (Array.isArray(value)) {
		return `[${value.map(literalToSql).join(', ')}]`;
	}
	if (typeof value === 'object') {
		const entries = Object.entries(value as Record<string, unknown>);
		return `map(${entries.map(([k, v]) => `${literalToSql(k)}, ${literalToSql(v)}`).join(', ')})`;
	}
	return String(value);
};

export const defaultFromColumn = (column: AnyClickHouseColumn): Column['default'] => {
	const value = column.default;
	if (value === undefined) return null;
	if (is(value, SQL)) {
		return normalizeDefaultExpression(sqlExpression(value));
	}
	if (is(column, ClickHouseCustomColumn)) {
		const mapped = column.mapToDriverValue(value as never);
		return normalizeDefaultExpression(literalToSql(mapped));
	}
	return normalizeDefaultExpression(literalToSql(value));
};

const columnCodecs = (column: AnyClickHouseColumn): string[] => {
	const codec = column.codec;
	if (!codec) return [];
	return splitExpressions(codec).map((it) => it.trim()).filter(Boolean);
};

const keyExpression = (expr: unknown): string => {
	if (is(expr, ClickHouseColumn)) return expr.name;
	if (is(expr, SQL)) return normalizeExpression(stripOuterParens(sqlExpression(expr)));
	return normalizeExpression(stripOuterParens(String(expr)));
};

const keyExpressions = (exprs: unknown[] | undefined): string[] => {
	return (exprs ?? []).map(keyExpression);
};

const settingEntries = (settings: Record<string, string | number> | undefined): string[] => {
	if (!settings) return [];
	return normalizeSettings(
		Object.entries(settings).map(([key, value]) => settingFromDrizzle(key, value)),
	);
};

const engineArgs = (args: (string | number | SQL | ClickHouseColumn)[] | undefined): string[] => {
	return (args ?? []).map((arg) => {
		if (is(arg, ClickHouseColumn)) return arg.name;
		if (is(arg, SQL)) return normalizeExpression(sqlExpression(arg));
		return String(arg);
	});
};

// key of a clickhouse view (no schemas in ddl), see `findViewDependencies`
const viewKey = (chunk: unknown): EntityKey | null => {
	if (!is(chunk, ClickHouseViewClass)) return null;
	return entityKey(null, getViewConfig(chunk).originalName);
};

export const fromDrizzleSchema = (
	tables: AnyClickHouseTable[],
	views: AnyClickHouseView[],
): { schema: InterimSchema; metadata: SchemaMetadata } => {
	const metadata: SchemaMetadata = { viewDependencies: new Map() };
	const result: InterimSchema = {
		tables: [],
		columns: [],
		indexes: [],
		projections: [],
		views: [],
		viewColumns: [],
	};

	for (const table of tables) {
		const config = getTableConfig(table);
		if (config.schema) continue;

		const orderBy = keyExpressions(config.orderBy);
		// ClickHouse defaults PRIMARY KEY to ORDER BY when it is omitted.
		const primaryKey = config.primaryKey && config.primaryKey.length > 0
			? keyExpressions(config.primaryKey)
			: orderBy;

		result.tables.push(makeTable({
			name: config.name,
			engine: config.engine?.name ?? 'MergeTree',
			engineArgs: engineArgs(config.engine?.args),
			orderBy,
			partitionBy: keyExpressions(config.partitionBy),
			primaryKey,
			sampleBy: keyExpressions(config.sampleBy),
			ttl: config.ttl === undefined ? null : normalizeExpression(sqlExpression(config.ttl)),
			settings: settingEntries(config.settings),
			comment: config.comment ?? null,
		}));

		for (const column of config.columns) {
			const type = normalizeType(column.getSQLType());
			let parsed: ReturnType<typeof parseClickHouseType> | null = null;
			try {
				parsed = parseClickHouseType(type);
			} catch {
				parsed = null;
			}

			if (parsed?.kind === 'nested') {
				// ClickHouse flattens `Nested(...)` into `column.field Array(...)` columns.
				for (const field of parsed.fields) {
					result.columns.push(makeColumn({
						table: config.name,
						name: `${column.name}.${field.name}`,
						type: normalizeType(`Array(${renderClickHouseType(field.type)})`),
					}));
				}
				continue;
			}

			result.columns.push(makeColumn({
				table: config.name,
				name: column.name,
				type,
				default: defaultFromColumn(column),
				defaultKind: column.defaultKind ?? null,
				codec: columnCodecs(column),
				ttl: column.ttl === undefined ? null : normalizeExpression(sqlExpression(column.ttl)),
				comment: column.comment ?? null,
			}));
		}

		for (const index of config.indexes ?? []) {
			const expression = typeof index.expression === 'string'
				? normalizeExpression(index.expression)
				: is(index.expression, SQL)
				? normalizeExpression(cleanDdlExpressionSql(sqlExpression(index.expression)))
				: keyExpression(index.expression);
			result.indexes.push(makeIndex({
				table: config.name,
				name: index.name,
				expression,
				type: index.type,
				granularity: index.granularity,
			}));
		}

		for (const projection of config.projections ?? []) {
			const definition = is(projection.definition, SQL)
				? normalizeProjectionDefinition(cleanDdlExpressionSql(sqlExpression(projection.definition)))
				: normalizeProjectionDefinition(String(projection.definition));
			result.projections.push(makeProjection({
				table: config.name,
				name: projection.name,
				definition,
			}));
		}
	}

	for (const view of views) {
		const cfg = getViewConfig(view);
		if (cfg.schema || cfg.isExisting) continue;

		const definition = cfg.query ? dialect.sqlToQuery(cfg.query).sql.trim() : '';
		const extra = cfg as typeof cfg & {
			materialized?: boolean;
			engine?: { name: string; args?: (string | number | SQL | ClickHouseColumn)[] };
			to?: AnyClickHouseTable;
			orderBy?: unknown[];
			partitionBy?: unknown[];
			primaryKey?: unknown[];
			sampleBy?: unknown[];
			ttl?: SQL;
			settings?: Record<string, string | number>;
		};

		const materialized = Boolean(extra.materialized);
		const to = extra.to ? getTableName(extra.to) : null;
		const orderBy = materialized && !to ? keyExpressions(extra.orderBy) : [];
		const explicitPrimaryKey = materialized && !to ? keyExpressions(extra.primaryKey) : [];
		const primaryKey = materialized && !to
			? (explicitPrimaryKey.length > 0 ? explicitPrimaryKey : orderBy)
			: [];
		const engine = materialized && !to ? (extra.engine?.name ?? 'MergeTree') : null;

		result.views.push(makeView({
			name: cfg.name,
			materialized,
			definition,
			engine,
			engineArgs: materialized && !to ? engineArgs(extra.engine?.args) : [],
			to,
			orderBy,
			partitionBy: materialized && !to ? keyExpressions(extra.partitionBy) : [],
			primaryKey,
			sampleBy: materialized && !to ? keyExpressions(extra.sampleBy) : [],
			ttl: materialized && !to && extra.ttl !== undefined
				? normalizeExpression(sqlExpression(extra.ttl))
				: null,
			settings: materialized && !to ? settingEntries(extra.settings) : [],
		}));

		if (cfg.query) {
			metadata.viewDependencies.set(entityKey(null, cfg.name), findViewDependencies(cfg.query, viewKey));
		}
	}

	return { schema: result, metadata };
};

export const prepareFromSchemaFiles = async (imports: string[]) => {
	const tables: AnyClickHouseTable[] = [];
	const views: AnyClickHouseView[] = [];
	const relations: Relations[] = [];

	for (let i = 0; i < imports.length; i++) {
		const it = imports[i];
		const i0: Record<string, unknown> = await loadModule(it);
		const prepared = prepareFromExports(i0);

		tables.push(...prepared.tables);
		views.push(...prepared.views);
		relations.push(...prepared.relations);
	}
	return { tables: Array.from(new Set(tables)), views, relations };
};

export const prepareFromExports = (exports: Record<string, unknown>) => {
	const tables: AnyClickHouseTable[] = [];
	const views: AnyClickHouseView[] = [];
	const relations: Relations[] = [];

	const i0values = Object.values(exports);
	i0values.forEach((t) => {
		if (is(t, ClickHouseTable)) {
			tables.push(t);
		} else if (is(t, ClickHouseViewClass)) {
			views.push(t as ClickHouseView);
		}

		if (is(t, Relations)) {
			relations.push(t);
		}
	});

	return { tables, views, relations };
};
