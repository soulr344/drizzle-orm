import type { ColumnBuilderBaseConfig, ColumnBuilderRuntimeConfig, MakeColumnConfig } from '~/column-builder.ts';
import type { ColumnBaseConfig } from '~/column.ts';
import { entityKind } from '~/entity.ts';
import type { AnyClickHouseTable } from '~/clickhouse-core/table.ts';
import { ClickHouseColumn, ClickHouseColumnBuilder } from './common.ts';
import type { ClickHouseColumnBuilder as ClickHouseColumnBuilderBase } from './common.ts';

export interface ClickHouseArrayConfig<TInner extends ClickHouseColumnBuilderBase = ClickHouseColumnBuilderBase> {
	inner: TInner;
}

export class ClickHouseArrayBuilder<
	T extends ColumnBuilderBaseConfig<'array', 'Array'> = ColumnBuilderBaseConfig<'array', 'Array'> & { data: any },
	TInner extends ClickHouseColumnBuilderBase = ClickHouseColumnBuilderBase,
> extends ClickHouseColumnBuilder<T, ClickHouseArrayConfig<TInner>> {
	static override readonly [entityKind]: string = 'ClickHouseArrayBuilder';

	constructor(name: T['name'], inner: TInner) {
		super(name, 'array', 'Array');
		this.config.inner = inner;
	}

	/** @internal */
	override build<TTableName extends string>(
		table: AnyClickHouseTable<{ name: TTableName }>,
	): ClickHouseArray<MakeColumnConfig<T, TTableName>, TInner> {
		const innerColumn = this.config.inner.build(table) as ClickHouseColumn;
		return new ClickHouseArray<MakeColumnConfig<T, TTableName>, TInner>(table, {
			...this.config,
			innerColumn,
		} as ColumnBuilderRuntimeConfig<any, any>);
	}
}

export class ClickHouseArray<
	T extends ColumnBaseConfig<'array', 'Array'>,
	TInner extends ClickHouseColumnBuilderBase = ClickHouseColumnBuilderBase,
> extends ClickHouseColumn<T, ClickHouseArrayConfig<TInner> & { innerColumn: ClickHouseColumn }> {
	static override readonly [entityKind]: string = 'ClickHouseArray';

	override getSQLType(): string {
		return `Array(${this.config.innerColumn.getSQLType()})`;
	}

	override mapFromDriverValue(value: unknown[]): unknown[] {
		return value.map((item) => this.config.innerColumn.mapFromDriverValue(item));
	}

	override mapToDriverValue(value: unknown[]): unknown[] {
		return value.map((item) => this.config.innerColumn.mapToDriverValue(item));
	}
}

export function array<TName extends string, TInner extends ClickHouseColumnBuilderBase>(
	name: TName,
	inner: TInner,
): ClickHouseArrayBuilder<{
	name: TName;
	dataType: 'array';
	columnType: 'Array';
	data: TInner['_']['data'][];
	driverParam: unknown;
	enumValues: undefined;
}, TInner>;
export function array<TInner extends ClickHouseColumnBuilderBase>(
	inner: TInner,
): ClickHouseArrayBuilder<{
	name: '';
	dataType: 'array';
	columnType: 'Array';
	data: TInner['_']['data'][];
	driverParam: unknown;
	enumValues: undefined;
}, TInner>;
export function array(
	a: string | ClickHouseColumnBuilderBase,
	b?: ClickHouseColumnBuilderBase,
) {
	const name = typeof a === 'string' ? a : '';
	const inner = typeof a === 'string' ? b! : a;
	return new ClickHouseArrayBuilder(name, inner);
}
