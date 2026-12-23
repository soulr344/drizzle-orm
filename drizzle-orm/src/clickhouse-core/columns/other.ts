import type { ColumnBuilderBaseConfig, ColumnBuilderRuntimeConfig, MakeColumnConfig } from '~/column-builder.ts';
import type { ColumnBaseConfig } from '~/column.ts';
import { entityKind } from '~/entity.ts';
import type { AnyClickHouseTable } from '~/clickhouse-core/table.ts';
import { ClickHouseColumn, ClickHouseColumnBuilder } from './common.ts';

export class ClickHouseBoolBuilder<T extends ColumnBuilderBaseConfig<'boolean', 'Bool'>>
	extends ClickHouseColumnBuilder<T>
{
	static override readonly [entityKind]: string = 'ClickHouseBoolBuilder';

	/** @internal */
	override build<TTableName extends string>(
		table: AnyClickHouseTable<{ name: TTableName }>,
	): ClickHouseBool<MakeColumnConfig<T, TTableName>> {
		return new ClickHouseBool<MakeColumnConfig<T, TTableName>>(
			table,
			this.config as ColumnBuilderRuntimeConfig<any, any>,
		);
	}
}

export class ClickHouseBool<T extends ColumnBaseConfig<'boolean', 'Bool'>> extends ClickHouseColumn<T> {
	static override readonly [entityKind]: string = 'ClickHouseBool';

	override mapToDriverValue(value: boolean): number {
		return value ? 1 : 0;
	}

	override mapFromDriverValue(value: boolean | number | string): boolean {
		if (typeof value === 'boolean') {
			return value;
		}
		if (typeof value === 'string') {
			return value === 'true' || value === '1';
		}
		return value === 1;
	}
}

export function bool<TName extends string>(name?: TName): ClickHouseBoolBuilder<{
	name: TName;
	dataType: 'boolean';
	columnType: 'Bool';
	data: boolean;
	driverParam: number;
	enumValues: undefined;
}> {
	return new ClickHouseBoolBuilder((name ?? '') as TName, 'boolean', 'Bool');
}

export class ClickHouseUuidBuilder<T extends ColumnBuilderBaseConfig<'string', 'UUID'>>
	extends ClickHouseColumnBuilder<T>
{
	static override readonly [entityKind]: string = 'ClickHouseUuidBuilder';

	/** @internal */
	override build<TTableName extends string>(
		table: AnyClickHouseTable<{ name: TTableName }>,
	): ClickHouseUuid<MakeColumnConfig<T, TTableName>> {
		return new ClickHouseUuid<MakeColumnConfig<T, TTableName>>(
			table,
			this.config as ColumnBuilderRuntimeConfig<any, any>,
		);
	}
}

export class ClickHouseUuid<T extends ColumnBaseConfig<'string', 'UUID'>> extends ClickHouseColumn<T> {
	static override readonly [entityKind]: string = 'ClickHouseUuid';
}

export function uuid<TName extends string>(name?: TName): ClickHouseUuidBuilder<{
	name: TName;
	dataType: 'string';
	columnType: 'UUID';
	data: string;
	driverParam: string;
	enumValues: undefined;
}> {
	return new ClickHouseUuidBuilder((name ?? '') as TName, 'string', 'UUID');
}
