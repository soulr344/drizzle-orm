import { is } from '~/entity.ts';
import { SQL } from '~/sql/sql.ts';
import { Subquery } from '~/subquery.ts';
import { Table } from '~/table.ts';
import { ViewBaseConfig } from '~/view-common.ts';
import type { ClickHouseColumn } from './columns/common.ts';
import type { ClickHouseTableExtraConfig } from './table.ts';
import { ClickHouseTable } from './table.ts';
import type { ClickHouseView } from './view.ts';
import { ClickHouseViewConfig } from './view-common.ts';
import { ClickHouseViewBase } from './view-base.ts';

export function extractUsedTable(table: ClickHouseTable | ClickHouseViewBase | Subquery | SQL): string[] {
	if (is(table, ClickHouseTable)) {
		return [`${table[Table.Symbol.BaseName]}`];
	}
	if (is(table, ClickHouseViewBase)) {
		return [`${table[ViewBaseConfig].name}`];
	}
	if (is(table, Subquery)) {
		return table._.usedTables ?? [];
	}
	if (is(table, SQL)) {
		return table.usedTables ?? [];
	}
	return [];
}

export function getTableConfig(table: ClickHouseTable) {
	const columns = Object.values(table[ClickHouseTable.Symbol.Columns]);
	const name = table[Table.Symbol.Name];
	const schema = table[Table.Symbol.Schema];
	const baseName = table[Table.Symbol.BaseName];

	const extraConfigBuilder = table[ClickHouseTable.Symbol.ExtraConfigBuilder];

	const extraConfig: ClickHouseTableExtraConfig = extraConfigBuilder !== undefined
		? extraConfigBuilder(table[ClickHouseTable.Symbol.Columns]) ?? {}
		: {};

	return {
		columns,
		name,
		schema,
		baseName,
		engine: extraConfig.engine,
		orderBy: extraConfig.orderBy,
		partitionBy: extraConfig.partitionBy,
		primaryKey: extraConfig.primaryKey,
		sampleBy: extraConfig.sampleBy,
		ttl: extraConfig.ttl,
		settings: extraConfig.settings,
		comment: extraConfig.comment,
	};
}

export function getViewConfig<
	TName extends string = string,
	TExisting extends boolean = boolean,
>(view: ClickHouseView<TName, TExisting>) {
	return {
		...view[ViewBaseConfig],
		...view[ClickHouseViewConfig],
	};
}

export function toArray<T>(value: T | T[]): T[] {
	return Array.isArray(value) ? value : [value];
}

export function getColumnSQLType(column: ClickHouseColumn): string {
	return column.getSQLType();
}
