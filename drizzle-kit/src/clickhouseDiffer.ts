import type { ClickHouseSchema, ClickHouseTable, ClickHouseView } from './serializer/clickhouseSchema';

const quote = (name: string): string => `\`${name.replace(/`/g, '``')}\``;

const escapeString = (value: string): string => value.replace(/\\/g, '\\\\').replace(/'/g, "\\'");

const columnSql = (column: ClickHouseTable['columns'][string]): string => {
	let sql = `${quote(column.name)} ${column.type}`;
	if (column.default !== undefined) {
		const kind = column.defaultKind === 'materialized'
			? 'MATERIALIZED'
			: column.defaultKind === 'alias'
			? 'ALIAS'
			: column.defaultKind === 'ephemeral'
			? 'EPHEMERAL'
			: 'DEFAULT';
		sql += ` ${kind} ${column.default}`;
	}
	if (column.codec && column.codec.length > 0) {
		sql += ` CODEC(${column.codec.join(', ')})`;
	}
	if (column.ttl) {
		sql += ` TTL ${column.ttl}`;
	}
	if (column.comment) {
		sql += ` COMMENT '${escapeString(column.comment)}'`;
	}
	return sql;
};

export const createTableSql = (table: ClickHouseTable): string => {
	const columns = Object.values(table.columns).map((it) => `\t${columnSql(it)}`).join(',\n');

	const engineName = table.engine ?? 'MergeTree';
	const engineArgs = table.engineArgs?.length ? `(${table.engineArgs.join(', ')})` : '()';
	const orderBy = `ORDER BY (${(table.orderBy.length > 0 ? table.orderBy : ['tuple()']).join(', ')})`;

	const parts = [
		`CREATE TABLE ${quote(table.name)} (\n${columns}\n) ENGINE = ${engineName}${engineArgs}`,
		table.partitionBy?.length ? `PARTITION BY (${table.partitionBy.join(', ')})` : undefined,
		orderBy,
		table.primaryKey?.length ? `PRIMARY KEY (${table.primaryKey.join(', ')})` : undefined,
		table.sampleBy?.length ? `SAMPLE BY (${table.sampleBy.join(', ')})` : undefined,
		table.ttl ? `TTL ${table.ttl}` : undefined,
		table.settings && Object.keys(table.settings).length > 0
			? `SETTINGS ${Object.entries(table.settings).map(([key, value]) => `${key} = ${value}`).join(', ')}`
			: undefined,
		table.comment ? `COMMENT '${escapeString(table.comment)}'` : undefined,
	].filter((it): it is string => it !== undefined);

	return parts.join('\n') + ';';
};

const createViewSql = (view: ClickHouseView): string => {
	const materialized = view.materialized ? 'MATERIALIZED ' : '';
	const to = view.materialized && view.to ? ` TO ${quote(view.to)}` : '';
	const engine = view.materialized && view.engine
		? ` ENGINE = ${view.engine}${view.engineArgs?.length ? `(${view.engineArgs.join(', ')})` : '()'}`
		: '';
	const partitionBy = view.partitionBy?.length ? ` PARTITION BY (${view.partitionBy.join(', ')})` : '';
	const orderBy = view.orderBy?.length ? ` ORDER BY (${view.orderBy.join(', ')})` : '';
	const primaryKey = view.primaryKey?.length ? ` PRIMARY KEY (${view.primaryKey.join(', ')})` : '';
	const sampleBy = view.sampleBy?.length ? ` SAMPLE BY (${view.sampleBy.join(', ')})` : '';
	const ttl = view.ttl ? ` TTL ${view.ttl}` : '';
	const settings = view.settings && Object.keys(view.settings).length > 0
		? ` SETTINGS ${Object.entries(view.settings).map(([key, value]) => `${key} = ${value}`).join(', ')}`
		: '';
	return `CREATE ${materialized}VIEW ${quote(view.name)}${to}${engine}${partitionBy}${orderBy}${primaryKey}${sampleBy}${ttl}${settings} AS ${view.definition ?? 'select 1'};`;
};

const dropViewSql = (view: ClickHouseView): string =>
	`DROP ${view.materialized ? 'TABLE' : 'VIEW'} IF EXISTS ${quote(view.name)};`;

export const applyClickHouseSnapshotsDiff = (
	prev: ClickHouseSchema,
	cur: ClickHouseSchema,
): {
	sqlStatements: string[];
	_meta: ClickHouseSchema['_meta'];
} => {
	const sqlStatements: string[] = [];
	const _meta: ClickHouseSchema['_meta'] = { tables: {}, columns: {} };

	for (const [key, prevView] of Object.entries(prev.views)) {
		if (!cur.views[key] && !prevView.existing) {
			sqlStatements.push(dropViewSql(prevView));
		}
	}

	for (const [key, curTable] of Object.entries(cur.tables)) {
		const prevTable = prev.tables[key];

		if (!prevTable) {
			sqlStatements.push(createTableSql(curTable));
			continue;
		}

		for (const [columnName, curColumn] of Object.entries(curTable.columns)) {
			const prevColumn = prevTable.columns[columnName];
			if (!prevColumn) {
				sqlStatements.push(
					`ALTER TABLE ${quote(curTable.name)} ADD COLUMN ${columnSql(curColumn)};`,
				);
			} else if (JSON.stringify(prevColumn) !== JSON.stringify(curColumn)) {
				sqlStatements.push(
					`ALTER TABLE ${quote(curTable.name)} MODIFY COLUMN ${columnSql(curColumn)};`,
				);
			}
		}

		for (const columnName of Object.keys(prevTable.columns)) {
			if (!curTable.columns[columnName]) {
				sqlStatements.push(`ALTER TABLE ${quote(curTable.name)} DROP COLUMN ${quote(columnName)};`);
			}
		}

		if (prevTable.engine !== curTable.engine || JSON.stringify(prevTable.orderBy) !== JSON.stringify(curTable.orderBy)) {
			sqlStatements.push(
				`-- [warning] ClickHouse cannot alter ENGINE or ORDER BY in place for table ${curTable.name}: ${prevTable.engine ?? 'MergeTree'}(${prevTable.orderBy.join(', ')}) -> ${curTable.engine ?? 'MergeTree'}(${curTable.orderBy.join(', ')}). Recreate the table manually if this change is required.`,
			);
		}
	}

	for (const [key, prevTable] of Object.entries(prev.tables)) {
		if (!cur.tables[key]) {
			sqlStatements.push(`DROP TABLE ${quote(prevTable.name)};`);
		}
	}

	for (const [key, curView] of Object.entries(cur.views)) {
		if (curView.existing) {
			continue;
		}
		const prevView = prev.views[key];
		if (prevView && !prevView.existing) {
			const unchanged = prevView.definition === curView.definition
				&& prevView.materialized === curView.materialized
				&& prevView.engine === curView.engine
				&& JSON.stringify(prevView.engineArgs) === JSON.stringify(curView.engineArgs)
				&& prevView.to === curView.to;
			if (unchanged) {
				continue;
			}
			sqlStatements.push(dropViewSql(prevView));
		}
		sqlStatements.push(createViewSql(curView));
	}

	return { sqlStatements, _meta };
};
