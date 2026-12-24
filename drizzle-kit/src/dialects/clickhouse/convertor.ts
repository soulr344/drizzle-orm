import type { Simplify } from '../../utils';
import type { Column, Index, Projection, TableFull, View } from './ddl';
import {
	engineSupportsKeyClauses,
	escapeForSqlLiteral,
	quoteName,
	renderSettings,
} from './grammar';
import type { JsonStatement } from './statements';

export const convertor = <
	TType extends JsonStatement['type'],
	TStatement extends Extract<JsonStatement, { type: TType }>,
>(
	type: TType,
	convertor: (statement: Simplify<Omit<TStatement, 'type'>>) => string | string[],
) => {
	return {
		type,
		can: (st: JsonStatement) => st.type === type,
		convert: convertor,
	};
};

export const columnDefinition = (column: Column): string => {
	let sql = `${quoteName(column.name)} ${column.type}`;
	if (column.default !== null) {
		const kind = column.defaultKind === 'materialized'
			? 'MATERIALIZED'
			: column.defaultKind === 'alias'
			? 'ALIAS'
			: column.defaultKind === 'ephemeral'
			? 'EPHEMERAL'
			: 'DEFAULT';
		sql += ` ${kind} ${column.default}`;
	} else if (column.defaultKind === 'ephemeral') {
		sql += ' EPHEMERAL';
	}
	if (column.codec.length > 0) {
		sql += ` CODEC(${column.codec.join(', ')})`;
	}
	if (column.ttl) {
		sql += ` TTL ${column.ttl}`;
	}
	if (column.comment !== null && column.comment !== undefined && column.comment !== '') {
		sql += ` COMMENT '${escapeForSqlLiteral(column.comment)}'`;
	}
	return sql;
};

const sameStringArray = (a: string[], b: string[]): boolean =>
	a.length === b.length && a.every((it, i) => it === b[i]);

export const indexDefinition = (index: Index): string =>
	`INDEX ${quoteName(index.name)} ${index.expression} TYPE ${index.type} GRANULARITY ${index.granularity}`;

export const projectionDefinition = (projection: Projection): string =>
	`PROJECTION ${quoteName(projection.name)} (${projection.definition})`;

const createTable = (table: TableFull): string[] => {
	const columnDefs = [
		...table.columns.map((it) => `\t${columnDefinition(it)}`),
		...(table.indexes ?? []).map((it) => `\t${indexDefinition(it)}`),
		...(table.projections ?? []).map((it) => `\t${projectionDefinition(it)}`),
	].join(',\n');
	const columns = columnDefs;
	const engine = table.engine ?? 'MergeTree';
	const args = table.engineArgs.length > 0 ? `(${table.engineArgs.join(', ')})` : '()';
	const orderBy = table.orderBy.length > 0 ? table.orderBy : ['tuple()'];
	const supportsKeys = engineSupportsKeyClauses(engine);

	const parts: string[] = [
		`CREATE TABLE ${quoteName(table.name)} (\n${columns}\n) ENGINE = ${engine}${args}`,
	];
	if (supportsKeys) {
		if (table.partitionBy.length > 0) {
			parts.push(`PARTITION BY (${table.partitionBy.join(', ')})`);
		}
		if (table.primaryKey.length > 0 && !sameStringArray(table.primaryKey, table.orderBy)) {
			parts.push(`PRIMARY KEY (${table.primaryKey.join(', ')})`);
		}
		parts.push(`ORDER BY (${orderBy.join(', ')})`);
		if (table.sampleBy.length > 0) {
			parts.push(`SAMPLE BY (${table.sampleBy.join(', ')})`);
		}
		if (table.ttl) {
			parts.push(`TTL ${table.ttl}`);
		}
		if (table.settings.length > 0) {
			parts.push(`SETTINGS ${renderSettings(table.settings)}`);
		}
	}
	if (table.comment !== null && table.comment !== '') {
		parts.push(`COMMENT '${escapeForSqlLiteral(table.comment)}'`);
	}
	return [parts.join('\n') + ';'];
};

