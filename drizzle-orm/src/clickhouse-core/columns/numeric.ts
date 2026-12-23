import type { ColumnBuilderBaseConfig, ColumnBuilderRuntimeConfig, MakeColumnConfig } from '~/column-builder.ts';
import type { ColumnBaseConfig } from '~/column.ts';
import { entityKind } from '~/entity.ts';
import type { AnyClickHouseTable } from '~/clickhouse-core/table.ts';
import { ClickHouseColumn, ClickHouseColumnBuilder } from './common.ts';

export class ClickHouseNumberBuilder<T extends ColumnBuilderBaseConfig<'number', string>>
	extends ClickHouseColumnBuilder<T>
{
	static override readonly [entityKind]: string = 'ClickHouseNumberBuilder';

	/** @internal */
	override build<TTableName extends string>(
		table: AnyClickHouseTable<{ name: TTableName }>,
	): ClickHouseNumber<MakeColumnConfig<T, TTableName>> {
		return new ClickHouseNumber<MakeColumnConfig<T, TTableName>>(
			table,
			this.config as ColumnBuilderRuntimeConfig<any, any>,
		);
	}
}

export class ClickHouseNumber<T extends ColumnBaseConfig<'number', string>> extends ClickHouseColumn<T> {
	static override readonly [entityKind]: string = 'ClickHouseNumber';

	override mapFromDriverValue(value: number | string): number {
		return typeof value === 'string' ? Number(value) : value;
	}
}

function numberType<TName extends string, TColumnType extends string>(
	name: TName,
	columnType: TColumnType,
): ClickHouseNumberBuilder<{
	name: TName;
	dataType: 'number';
	columnType: TColumnType;
	data: number;
	driverParam: number | string;
	enumValues: undefined;
}> {
	return new ClickHouseNumberBuilder(name, 'number', columnType);
}

export function uint8<TName extends string>(name?: TName) {
	return numberType(name ?? '', 'UInt8');
}

export function uint16<TName extends string>(name?: TName) {
	return numberType(name ?? '', 'UInt16');
}

export function uint32<TName extends string>(name?: TName) {
	return numberType(name ?? '', 'UInt32');
}

export function uint64<TName extends string>(name?: TName) {
	return numberType(name ?? '', 'UInt64');
}

export function int8<TName extends string>(name?: TName) {
	return numberType(name ?? '', 'Int8');
}

export function int16<TName extends string>(name?: TName) {
	return numberType(name ?? '', 'Int16');
}

export function int32<TName extends string>(name?: TName) {
	return numberType(name ?? '', 'Int32');
}

export function int64<TName extends string>(name?: TName) {
	return numberType(name ?? '', 'Int64');
}

export function uint128<TName extends string>(name?: TName) {
	return numberType(name ?? '', 'UInt128');
}

export function uint256<TName extends string>(name?: TName) {
	return numberType(name ?? '', 'UInt256');
}

export function int128<TName extends string>(name?: TName) {
	return numberType(name ?? '', 'Int128');
}

export function int256<TName extends string>(name?: TName) {
	return numberType(name ?? '', 'Int256');
}

export function float32<TName extends string>(name?: TName) {
	return numberType(name ?? '', 'Float32');
}

export function float64<TName extends string>(name?: TName) {
	return numberType(name ?? '', 'Float64');
}

export function bFloat16<TName extends string>(name?: TName) {
	return numberType(name ?? '', 'BFloat16');
}

export interface ClickHouseDecimalConfig {
	precision: number;
	scale?: number;
}

export class ClickHouseDecimalBuilder<T extends ColumnBuilderBaseConfig<'number', 'Decimal'>>
	extends ClickHouseColumnBuilder<T, ClickHouseDecimalConfig>
{
	static override readonly [entityKind]: string = 'ClickHouseDecimalBuilder';

	constructor(name: T['name'], config: ClickHouseDecimalConfig) {
		super(name, 'number', 'Decimal');
		this.config.precision = config.precision;
		this.config.scale = config.scale;
	}

	/** @internal */
	override build<TTableName extends string>(
		table: AnyClickHouseTable<{ name: TTableName }>,
	): ClickHouseDecimal<MakeColumnConfig<T, TTableName>> {
		return new ClickHouseDecimal<MakeColumnConfig<T, TTableName>>(
			table,
			this.config as ColumnBuilderRuntimeConfig<any, any>,
		);
	}
}

export class ClickHouseDecimal<T extends ColumnBaseConfig<'number', 'Decimal'>>
	extends ClickHouseColumn<T, ClickHouseDecimalConfig>
{
	static override readonly [entityKind]: string = 'ClickHouseDecimal';

	override getSQLType(): string {
		return this.withNullability(`Decimal(${this.config.precision}, ${this.config.scale ?? 0})`);
	}

	override mapFromDriverValue(value: number | string): number {
		return typeof value === 'string' ? Number(value) : value;
	}
}

export function decimal<TName extends string>(name: TName, config: ClickHouseDecimalConfig): ClickHouseDecimalBuilder<{
	name: TName;
	dataType: 'number';
	columnType: 'Decimal';
	data: number;
	driverParam: number | string;
	enumValues: undefined;
}>;
export function decimal(config: ClickHouseDecimalConfig): ClickHouseDecimalBuilder<{
	name: '';
	dataType: 'number';
	columnType: 'Decimal';
	data: number;
	driverParam: number | string;
	enumValues: undefined;
}>;
export function decimal(a: string | ClickHouseDecimalConfig, b?: ClickHouseDecimalConfig) {
	const name = typeof a === 'string' ? a : '';
	const config = typeof a === 'string' ? b! : a;
	return new ClickHouseDecimalBuilder(name, config);
}
