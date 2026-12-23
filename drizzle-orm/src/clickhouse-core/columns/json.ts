import type { ColumnBuilderBaseConfig } from '~/column-builder.ts';
import type { ColumnBaseConfig } from '~/column.ts';
import { entityKind } from '~/entity.ts';
import type { ClickHouseTable } from '~/clickhouse-core/table.ts';
import { ClickHouseColumn, ClickHouseColumnBuilder } from './common.ts';

export class ClickHouseJsonBuilder<T extends ColumnBuilderBaseConfig<'object json'>> extends ClickHouseColumnBuilder<T> {
	static override readonly [entityKind]: string = 'ClickHouseJsonBuilder';

	/** @internal */
	override build(table: ClickHouseTable) {
		return new ClickHouseJson(table, this.config as any);
	}
}

export class ClickHouseJson<T extends ColumnBaseConfig<'object json'>> extends ClickHouseColumn<T> {
	static override readonly [entityKind]: string = 'ClickHouseJson';

	override mapToDriverValue = (value: unknown): string => {
		return JSON.stringify(value);
	};

	override mapFromDriverValue = (value: unknown): unknown => {
		return typeof value === 'string' ? JSON.parse(value) : value;
	};
}

export function json<TData = unknown, TName extends string = ''>(name?: TName): ClickHouseJsonBuilder<{
	name: TName;
	dataType: 'object json';
	data: TData;
	driverParam: string;
}> {
	return new ClickHouseJsonBuilder((name ?? '') as TName, 'object json', 'JSON');
}