const createView = (view: View): string[] => {
	const parts: string[] = [`CREATE ${view.materialized ? 'MATERIALIZED ' : ''}VIEW ${quoteName(view.name)}`];

	if (view.materialized) {
		if (view.to) {
			parts.push(`TO ${quoteName(view.to)}`);
		} else {
			const engine = view.engine ?? 'MergeTree';
			const args = view.engineArgs.length > 0 ? `(${view.engineArgs.join(', ')})` : '()';
			parts.push(`ENGINE = ${engine}${args}`);
			if (engineSupportsKeyClauses(engine)) {
				if (view.partitionBy.length > 0) {
					parts.push(`PARTITION BY (${view.partitionBy.join(', ')})`);
				}
				if (view.primaryKey.length > 0 && !sameStringArray(view.primaryKey, view.orderBy)) {
					parts.push(`PRIMARY KEY (${view.primaryKey.join(', ')})`);
				}
				const orderBy = view.orderBy.length > 0 ? view.orderBy : ['tuple()'];
				parts.push(`ORDER BY (${orderBy.join(', ')})`);
				if (view.sampleBy.length > 0) {
					parts.push(`SAMPLE BY (${view.sampleBy.join(', ')})`);
				}
				if (view.ttl) {
					parts.push(`TTL ${view.ttl}`);
				}
				if (view.settings.length > 0) {
					parts.push(`SETTINGS ${renderSettings(view.settings)}`);
				}
			}
		}
	}

	parts.push(`AS ${view.definition}`);
	return [parts.join(' ') + ';'];
};

const dropViewSql = (view: Pick<View, 'name'>): string => {
	return `DROP VIEW IF EXISTS ${quoteName(view.name)};`;
};

const isChangePair = (value: unknown): value is { from: any; to: any } =>
	typeof value === 'object' && value !== null && 'from' in value && 'to' in value;

const changedPairs = (diff: Record<string, unknown>): [string, { from: any; to: any }][] => {
	return Object.entries(diff)
		.filter(([key, value]) => !['$diffType', '$left', '$right', 'entityType', 'name'].includes(key) && isChangePair(value))
		.map(([key, value]) => [key, value as { from: any; to: any }]);
};

const alterTable = (diff: Record<string, unknown>): string[] => {
	const tableName = (diff.$right as { name: string }).name;
	const changes = changedPairs(diff);
	if (changes.length === 0) return [];
	const statements: string[] = [];

	const unsupported: string[] = [];
	for (const [field, pair] of changes) {
		if (field === 'settings') {
			const oldMap = new Map<string, string>(
				(pair.from as string[]).map((it) => {
					const idx = it.indexOf('=');
					return [it.slice(0, idx), it.slice(idx + 1)];
				}),
			);
			const newMap = new Map<string, string>(
				(pair.to as string[]).map((it) => {
					const idx = it.indexOf('=');
					return [it.slice(0, idx), it.slice(idx + 1)];
				}),
			);
			const removed: string[] = [];
			for (const key of oldMap.keys()) {
				if (!newMap.has(key)) removed.push(key);
			}
			const modified: string[] = [];
			for (const [key, value] of newMap) {
				if (oldMap.get(key) !== value) modified.push(`${key} = ${value}`);
			}
			if (modified.length > 0) {
				statements.push(`ALTER TABLE ${quoteName(tableName)} MODIFY SETTING ${modified.join(', ')};`);
			}
			for (const key of removed) {
				statements.push(`ALTER TABLE ${quoteName(tableName)} RESET SETTING ${key};`);
			}
		} else if (field === 'ttl') {
			if (pair.to) {
				statements.push(`ALTER TABLE ${quoteName(tableName)} MODIFY TTL ${pair.to};`);
			} else {
				statements.push(`ALTER TABLE ${quoteName(tableName)} REMOVE TTL;`);
			}
		} else if (field === 'comment') {
			const comment = pair.to as string | null;
			statements.push(
				`ALTER TABLE ${quoteName(tableName)} MODIFY COMMENT ${
					comment ? `'${escapeForSqlLiteral(comment)}'` : '\'\''
				};`,
			);
		} else {
			unsupported.push(field);
		}
	}

	if (unsupported.length > 0) {
		const details = gateDetails(changes);
		statements.unshift(
			`-- [warning] ClickHouse cannot alter ${unsupported.join(', ')} of table ${quoteName(tableName)} in place `
				+ `(${details}). Recreate the table manually if this change is required.`,
		);
	}

	return statements;
};

