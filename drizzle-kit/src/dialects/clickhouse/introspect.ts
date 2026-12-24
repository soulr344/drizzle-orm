import type { IntrospectStage, IntrospectStatus } from '../../cli/views';
import type { DB } from '../../utils';
import { splitExpressions } from '../../utils';
import type { EntityFilter } from '../pull-utils';
import type { Column, Index, InterimSchema, Projection, View, ViewColumn } from './ddl';
import { makeColumn, makeIndex, makeProjection, makeTable, makeView } from './ddl';
import {
	normalizeDefaultExpression,
	normalizeExpression,
	normalizeProjectionDefinition,
	normalizeSettings,
	normalizeType,
	parseEngineFromFull,
	parseKeyExpressions,
	splitClauses,
} from './grammar';

type ProgressCallback = (stage: IntrospectStage, count: number, status: IntrospectStatus) => void;
type QueryCallback = (id: string, rows: Record<string, unknown>[], error: Error | null) => void;

export type TableListItem = { name: string; kind?: 'table' | 'view' };

const traced = <T extends Record<string, unknown>>(
	id: string,
	queryCallback: QueryCallback,
	query: Promise<T[]>,
): Promise<T[]> =>
	query.then((rows) => {
		queryCallback(id, rows, null);
		return rows;
	}).catch((err) => {
		queryCallback(id, [], err);
		throw err;
	});

// ClickHouse string literals take backslash escapes: both `\` and `'` are escaped
const sqlString = (value: string) => `'${value.replaceAll('\\', '\\\\').replaceAll("'", "\\'")}'`;
const sqlList = (values: string[]) => values.map(sqlString).join(', ');

const parseCodec = (raw: string | undefined): string[] => {
	if (!raw) return [];
	const match = /^CODEC\((.*)\)$/s.exec(raw.trim());
	const inner = match ? match[1]! : raw;
	return splitExpressions(inner).map((it) => it.trim()).filter(Boolean);
};

const parseDefaultKind = (raw: string | undefined): Column['defaultKind'] => {
	switch ((raw ?? '').trim().toUpperCase()) {
		case 'MATERIALIZED':
			return 'materialized';
		case 'ALIAS':
			return 'alias';
		case 'EPHEMERAL':
			return 'ephemeral';
		default:
			return null;
	}
};

/**
 * Reads the column definitions of a `CREATE TABLE` query and maps each column name to its
 * `TTL` expression. ClickHouse exposes column TTL only in the create query.
 */
const parseColumnTtls = (createTableQuery: string | undefined): Map<string, string> => {
	const result = new Map<string, string>();
	if (!createTableQuery) return result;
	const open = createTableQuery.indexOf('(');
	if (open < 0) return result;
	let depth = 0;
	let end = -1;
	let inString = false;
	let inBacktick = false;
	for (let i = open; i < createTableQuery.length; i++) {
		const ch = createTableQuery[i]!;
		if (inString) {
			if (ch === '\\') {
				i++;
				continue;
			}
			if (ch === '\'') {
				if (createTableQuery[i + 1] === '\'') i++;
				else inString = false;
			}
			continue;
		}
		if (inBacktick) {
			if (ch === '`') {
				if (createTableQuery[i + 1] === '`') i++;
				else inBacktick = false;
			}
			continue;
		}
		if (ch === '\'') {
			inString = true;
			continue;
		}
		if (ch === '`') {
			inBacktick = true;
			continue;
		}
		if (ch === '(') depth++;
		else if (ch === ')') {
			depth--;
			if (depth === 0) {
				end = i;
				break;
			}
		}
	}
	if (end < 0) return result;
	const body = createTableQuery.slice(open + 1, end);
	for (const definition of splitExpressions(body)) {
		const trimmed = definition.trim();
		if (!trimmed) continue;
		let name: string;
		let rest: string;
		if (trimmed.startsWith('`')) {
			let i = 1;
			let parsed = '';
			let closed = false;
			while (i < trimmed.length) {
				const ch = trimmed[i]!;
				if (ch === '`') {
					if (trimmed[i + 1] === '`') {
						parsed += '`';
						i += 2;
						continue;
					}
					closed = true;
					break;
				}
				parsed += ch;
				i++;
			}
			if (!closed) continue;
			name = parsed;
			rest = trimmed.slice(i + 1).trim();
		} else {
			const match = /^([^\s]+)\s+([\s\S]*)$/.exec(trimmed);
			if (!match) continue;
			name = match[1]!;
			rest = match[2]!;
		}
		const ttlMatch = /(?:^|\s)TTL\s+([\s\S]+?)(?=\s+(?:COMMENT|CODEC|DEFAULT|MATERIALIZED|ALIAS|EPHEMERAL)\b|$)/i.exec(
			rest,
		);
		if (ttlMatch?.[1]) {
			result.set(name, normalizeExpression(ttlMatch[1]));
		}
	}
	return result;
};

