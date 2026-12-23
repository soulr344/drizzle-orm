import type { ColumnBuilderBaseConfig, ColumnBuilderRuntimeConfig, MakeColumnConfig } from '~/column-builder.ts';
import type { ColumnBaseConfig } from '~/column.ts';
import { entityKind } from '~/entity.ts';
import type { AnyClickHouseTable } from '~/clickhouse-core/table.ts';
import { ClickHouseColumn, ClickHouseColumnBuilder } from './common.ts';

export class ClickHouseStringBuilder<T extends ColumnBuilderBaseConfig<'string', 'String'>>
	extends ClickHouseColumnBuilder<T>
{
	static override readonly [entityKind]: string = 'ClickHouseStringBuilder';

	/** @internal */
	override build<TTableName extends string>(
		table: AnyClickHouseTable<{ name: TTableName }>,
	): ClickHouseString<MakeColumnConfig<T, TTableName>> {
		return new ClickHouseString<MakeColumnConfig<T, TTableName>>(
			table,
			this.config as ColumnBuilderRuntimeConfig<any, any>,
		);
	}
}

export class ClickHouseString<T extends ColumnBaseConfig<'string', 'String'>> extends ClickHouseColumn<T> {
	static override readonly [entityKind]: string = 'ClickHouseString';
}

export function string<TName extends string>(name?: TName): ClickHouseStringBuilder<{
	name: TName;
	dataType: 'string';
	columnType: 'String';
	data: string;
	driverParam: string;
	enumValues: undefined;
}> {
	return new ClickHouseStringBuilder((name ?? '') as TName, 'string', 'String');
}

export interface ClickHouseFixedStringConfig {
	length: number;
}

export class ClickHouseFixedStringBuilder<T extends ColumnBuilderBaseConfig<'string', 'FixedString'>>
	extends ClickHouseColumnBuilder<T, ClickHouseFixedStringConfig>
{
	static override readonly [entityKind]: string = 'ClickHouseFixedStringBuilder';

	constructor(name: T['name'], config: ClickHouseFixedStringConfig) {
		super(name, 'string', 'FixedString');
		this.config.length = config.length;
	}

	/** @internal */
	override build<TTableName extends string>(
		table: AnyClickHouseTable<{ name: TTableName }>,
	): ClickHouseFixedString<MakeColumnConfig<T, TTableName>> {
		return new ClickHouseFixedString<MakeColumnConfig<T, TTableName>>(
			table,
			this.config as ColumnBuilderRuntimeConfig<any, any>,
		);
	}
}

export class ClickHouseFixedString<T extends ColumnBaseConfig<'string', 'FixedString'>>
	extends ClickHouseColumn<T, ClickHouseFixedStringConfig>
{
	static override readonly [entityKind]: string = 'ClickHouseFixedString';

	override getSQLType(): string {
		return this.withNullability(`FixedString(${this.config.length})`);
	}
}

export function fixedString<TName extends string>(
	name: TName,
	config: ClickHouseFixedStringConfig,
): ClickHouseFixedStringBuilder<{
	name: TName;
	dataType: 'string';
	columnType: 'FixedString';
	data: string;
	driverParam: string;
	enumValues: undefined;
}>;
export function fixedString(config: ClickHouseFixedStringConfig): ClickHouseFixedStringBuilder<{
	name: '';
	dataType: 'string';
	columnType: 'FixedString';
	data: string;
	driverParam: string;
	enumValues: undefined;
}>;
export function fixedString(a: string | ClickHouseFixedStringConfig, b?: ClickHouseFixedStringConfig) {
	const name = typeof a === 'string' ? a : '';
	const config = typeof a === 'string' ? b! : a;
	return new ClickHouseFixedStringBuilder(name, config);
}
