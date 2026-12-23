import type { ColumnBuilderBaseConfig, ColumnBuilderRuntimeConfig, MakeColumnConfig } from '~/column-builder.ts';
import type { ColumnBaseConfig } from '~/column.ts';
import { entityKind } from '~/entity.ts';
import type { AnyClickHouseTable } from '~/clickhouse-core/table.ts';
import { ClickHouseColumn, ClickHouseColumnBuilder } from './common.ts';

export interface ClickHouseLowCardinalityConfig<TInner extends ClickHouseColumnBuilder = ClickHouseColumnBuilder> {
	inner: TInner;
}

export class ClickHouseLowCardinalityBuilder<
	T extends ColumnBuilderBaseConfig<'string', 'LowCardinality'> = ColumnBuilderBaseConfig<'string', 'LowCardinality'>,
	TInner extends ClickHouseColumnBuilder = ClickHouseColumnBuilder,
> extends ClickHouseColumnBuilder<T, ClickHouseLowCardinalityConfig<TInner>> {
	static override readonly [entityKind]: string = 'ClickHouseLowCardinalityBuilder';

	constructor(name: T['name'], inner: TInner) {
		super(name, 'string', 'LowCardinality');
		this.config.inner = inner;
	}

	/** @internal */
	override build<TTableName extends string>(
		table: AnyClickHouseTable<{ name: TTableName }>,
	): ClickHouseLowCardinality<MakeColumnConfig<T, TTableName>, TInner> {
		const innerColumn = this.config.inner.build(table) as ClickHouseColumn;
		return new ClickHouseLowCardinality<MakeColumnConfig<T, TTableName>, TInner>(table, {
			...this.config,
			innerColumn,
		} as ColumnBuilderRuntimeConfig<any, any>);
	}
}

export class ClickHouseLowCardinality<
	T extends ColumnBaseConfig<'string', 'LowCardinality'>,
	TInner extends ClickHouseColumnBuilder = ClickHouseColumnBuilder,
> extends ClickHouseColumn<T, ClickHouseLowCardinalityConfig<TInner> & { innerColumn: ClickHouseColumn }> {
	static override readonly [entityKind]: string = 'ClickHouseLowCardinality';

	override getSQLType(): string {
		return `LowCardinality(${this.config.innerColumn.getSQLType()})`;
	}

	override mapFromDriverValue(value: unknown): unknown {
		return this.config.innerColumn.mapFromDriverValue(value);
	}

	override mapToDriverValue(value: unknown): unknown {
		return this.config.innerColumn.mapToDriverValue(value);
	}
}

export function lowCardinality<TName extends string, TInner extends ClickHouseColumnBuilder>(
	name: TName,
	inner: TInner,
): ClickHouseLowCardinalityBuilder<{
	name: TName;
	dataType: 'string';
	columnType: 'LowCardinality';
	data: TInner['_']['data'];
	driverParam: unknown;
	enumValues: undefined;
}, TInner>;
export function lowCardinality<TInner extends ClickHouseColumnBuilder>(
	inner: TInner,
): ClickHouseLowCardinalityBuilder<{
	name: '';
	dataType: 'string';
	columnType: 'LowCardinality';
	data: TInner['_']['data'];
	driverParam: unknown;
	enumValues: undefined;
}, TInner>;
export function lowCardinality(a: string | ClickHouseColumnBuilder, b?: ClickHouseColumnBuilder) {
	const name = typeof a === 'string' ? a : '';
	const inner = typeof a === 'string' ? b! : a;
	return new ClickHouseLowCardinalityBuilder(name, inner);
}
