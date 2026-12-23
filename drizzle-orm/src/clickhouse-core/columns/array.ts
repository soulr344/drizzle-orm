import type { ColumnBuilderBaseConfig } from '~/column-builder.ts';
import type { ColumnBaseConfig } from '~/column.ts';
import { entityKind } from '~/entity.ts';
import type { ClickHouseTable } from '~/clickhouse-core/table.ts';
import { ClickHouseColumn, ClickHouseColumnBuilder } from './common.ts';
import type { ClickHouseColumnBuilder as ClickHouseColumnBuilderBase } from './common.ts';

export interface ClickHouseArrayConfig<TInner extends ClickHouseColumnBuilderBase = ClickHouseColumnBuilderBase> {
	inner: TInner;
}

export class ClickHouseArrayBuilder<
	T extends ColumnBuilderBaseConfig<'array'> = ColumnBuilderBaseConfig<'array'> & { data: any },
	TInner extends ClickHouseColumnBuilderBase = ClickHouseColumnBuilderBase,
> extends ClickHouseColumnBuilder<T, ClickHouseArrayConfig<TInner>> {
	static override readonly [entityKind]: string = 'ClickHouseArrayBuilder';

	constructor(name: string, inner: TInner) {
		super(name, 'array', 'Array');
		this.config.inner = inner;
	}

	/** @internal */
	override build(table: ClickHouseTable) {
		const innerColumn = this.config.inner.build(table) as ClickHouseColumn;
		return new ClickHouseArray(table, {
			...this.config,
			innerColumn,
		} as any);
	}
}

export class ClickHouseArray<
	T extends ColumnBaseConfig<'array'>,
	TInner extends ClickHouseColumnBuilderBase = ClickHouseColumnBuilderBase,
> extends ClickHouseColumn<T, ClickHouseArrayConfig<TInner> & { innerColumn: ClickHouseColumn }> {
	static override readonly [entityKind]: string = 'ClickHouseArray';

	override getSQLType(): string {
		return `Array(${this.config.innerColumn.getSQLType()})`;
	}

	override mapFromDriverValue = (value: unknown[]): unknown[] => {
		return value.map((item) => this.config.innerColumn.mapFromDriverValue(item));
	};

	override mapToDriverValue = (value: unknown[]): unknown[] => {
		return value.map((item) => this.config.innerColumn.mapToDriverValue(item));
	};
}

export function array<TName extends string, TInner extends ClickHouseColumnBuilderBase>(
	name: TName,
	inner: TInner,
): ClickHouseArrayBuilder<{
	name: TName;
	dataType: 'array';
	data: TInner['_']['data'][];
	driverParam: unknown;
}, TInner>;
export function array<TInner extends ClickHouseColumnBuilderBase>(
	inner: TInner,
): ClickHouseArrayBuilder<{
	name: '';
	dataType: 'array';
	data: TInner['_']['data'][];
	driverParam: unknown;
}, TInner>;
export function array(
	a: string | ClickHouseColumnBuilderBase,
	b?: ClickHouseColumnBuilderBase,
) {
	const name = typeof a === 'string' ? a : '';
	const inner = typeof a === 'string' ? b! : a;
	return new ClickHouseArrayBuilder(name, inner);
}
