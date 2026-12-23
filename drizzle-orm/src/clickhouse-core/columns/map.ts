import type { ColumnBuilderBaseConfig } from '~/column-builder.ts';
import type { ColumnBaseConfig } from '~/column.ts';
import { entityKind } from '~/entity.ts';
import type { ClickHouseTable } from '~/clickhouse-core/table.ts';
import { ClickHouseColumn, ClickHouseColumnBuilder } from './common.ts';

export interface ClickHouseMapConfig<
	TKey extends ClickHouseColumnBuilder = ClickHouseColumnBuilder,
	TValue extends ClickHouseColumnBuilder = ClickHouseColumnBuilder,
> {
	key: TKey;
	value: TValue;
}

export class ClickHouseMapBuilder<
	T extends ColumnBuilderBaseConfig<'object json'>,
	TKey extends ClickHouseColumnBuilder,
	TValue extends ClickHouseColumnBuilder,
> extends ClickHouseColumnBuilder<T, ClickHouseMapConfig<TKey, TValue>> {
	static override readonly [entityKind]: string = 'ClickHouseMapBuilder';

	constructor(name: string, key: TKey, value: TValue) {
		super(name, 'object json', 'Map');
		this.config.key = key;
		this.config.value = value;
	}

	/** @internal */
	override build(table: ClickHouseTable) {
		const keyColumn = this.config.key.build(table) as ClickHouseColumn;
		const valueColumn = this.config.value.build(table) as ClickHouseColumn;
		return new ClickHouseMap(table, {
			...this.config,
			keyColumn,
			valueColumn,
		} as any);
	}
}

export class ClickHouseMap<
	T extends ColumnBaseConfig<'object json'>,
	TKey extends ClickHouseColumnBuilder,
	TValue extends ClickHouseColumnBuilder,
> extends ClickHouseColumn<
	T,
	ClickHouseMapConfig<TKey, TValue> & { keyColumn: ClickHouseColumn; valueColumn: ClickHouseColumn }
> {
	static override readonly [entityKind]: string = 'ClickHouseMap';

	override getSQLType(): string {
		return `Map(${this.config.keyColumn.getSQLType()}, ${this.config.valueColumn.getSQLType()})`;
	}

	override mapFromDriverValue = (value: Record<string, unknown>): Record<string, unknown> => {
		return Object.fromEntries(
			Object.entries(value).map(([key, val]) => [
				this.config.keyColumn.mapFromDriverValue(key),
				this.config.valueColumn.mapFromDriverValue(val),
			]),
		);
	};

	override mapToDriverValue = (value: Record<string, unknown>): Record<string, unknown> => {
		return Object.fromEntries(
			Object.entries(value).map(([key, val]) => [
				this.config.keyColumn.mapToDriverValue(key),
				this.config.valueColumn.mapToDriverValue(val),
			]),
		);
	};
}

export function map<
	TName extends string,
	TKey extends ClickHouseColumnBuilder,
	TValue extends ClickHouseColumnBuilder,
>(name: TName, key: TKey, value: TValue): ClickHouseMapBuilder<{
	name: TName;
	dataType: 'object json';
	data: Record<string, TValue['_']['data']>;
	driverParam: Record<string, unknown>;
}, TKey, TValue>;
export function map<TKey extends ClickHouseColumnBuilder, TValue extends ClickHouseColumnBuilder>(
	key: TKey,
	value: TValue,
): ClickHouseMapBuilder<{
	name: '';
	dataType: 'object json';
	data: Record<string, TValue['_']['data']>;
	driverParam: Record<string, unknown>;
}, TKey, TValue>;
export function map(
	a: string | ClickHouseColumnBuilder,
	b: ClickHouseColumnBuilder,
	c?: ClickHouseColumnBuilder,
) {
	const name = typeof a === 'string' ? a : '';
	const key = typeof a === 'string' ? b : a;
	const value = typeof a === 'string' ? c! : b;
	return new ClickHouseMapBuilder(name, key, value);
}