const gateDetails = (changes: [string, { from: any; to: any }][]): string => {
	return changes.map(([field, pair]) => `${field}: ${JSON.stringify(pair.from)} -> ${JSON.stringify(pair.to)}`).join(
		'; ',
	);
};

const convertors = [
	convertor('create_table', (st) => createTable(st.table)),
	convertor('drop_table', (st) => `DROP TABLE IF EXISTS ${quoteName(st.table)};`),
	convertor('rename_table', (st) => `RENAME TABLE ${quoteName(st.from)} TO ${quoteName(st.to)};`),
	convertor('add_column', (st) => `ALTER TABLE ${quoteName(st.column.table)} ADD COLUMN ${columnDefinition(st.column)};`),
	convertor('drop_column', (st) => `ALTER TABLE ${quoteName(st.column.table)} DROP COLUMN ${quoteName(st.column.name)};`),
	convertor('rename_column', (st) => {
		return `ALTER TABLE ${quoteName(st.table)} RENAME COLUMN ${quoteName(st.from)} TO ${quoteName(st.to)};`;
	}),
	convertor('alter_column', (st) => {
		return `ALTER TABLE ${quoteName(st.column.table)} MODIFY COLUMN ${columnDefinition(st.column)};`;
	}),
	convertor('alter_table', (st) => alterTable(st.diff as unknown as Record<string, unknown>)),
	convertor('add_index', (st) => `ALTER TABLE ${quoteName(st.index.table)} ADD ${indexDefinition(st.index)};`),
	convertor('drop_index', (st) => `ALTER TABLE ${quoteName(st.index.table)} DROP INDEX ${quoteName(st.index.name)};`),
	convertor('add_projection', (st) =>
		`ALTER TABLE ${quoteName(st.projection.table)} ADD ${projectionDefinition(st.projection)};`),
	convertor('drop_projection', (st) =>
		`ALTER TABLE ${quoteName(st.projection.table)} DROP PROJECTION ${quoteName(st.projection.name)};`),
	convertor('create_view', (st) => createView(st.view)),
	convertor('drop_view', (st) => dropViewSql(st.view)),
	convertor('rename_view', (st) => `RENAME TABLE ${quoteName(st.from)} TO ${quoteName(st.to)};`),
	convertor('alter_view', (st) => {
		const old = st.diff.$left as unknown as View;
		return [dropViewSql(old), ...createView(st.view)];
	}),
];

export function fromJson(
	statements: JsonStatement[],
) {
	const grouped = statements
		.map((statement) => {
			const filtered = convertors.filter((it) => it.can(statement));
			const convertor = filtered.length === 1 ? filtered[0] : undefined;
			if (!convertor) throw new Error(`No convertor for: ${statement.type} statement`);

			const sqlStatements = convertor.convert(statement as never);
			const statements = typeof sqlStatements === 'string' ? [sqlStatements] : sqlStatements;
			return { jsonStatement: statement, sqlStatements: statements };
		});

	return {
		sqlStatements: grouped.map((it) => it.sqlStatements).flat(),
		groupedStatements: grouped,
	};
}