const parseViewEngineConfig = (createTableQuery: string | undefined) => {
	if (!createTableQuery) {
		return {
			engine: null as string | null,
			engineArgs: [] as string[],
			orderBy: [] as string[],
			partitionBy: [] as string[],
			primaryKey: [] as string[],
			sampleBy: [] as string[],
			ttl: null as string | null,
			settings: [] as string[],
		};
	}
	const engineIdx = /\bENGINE\s*=\s*/i.exec(createTableQuery);
	if (!engineIdx) {
		return {
			engine: null,
			engineArgs: [],
			orderBy: [],
			partitionBy: [],
			primaryKey: [],
			sampleBy: [],
			ttl: null,
			settings: [],
		};
	}
	const start = engineIdx.index + engineIdx[0].length;
	const after = createTableQuery.slice(start);
	const asMatch = /\s+AS\s+(?=(?:SELECT|WITH)\b)/i.exec(after);
	const clauseText = (asMatch ? after.slice(0, asMatch.index) : after).trim();
	const clauses = splitClauses(clauseText);
	const orderBy = clauses.orderBy ?? [];
	return {
		engine: clauses.engine,
		engineArgs: clauses.engineArgs,
		orderBy,
		partitionBy: clauses.partitionBy ?? [],
		primaryKey: clauses.primaryKey && clauses.primaryKey.length > 0 ? clauses.primaryKey : orderBy,
		sampleBy: clauses.sampleBy ?? [],
		ttl: clauses.ttl ?? null,
		settings: clauses.settings ?? [],
	};
};

type SystemTableRow = {
	name: string;
	engine: string;
	engine_full: string;
	partition_key: string;
	sorting_key: string;
	primary_key: string;
	sampling_key: string;
	create_table_query: string;
	comment: string;
};

/**
 * Lists the tables and views of the database that pass the filter, without their columns:
 * see `introspectDetails`. Table rows carry the table engine, keys, TTL, settings and comment.
 */
export const introspectCatalog = async (
	db: DB,
	database: string = 'default',
	filter: EntityFilter = () => true,
	progressCallback: ProgressCallback = () => {},
	queryCallback: QueryCallback = () => {},
) => {
	progressCallback('tables', 0, 'fetching');
	const rows = await traced(
		'tables',
		queryCallback,
		db.query<SystemTableRow>(`
			SELECT
				name,
				engine,
				engine_full,
				partition_key,
				sorting_key,
				primary_key,
				sampling_key,
				create_table_query,
				comment
			FROM system.tables
			WHERE database = ${sqlString(database)} AND NOT is_temporary AND NOT startsWith(name, '.inner')
			ORDER BY name
		`),
	);

	const relations: TableListItem[] = [];
	const tables: InterimSchema['tables'] = [];

	for (const row of rows) {
		if (!filter({ type: 'table', schema: false, name: row.name })) continue;
		const isView = row.engine === 'View' || row.engine === 'MaterializedView';
		relations.push({ name: row.name, kind: isView ? 'view' : 'table' });
		if (isView) continue;

		const keys = parseEngineFromFull(row.engine_full, row.engine);
		const clauses = splitClauses(row.engine_full ?? '');
		const orderBy = parseKeyExpressions(row.sorting_key);
		const primaryKey = parseKeyExpressions(row.primary_key);

		tables.push(makeTable({
			name: row.name,
			engine: row.engine || null,
			engineArgs: keys.args,
			orderBy,
			partitionBy: parseKeyExpressions(row.partition_key),
			primaryKey: primaryKey.length > 0 ? primaryKey : orderBy,
			sampleBy: parseKeyExpressions(row.sampling_key),
			ttl: clauses.ttl ?? null,
			settings: normalizeSettings(clauses.settings ?? []),
			comment: row.comment ? row.comment : null,
		}));
	}
	progressCallback('tables', tables.length, 'done');

	return { database, tables, relations };
};

