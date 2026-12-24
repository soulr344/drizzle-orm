import type { Casing } from '~/casing.ts';
import { entityKind, is } from '~/entity.ts';
import type { BuildColumns, ColumnBuilderBase } from '~/column-builder.ts';
import type { SQL } from '~/sql/sql.ts';
import type { ClickHouseTableExtraConfig, ClickHouseTableFn } from './table.ts';
import { clickhouseTableWithSchema } from './table.ts';
import type { ClickHouseViewFn } from './view.ts';
import { clickhouseMaterializedViewWithSchema, clickhouseViewWithSchema } from './view.ts';

export class ClickHouseSchema<TName extends string = string> {
	static readonly [entityKind]: string = 'ClickHouseSchema';
	static [Symbol.hasInstance](value: unknown): boolean {
		return is(value, this);
	}

	constructor(
		public readonly schemaName: TName,
		protected casing: Casing | undefined,
	) {}

	table: ClickHouseTableFn<TName> = ((
		name: string,
		columns: Record<string, ColumnBuilderBase> | ((columnTypes: any) => Record<string, ColumnBuilderBase>),
		extraConfig?: (self: any) => ClickHouseTableExtraConfig,
	) => {
		return clickhouseTableWithSchema(name, columns as any, extraConfig, this.schemaName, this.casing);
	}) as ClickHouseTableFn<TName>;

	view = ((name: string, columns?: Record<string, ColumnBuilderBase>) => {
		return clickhouseViewWithSchema(name, columns, this.schemaName, this.casing);
	}) as ClickHouseViewFn<TName>;

	materializedView = ((name: string, columns?: Record<string, ColumnBuilderBase>) => {
		return clickhouseMaterializedViewWithSchema(name, this.schemaName, columns, this.casing);
	}) as ClickHouseViewFn<TName>;
}

export function clickhouseSchema<TName extends string>(name: TName): ClickHouseSchema<TName>;
/** @internal */
export function clickhouseSchema<TName extends string>(name: TName, casing: Casing | undefined): ClickHouseSchema<TName>;
export function clickhouseSchema<TName extends string>(name: TName, casing?: Casing): ClickHouseSchema<TName> {
	return new ClickHouseSchema(name, casing);
}
