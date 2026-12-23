import type { ColumnBuilderBaseConfig, ColumnBuilderRuntimeConfig, MakeColumnConfig } from '~/column-builder.ts';
import type { ColumnBaseConfig } from '~/column.ts';
import { entityKind } from '~/entity.ts';
import type { AnyClickHouseTable } from '~/clickhouse-core/table.ts';
import { ClickHouseColumn, ClickHouseColumnBuilder } from './common.ts';

export interface ClickHouseAggregateFunctionConfig<
	TInner extends ClickHouseColumnBuilder[] = ClickHouseColumnBuilder[],
> {
	functionName: string;
	inner: TInner;
}

export class ClickHouseAggregateFunctionBuilder<
	T extends ColumnBuilderBaseConfig<'custom', string>,
	TInner extends ClickHouseColumnBuilder[],
> extends ClickHouseColumnBuilder<T, ClickHouseAggregateFunctionConfig<TInner>> {
	static override readonly [entityKind]: string = 'ClickHouseAggregateFunctionBuilder';

	constructor(name: T['name'], columnType: T['columnType'], functionName: string, inner: TInner) {
		super(name, 'custom', columnType);
		this.config.functionName = functionName;
		this.config.inner = inner;
	}

	/** @internal */
	override build<TTableName extends string>(
		table: AnyClickHouseTable<{ name: TTableName }>,
	): ClickHouseAggregateFunction<MakeColumnConfig<T, TTableName>, TInner> {
		const innerColumns = this.config.inner.map((it) => it.build(table) as ClickHouseColumn);
		return new ClickHouseAggregateFunction<MakeColumnConfig<T, TTableName>, TInner>(table, {
			...this.config,
			innerColumns,
		} as ColumnBuilderRuntimeConfig<any, any>);
	}
}

export class ClickHouseAggregateFunction<
	T extends ColumnBaseConfig<'custom', string>,
	TInner extends ClickHouseColumnBuilder[],
> extends ClickHouseColumn<T, ClickHouseAggregateFunctionConfig<TInner> & { innerColumns: ClickHouseColumn[] }> {
	static override readonly [entityKind]: string = 'ClickHouseAggregateFunction';

	override getSQLType(): string {
		const inner = this.config.innerColumns.map((it) => `, ${it.getSQLType()}`).join('');
		return this.withNullability(`${this.columnType}(${this.config.functionName}${inner})`);
	}

	override mapFromDriverValue(value: unknown): unknown {
		return this.config.innerColumns[0]?.mapFromDriverValue(value) ?? value;
	}

	override mapToDriverValue(value: unknown): unknown {
		return this.config.innerColumns[0]?.mapToDriverValue(value) ?? value;
	}
}

export function simpleAggregateFunction<
	TName extends string,
	TInner extends ClickHouseColumnBuilder,
>(
	name: TName,
	functionName: string,
	inner: TInner,
): ClickHouseAggregateFunctionBuilder<{
	name: TName;
	dataType: 'custom';
	columnType: 'SimpleAggregateFunction';
	data: TInner['_']['data'];
	driverParam: unknown;
	enumValues: undefined;
}, [TInner]>;
export function simpleAggregateFunction<TInner extends ClickHouseColumnBuilder>(
	functionName: string,
	inner: TInner,
): ClickHouseAggregateFunctionBuilder<{
	name: '';
	dataType: 'custom';
	columnType: 'SimpleAggregateFunction';
	data: TInner['_']['data'];
	driverParam: unknown;
	enumValues: undefined;
}, [TInner]>;
export function simpleAggregateFunction(
	a: string,
	b: string | ClickHouseColumnBuilder,
	c?: ClickHouseColumnBuilder,
) {
	const name = typeof c === 'undefined' ? '' : a;
	const functionName = typeof c === 'undefined' ? a : b as string;
	const inner = typeof c === 'undefined' ? b as ClickHouseColumnBuilder : c;
	return new ClickHouseAggregateFunctionBuilder(name, 'SimpleAggregateFunction', functionName, [inner]);
}

export function aggregateFunction<
	TName extends string,
	TInner extends ClickHouseColumnBuilder[],
>(
	name: TName,
	functionName: string,
	...inner: TInner
): ClickHouseAggregateFunctionBuilder<{
	name: TName;
	dataType: 'custom';
	columnType: 'AggregateFunction';
	data: TInner[number]['_']['data'];
	driverParam: unknown;
	enumValues: undefined;
}, TInner>;
export function aggregateFunction<TInner extends ClickHouseColumnBuilder[]>(
	functionName: string,
	...inner: TInner
): ClickHouseAggregateFunctionBuilder<{
	name: '';
	dataType: 'custom';
	columnType: 'AggregateFunction';
	data: TInner[number]['_']['data'];
	driverParam: unknown;
	enumValues: undefined;
}, TInner>;
export function aggregateFunction(
	a: string,
	...rest: (string | ClickHouseColumnBuilder)[]
) {
	const isNamed = typeof rest[0] === 'string';
	const name = isNamed ? a : '';
	const functionName = (isNamed ? rest[0] : a) as string;
	const inner = (isNamed ? rest.slice(1) : rest) as ClickHouseColumnBuilder[];
	return new ClickHouseAggregateFunctionBuilder(name, 'AggregateFunction', functionName, inner);
}