export type IntrospectCatalog = Awaited<ReturnType<typeof introspectCatalog>>;

type ColumnJoinRow = {
	table: string;
	name: string;
	type: string;
	default_kind: string;
	default_expression: string;
	compression_codec: string;
	create_table_query: string;
	comment: string;
};

/** Columns of the given relations. When they are every relation of the catalog, no name list is sent. */
export const introspectDetails = async (
	db: DB,
	catalog: IntrospectCatalog,
	relations: TableListItem[],
	progressCallback: ProgressCallback = () => {},
	queryCallback: QueryCallback = () => {},
	options: { includeIndexes?: boolean; includeProjections?: boolean } = {},
) => {
	const relationKind = new Map<string, 'table' | 'view'>();
	for (const it of catalog.relations) {
		relationKind.set(it.name, it.kind ?? 'table');
	}
	const selected: { name: string; kind: 'table' | 'view' }[] = [];
	for (const it of relations) {
		const kind = it.kind ?? relationKind.get(it.name) ?? 'table';
		selected.push({ name: it.name, kind });
	}
	const selectedNames = new Set(selected.map((it) => it.name));
	const tableNames = new Set(selected.filter((it) => it.kind === 'table').map((it) => it.name));
	const viewNames = new Set(selected.filter((it) => it.kind === 'view').map((it) => it.name));
	const everyRelation = catalog.relations.every((it) => selectedNames.has(it.name));

	progressCallback('columns', 0, 'fetching');
	const columnsList = selectedNames.size === 0 ? [] : await traced(
		'columns',
		queryCallback,
		db.query<ColumnJoinRow>(`
			SELECT
				c.table AS table,
				c.name AS name,
				c.type AS type,
				c.default_kind AS default_kind,
				c.default_expression AS default_expression,
				c.compression_codec AS compression_codec,
				t.create_table_query AS create_table_query,
				c.comment AS comment
			FROM system.columns AS c
			INNER JOIN system.tables AS t
				ON t.database = c.database AND t.name = c.table
			WHERE c.database = ${sqlString(catalog.database)}${
			everyRelation ? '' : ` AND c.table IN (${sqlList([...selectedNames])})`
		}
			ORDER BY c.table, c.position
		`),
	);

	const columns: Column[] = [];
	const viewColumns: ViewColumn[] = [];
	const ttlsByTable = new Map<string, Map<string, string>>();

	for (const row of columnsList) {
		if (!selectedNames.has(row.table)) continue;
		if (tableNames.has(row.table)) {
			let ttls = ttlsByTable.get(row.table);
			if (!ttls) {
				ttls = parseColumnTtls(row.create_table_query);
				ttlsByTable.set(row.table, ttls);
			}
			columns.push(makeColumn({
				table: row.table,
				name: row.name,
				type: normalizeType(row.type),
				default: row.default_expression ? normalizeDefaultExpression(row.default_expression) : null,
				defaultKind: parseDefaultKind(row.default_kind),
				codec: parseCodec(row.compression_codec),
				ttl: ttls.get(row.name) ?? null,
				comment: row.comment ? row.comment : null,
			}));
		} else if (viewNames.has(row.table)) {
			viewColumns.push({ view: row.table, name: row.name, type: normalizeType(row.type) });
		}
	}
	progressCallback('columns', columns.length, 'done');

	const includeIndexes = options.includeIndexes ?? true;
	const includeProjections = options.includeProjections ?? true;
	progressCallback('indexes', 0, 'fetching');
	const indexRows = !includeIndexes || tableNames.size === 0 ? [] : await traced(
		'indexes',
		queryCallback,
		db.query<{
			table: string;
			name: string;
			type: string;
			type_full: string;
			expr: string;
			granularity: number;
		}>(`
			SELECT table, name, type, type_full, expr, granularity
			FROM system.data_skipping_indices
			WHERE database = ${sqlString(catalog.database)}${
			everyRelation ? '' : ` AND table IN (${sqlList([...tableNames])})`
		}
			ORDER BY table, name
		`),
	);
	const indexes: Index[] = [];
	for (const row of indexRows) {
		if (!tableNames.has(row.table)) continue;
		indexes.push(makeIndex({
			table: row.table,
			name: row.name,
			expression: normalizeExpression((row.expr ?? '').trim()),
			type: (row.type_full || row.type || '').trim(),
			granularity: Number(row.granularity ?? 1),
		}));
	}
	progressCallback('indexes', indexes.length, 'done');

	progressCallback('projections', 0, 'fetching');
	const projectionRows = !includeProjections || tableNames.size === 0 ? [] : await traced(
		'projections',
		queryCallback,
		db.query<{
			table: string;
			name: string;
			query: string;
		}>(`
			SELECT table, name, query
			FROM system.projections
			WHERE database = ${sqlString(catalog.database)}${
			everyRelation ? '' : ` AND table IN (${sqlList([...tableNames])})`
		}
			ORDER BY table, name
		`),
	);
	const projections: Projection[] = [];
	for (const row of projectionRows) {
		if (!tableNames.has(row.table)) continue;
		projections.push(makeProjection({
			table: row.table,
			name: row.name,
			definition: normalizeProjectionDefinition((row.query ?? '').trim()),
		}));
	}
	progressCallback('projections', projections.length, 'done');

	progressCallback('views', 0, 'fetching');
	const viewRows = viewNames.size === 0 ? [] : await traced(
		'views',
		queryCallback,
		db.query<{
			name: string;
			engine: string;
			create_table_query: string;
			engine_full: string;
			as_select: string;
			target_table: string;
			target_database: string;
		}>(`
			SELECT name, engine, create_table_query, engine_full, as_select, target_table, target_database
			FROM system.tables
			WHERE database = ${sqlString(catalog.database)} AND name IN (${sqlList([...viewNames])})
			ORDER BY name
		`),
	);

	const views: View[] = [];
	for (const row of viewRows) {
		if (!viewNames.has(row.name)) continue;
		const materialized = row.engine === 'MaterializedView';
		const definition = (row.as_select ?? '').trim();
		if (!materialized) {
			views.push(makeView({
				name: row.name,
				materialized: false,
				definition,
			}));
			continue;
		}
		const target = (row.target_table ?? '').trim();
		const to = target && !target.startsWith('.inner') ? target : null;
		if (to) {
			views.push(makeView({ name: row.name, materialized: true, definition, to }));
		} else {
			const config = parseViewEngineConfig(row.create_table_query);
			views.push(makeView({
				name: row.name,
				materialized: true,
				definition,
				engine: config.engine,
				engineArgs: config.engineArgs,
				orderBy: config.orderBy,
				partitionBy: config.partitionBy,
				primaryKey: config.primaryKey,
				sampleBy: config.sampleBy,
				ttl: config.ttl,
				settings: normalizeSettings(config.settings),
			}));
		}
	}
	progressCallback('views', views.length, 'done');

	return {
		columns,
		indexes,
		projections,
		views,
		viewColumns,
	};
};

