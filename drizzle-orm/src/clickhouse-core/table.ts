import { type Casing, getCasingFn } from '~/casing.ts';
import type { BuildColumns, BuildExtraConfigColumns, ColumnBuilderBase } from '~/column-builder.ts';
import { entityKind } from '~/entity.ts';
import { type InferTableColumnsModels, Table, type TableConfig as TableConfigBase, type UpdateTableConfig } from '~/table.ts';
import type { SQL } from '~/sql/sql.ts';
import { getClickHouseColumnBuilders, type ClickHouseColumnBuilders } from './columns/all.ts';
import type { ClickHouseColumn, ClickHouseColumnBuilder } from './columns/common.ts';
import type { ClickHouseEngine } from './engine.ts';

export type ClickHouseIndexExpression = ClickHouseColumn | SQL | string;

export type ClickHouseIndex = {
	name: string;
	expression: ClickHouseIndexExpression;
	type: string;
	granularity: number;
};

export type ClickHouseProjection = {
	name: string;
	definition: SQL | string;
};

export function clickhouseIndex(
	name: string,
	expression: ClickHouseIndexExpression,
	type: string,
	granularity: number,
): ClickHouseIndex {
	return { name, expression, type, granularity };
}

export function clickhouseProjection(name: string, definition: SQL | string): ClickHouseProjection {
	return { name, definition };
}

export type ClickHouseTableExtraConfig = {
	engine?: ClickHouseEngine;
	orderBy?: (ClickHouseColumn | SQL)[];
	partitionBy?: (ClickHouseColumn | SQL)[];
	primaryKey?: (ClickHouseColumn | SQL)[];
	sampleBy?: (ClickHouseColumn | SQL)[];
	ttl?: SQL;
	settings?: Record<string, string | number>;
	comment?: string;
	indexes?: ClickHouseIndex[];
	projections?: ClickHouseProjection[];
};

export type TableConfig = TableConfigBase<Record<string, ClickHouseColumn>>;

export class ClickHouseTable<T extends TableConfig = TableConfig> extends Table<T> {
	static override readonly [entityKind]: string = 'ClickHouseTable';

	/** @internal */
	override [Table.Symbol.Columns]!: NonNullable<T['columns']>;

	/** @internal */
	override [Table.Symbol.ExtraConfigBuilder]:
		| ((self: Record<string, ClickHouseColumn>) => ClickHouseTableExtraConfig)
		| undefined = undefined;
}

export type AnyClickHouseTable<TPartial extends Partial<TableConfig> = {}> = ClickHouseTable<
	UpdateTableConfig<TableConfig, TPartial>
>;

export type ClickHouseTableWithColumns<T extends TableConfig> =
	& ClickHouseTable<T>
	& {
		[Key in keyof T['columns']]: T['columns'][Key];
	}
	& InferTableColumnsModels<T['columns']>;

export function clickhouseTableWithSchema<
	TTableName extends string,
	TSchemaName extends string | undefined,
	TColumnsMap extends Record<string, ColumnBuilderBase>,
>(
	name: TTableName,
	columns: TColumnsMap | ((columnTypes: ClickHouseColumnBuilders) => TColumnsMap),
	extraConfig:
		| ((
			self: BuildColumns<TTableName, TColumnsMap, 'clickhouse'>,
		) => ClickHouseTableExtraConfig)
		| undefined,
	schema: TSchemaName,
	casing: Casing | undefined,
	baseName = name,
): ClickHouseTableWithColumns<{
	name: TTableName;
	schema: TSchemaName;
	columns: BuildColumns<TTableName, TColumnsMap, 'clickhouse'>;
	dialect: 'clickhouse';
	isAlias: false;
}> {
	const casingFn = getCasingFn(casing);
	const rawTable = new ClickHouseTable<{
		name: TTableName;
		schema: TSchemaName;
		columns: BuildColumns<TTableName, TColumnsMap, 'clickhouse'>;
		dialect: 'clickhouse';
		isAlias: false;
	}>(name, schema, baseName);

	const parsedColumns: TColumnsMap = typeof columns === 'function'
		? columns(getClickHouseColumnBuilders())
		: columns;

	const builtColumns = Object.fromEntries(
		Object.entries(parsedColumns).map(([name, colBuilderBase]) => {
			const colBuilder = colBuilderBase as ClickHouseColumnBuilder;
			colBuilder.setName(name, casingFn);
			const column = colBuilder.build(rawTable) as ClickHouseColumn;
			return [name, column];
		}),
	) as unknown as BuildColumns<TTableName, TColumnsMap, 'clickhouse'>;

	const table = Object.assign(rawTable, builtColumns);

	table[Table.Symbol.Columns] = builtColumns;
	table[Table.Symbol.ExtraConfigColumns] = builtColumns as unknown as BuildExtraConfigColumns<
		TTableName,
		TColumnsMap,
		'clickhouse'
	>;

	if (extraConfig) {
		table[Table.Symbol.ExtraConfigBuilder] = extraConfig as unknown as (
			self: Record<string, ClickHouseColumn>,
		) => ClickHouseTableExtraConfig;
	}

	return table as any;
}

export interface ClickHouseTableFn<TSchemaName extends string | undefined = undefined> {
	<
		TTableName extends string,
		TColumnsMap extends Record<string, ColumnBuilderBase>,
	>(
		name: TTableName,
		columns: TColumnsMap,
		extraConfig?: (
			self: BuildColumns<TTableName, TColumnsMap, 'clickhouse'>,
		) => ClickHouseTableExtraConfig,
	): ClickHouseTableWithColumns<{
		name: TTableName;
		schema: TSchemaName;
		columns: BuildColumns<TTableName, TColumnsMap, 'clickhouse'>;
		dialect: 'clickhouse';
		isAlias: false;
	}>;

	<
		TTableName extends string,
		TColumnsMap extends Record<string, ColumnBuilderBase>,
	>(
		name: TTableName,
		columns: (columnTypes: ClickHouseColumnBuilders) => TColumnsMap,
		extraConfig?: (self: BuildColumns<TTableName, TColumnsMap, 'clickhouse'>) => ClickHouseTableExtraConfig,
	): ClickHouseTableWithColumns<{
		name: TTableName;
		schema: TSchemaName;
		columns: BuildColumns<TTableName, TColumnsMap, 'clickhouse'>;
		dialect: 'clickhouse';
		isAlias: false;
	}>;
}

export const clickhouseTable: ClickHouseTableFn = (name, columns, extraConfig) => {
	return clickhouseTableWithSchema(name, columns, extraConfig, undefined, undefined, name);
};

export function clickhouseTableCreator(
	customizeTableName: (name: string) => string,
	casing?: Casing | undefined,
): ClickHouseTableFn {
	return (name, columns, extraConfig) => {
		return clickhouseTableWithSchema(customizeTableName(name) as typeof name, columns, extraConfig, undefined, casing, name);
	};
}
