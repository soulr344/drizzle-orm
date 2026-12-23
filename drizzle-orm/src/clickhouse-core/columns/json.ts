import type { ColumnBuilderBaseConfig, ColumnBuilderRuntimeConfig, MakeColumnConfig } from '~/column-builder.ts';
import type { ColumnBaseConfig } from '~/column.ts';
import { entityKind } from '~/entity.ts';
import type { AnyClickHouseTable } from '~/clickhouse-core/table.ts';
import { ClickHouseColumn, ClickHouseColumnBuilder } from './common.ts';

export class ClickHouseJsonBuilder<T extends ColumnBuilderBaseConfig<'json', 'JSON'>> extends ClickHouseColumnBuilder<T> {
	static override readonly [entityKind]: string = 'ClickHouseJsonBuilder';

	/** @internal */
	override build<TTableName extends string>(
		table: AnyClickHouseTable<{ name: TTableName }>,
	): ClickHouseJson<MakeColumnConfig<T, TTableName>> {
		return new ClickHouseJson<MakeColumnConfig<T, TTableName>>(
			table,
			this.config as ColumnBuilderRuntimeConfig<any, any>,
		);
	}
}

export class ClickHouseJson<T extends ColumnBaseConfig<'json', 'JSON'>> extends ClickHouseColumn<T> {
	static override readonly [entityKind]: string = 'ClickHouseJson';

	override mapToDriverValue(value: unknown): string {
		return JSON.stringify(value);
	}

	override mapFromDriverValue(value: unknown): unknown {
		return typeof value === 'string' ? JSON.parse(value) : value;
	}
}

export function json<TData = unknown, TName extends string = ''>(name?: TName): ClickHouseJsonBuilder<{
	name: TName;
	dataType: 'json';
	columnType: 'JSON';
	data: TData;
	driverParam: string;
	enumValues: undefined;
}> {
	return new ClickHouseJsonBuilder((name ?? '') as TName, 'json', 'JSON');
}
