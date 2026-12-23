import type { ClickHouseSchema, ClickHouseTable } from './serializer/clickhouseSchema';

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

export const applyClickHouseSnapshotsDiff = (
	prev: ClickHouseSchema,
	cur: ClickHouseSchema,
): {
	sqlStatements: string[];
	_meta: ClickHouseSchema['_meta'];
} => {
	const sqlStatements: string[] = [];
	const _meta: ClickHouseSchema['_meta'] = { tables: {}, columns: {} };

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

	return { sqlStatements, _meta };
};
