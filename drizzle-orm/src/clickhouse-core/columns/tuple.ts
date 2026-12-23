import type { ColumnBuilderBaseConfig, ColumnBuilderRuntimeConfig, MakeColumnConfig } from '~/column-builder.ts';
import type { ColumnBaseConfig } from '~/column.ts';
import { entityKind } from '~/entity.ts';
import type { AnyClickHouseTable } from '~/clickhouse-core/table.ts';
import { ClickHouseColumn, ClickHouseColumnBuilder } from './common.ts';

export interface ClickHouseTupleConfig<TItems extends ClickHouseColumnBuilder[] = ClickHouseColumnBuilder[]> {
	items: TItems;
}

export class ClickHouseTupleBuilder<T extends ColumnBuilderBaseConfig<'array', 'Tuple'>, TItems extends ClickHouseColumnBuilder[]>
	extends ClickHouseColumnBuilder<T, ClickHouseTupleConfig<TItems>>
{
	static override readonly [entityKind]: string = 'ClickHouseTupleBuilder';

	constructor(name: T['name'], items: TItems) {
		super(name, 'array', 'Tuple');
		this.config.items = items;
	}

	/** @internal */
	override build<TTableName extends string>(
		table: AnyClickHouseTable<{ name: TTableName }>,
	): ClickHouseTuple<MakeColumnConfig<T, TTableName>, TItems> {
		const itemColumns = this.config.items.map((item) => item.build(table) as ClickHouseColumn);
		return new ClickHouseTuple<MakeColumnConfig<T, TTableName>, TItems>(table, {
			...this.config,
			itemColumns,
		} as ColumnBuilderRuntimeConfig<any, any>);
	}
}

export class ClickHouseTuple<
	T extends ColumnBaseConfig<'array', 'Tuple'>,
	TItems extends ClickHouseColumnBuilder[],
> extends ClickHouseColumn<T, ClickHouseTupleConfig<TItems> & { itemColumns: ClickHouseColumn[] }> {
	static override readonly [entityKind]: string = 'ClickHouseTuple';

	override getSQLType(): string {
		return `Tuple(${this.config.itemColumns.map((item) => item.getSQLType()).join(', ')})`;
	}

	override mapFromDriverValue(value: unknown[]): unknown[] {
		return value.map((item, index) => this.config.itemColumns[index]?.mapFromDriverValue(item) ?? item);
	}

	override mapToDriverValue(value: unknown[]): unknown[] {
		return value.map((item, index) => this.config.itemColumns[index]?.mapToDriverValue(item) ?? item);
	}
}

export function tuple<TName extends string, TItems extends ClickHouseColumnBuilder[]>(
	name: TName,
	...items: TItems
): ClickHouseTupleBuilder<{
	name: TName;
	dataType: 'array';
	columnType: 'Tuple';
	data: TItems[number]['_']['data'][];
	driverParam: unknown[];
	enumValues: undefined;
}, TItems>;
export function tuple<TItems extends ClickHouseColumnBuilder[]>(...items: TItems): ClickHouseTupleBuilder<{
	name: '';
	dataType: 'array';
	columnType: 'Tuple';
	data: TItems[number]['_']['data'][];
	driverParam: unknown[];
	enumValues: undefined;
}, TItems>;
export function tuple(a: string | ClickHouseColumnBuilder, ...rest: ClickHouseColumnBuilder[]) {
	const name = typeof a === 'string' ? a : '';
	const items = typeof a === 'string' ? rest : [a, ...rest];
	return new ClickHouseTupleBuilder(name, items);
}