export const fromDatabase = async (
	db: DB,
	database: string = 'default',
	filter: EntityFilter = () => true,
	progressCallback: ProgressCallback = () => {},
	queryCallback: QueryCallback = () => {},
): Promise<InterimSchema> => {
	const catalog = await introspectCatalog(db, database, filter, progressCallback, queryCallback);
	const { columns, indexes, projections, views, viewColumns } = await introspectDetails(
		db,
		catalog,
		catalog.relations,
		progressCallback,
		queryCallback,
	);
	return { tables: catalog.tables, columns, indexes, projections, views, viewColumns };
};

export const fromDatabaseForDrizzle = async (
	db: DB,
	database: string = 'default',
	filter: EntityFilter = () => true,
	progressCallback: ProgressCallback = () => {},
	queryCallback: QueryCallback = () => {},
	migrations?: { table: string; schema?: string },
): Promise<InterimSchema> => {
	const schema = await fromDatabase(db, database, filter, progressCallback, queryCallback);
	if (!migrations) return schema;
	const table = migrations.table;
	return {
		tables: schema.tables.filter((it) => it.name !== table),
		columns: schema.columns.filter((it) => it.table !== table),
		indexes: schema.indexes.filter((it) => it.table !== table),
		projections: schema.projections.filter((it) => it.table !== table),
		views: schema.views.filter((it) => it.name !== table),
		viewColumns: schema.viewColumns.filter((it) => it.view !== table),
	};
};
