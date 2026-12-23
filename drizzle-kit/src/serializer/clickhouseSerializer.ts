import type { AnyClickHouseTable, ClickHouseColumn, ClickHouseDialect as ClickHouseOrmDialect } from 'drizzle-orm/clickhouse-core';
import { ClickHouseDialect, getTableConfig } from 'drizzle-orm/clickhouse-core';
import { is } from 'drizzle-orm';
import { SQL } from 'drizzle-orm';
import type { CasingType } from '../cli/validations/common';
import type { ClickHouseSchemaInternal } from './clickhouseSchema';

export const generateClickHouseSnapshot = (
	tables: AnyClickHouseTable[],
	casing?: CasingType,
): ClickHouseSchemaInternal => {
	const dialect = new ClickHouseDialect({ casing }) as unknown as ClickHouseOrmDialect;
	const exprToString = (it: ClickHouseColumn | SQL): string => dialect.sqlToQuery(it.getSQL(), 'indexes').sql;

	const tablesObj: ClickHouseSchemaInternal['tables'] = {};
	const _meta: ClickHouseSchemaInternal['_meta'] = { tables: {}, columns: {} };

	for (const table of tables) {
		const { name, schema, columns, engine, orderBy, partitionBy, primaryKey, sampleBy, ttl, settings, comment } =
			getTableConfig(table);

		const columnsObject: ClickHouseSchemaInternal['tables'][string]['columns'] = {};
		for (const column of columns) {
			columnsObject[column.name] = {
				name: column.name,
				type: column.getSQLType(),
				notNull: column.notNull,
				default: column.default === undefined
					? undefined
					: is(column.default, SQL)
					? exprToString(column.default)
					: String(column.default),
				defaultKind: column.defaultKind,
				codec: column.codec,
				ttl: column.ttl === undefined ? undefined : exprToString(column.ttl),
			};
		}

		const tableKey = `${schema ?? ''}\u0000${name}`;
		tablesObj[tableKey] = {
			name,
			columns: columnsObject,
			indexes: {},
			foreignKeys: {},
			engine: engine?.name,
			engineArgs: engine?.args?.map((arg) =>
				typeof arg === 'string' || typeof arg === 'number' ? String(arg) : exprToString(arg as any)
			),
			orderBy: orderBy?.map(exprToString) ?? [],
			partitionBy: partitionBy?.map(exprToString),
			primaryKey: primaryKey?.map(exprToString),
			sampleBy: sampleBy?.map(exprToString),
			ttl: ttl === undefined ? undefined : exprToString(ttl),
			settings: settings === undefined
				? undefined
				: Object.fromEntries(Object.entries(settings).map(([key, value]) => [key, String(value)])),
			comment,
		};

		_meta.tables[tableKey] = name;
		for (const columnName of Object.keys(columnsObject)) {
			_meta.columns[`${tableKey}.${columnName}`] = columnName;
		}
	}

	return {
		version: '1',
		dialect: 'clickhouse',
		tables: tablesObj,
		_meta,
	};
};
