import type { DB } from '../../utils';
import type { ClickhouseDDL } from './ddl';

const extractExpression = (explain: string): string | null => {
	const match = /^\s*SELECT\s+([\s\S]*?)\s+FROM\s+system\.one\s*$/i.exec(explain.trim());
	if (!match) return null;
	return match[1]!
		.split('\n')
		.map((it) => it.trim())
		.filter(Boolean)
		.join(' ');
};

/**
 * Normalizes DDL expressions (defaults, TTL, engine arguments, sort/partition keys) through
 * ClickHouse's own `EXPLAIN SYNTAX` on both the stored DDL and the schema DDL. ClickHouse
 * rewrites expressions on storage (formatting, `CASE` to `multiIf`, operators to functions),
 * so comparing the raw schema text with the introspected expression would otherwise report
 * constant spurious diffs in `push`.
 */
export const normalizeDdlExpressions = async (db: DB, ddl: ClickhouseDDL): Promise<void> => {
	const cache = new Map<string, Promise<string>>();

	const normalize = (expr: string): Promise<string> => {
		const trimmed = expr.trim();
		if (!trimmed) return Promise.resolve(expr);
		let pending = cache.get(trimmed);
		if (!pending) {
			pending = db.query<{ explain: string }>(`EXPLAIN SYNTAX SELECT ${trimmed}`)
				.then((rows) => {
					const explain = rows[0]?.explain;
					if (!explain) return trimmed;
					return extractExpression(explain) ?? trimmed;
				})
				.catch(() => trimmed);
			cache.set(trimmed, pending);
		}
		return pending;
	};

	const projectionCache = new Map<string, Promise<string>>();
	const normalizeProjection = (definition: string): Promise<string> => {
		const trimmed = definition.trim();
		if (!trimmed) return Promise.resolve(definition);
		let pending = projectionCache.get(trimmed);
		if (!pending) {
			pending = db.query<{ explain: string }>(`EXPLAIN SYNTAX ${trimmed}`)
				.then((rows) => {
					const explain = rows[0]?.explain;
					if (!explain) return trimmed;
					return explain
						.replace(/\s+/g, ' ')
						.trim()
						.replace(/\s+FROM\s+system\.one\b/i, '');
				})
				.catch(() => trimmed);
			projectionCache.set(trimmed, pending);
		}
		return pending;
	};

	const normalizeArray = async (values: string[]): Promise<string[]> => {
		if (values.length === 0) return values;
		return Promise.all(values.map(normalize));
	};

	for (const table of ddl.tables.list()) {
		if (table.engineArgs.length > 0) table.engineArgs = await normalizeArray(table.engineArgs);
		if (table.orderBy.length > 0) table.orderBy = await normalizeArray(table.orderBy);
		if (table.partitionBy.length > 0) table.partitionBy = await normalizeArray(table.partitionBy);
		if (table.primaryKey.length > 0) table.primaryKey = await normalizeArray(table.primaryKey);
		if (table.sampleBy.length > 0) table.sampleBy = await normalizeArray(table.sampleBy);
		if (table.ttl) table.ttl = await normalize(table.ttl);
	}

	for (const column of ddl.columns.list()) {
		if (column.default) column.default = await normalize(column.default);
		if (column.ttl) column.ttl = await normalize(column.ttl);
	}

	for (const index of ddl.indexes.list()) {
		if (index.expression) index.expression = await normalize(index.expression);
	}

	for (const projection of ddl.projections.list()) {
		if (projection.definition) projection.definition = await normalizeProjection(projection.definition);
	}

	for (const view of ddl.views.list()) {
		if (view.engineArgs.length > 0) view.engineArgs = await normalizeArray(view.engineArgs);
		if (view.orderBy.length > 0) view.orderBy = await normalizeArray(view.orderBy);
		if (view.partitionBy.length > 0) view.partitionBy = await normalizeArray(view.partitionBy);
		if (view.primaryKey.length > 0) view.primaryKey = await normalizeArray(view.primaryKey);
		if (view.sampleBy.length > 0) view.sampleBy = await normalizeArray(view.sampleBy);
		if (view.ttl) view.ttl = await normalize(view.ttl);
	}
};
