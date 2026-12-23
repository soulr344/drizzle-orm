import type { ColumnBuilderBaseConfig, ColumnBuilderRuntimeConfig, MakeColumnConfig } from '~/column-builder.ts';
import type { ColumnBaseConfig } from '~/column.ts';
import { entityKind } from '~/entity.ts';
import type { AnyClickHouseTable } from '~/clickhouse-core/table.ts';
import { ClickHouseColumn, ClickHouseColumnBuilder } from './common.ts';

export class ClickHouseIpBuilder<T extends ColumnBuilderBaseConfig<'string', string>>
	extends ClickHouseColumnBuilder<T>
{
	static override readonly [entityKind]: string = 'ClickHouseIpBuilder';

	/** @internal */
	override build<TTableName extends string>(
		table: AnyClickHouseTable<{ name: TTableName }>,
	): ClickHouseIp<MakeColumnConfig<T, TTableName>> {
		return new ClickHouseIp<MakeColumnConfig<T, TTableName>>(
			table,
			this.config as ColumnBuilderRuntimeConfig<any, any>,
		);
	}
}

export class ClickHouseIp<T extends ColumnBaseConfig<'string', string>> extends ClickHouseColumn<T> {
	static override readonly [entityKind]: string = 'ClickHouseIp';
}

export function ipv4<TName extends string>(name?: TName): ClickHouseIpBuilder<{
	name: TName;
	dataType: 'string';
	columnType: 'IPv4';
	data: string;
	driverParam: string;
	enumValues: undefined;
}> {
	return new ClickHouseIpBuilder((name ?? '') as TName, 'string', 'IPv4');
}

export function ipv6<TName extends string>(name?: TName): ClickHouseIpBuilder<{
	name: TName;
	dataType: 'string';
	columnType: 'IPv6';
	data: string;
	driverParam: string;
	enumValues: undefined;
}> {
	return new ClickHouseIpBuilder((name ?? '') as TName, 'string', 'IPv6');
}
