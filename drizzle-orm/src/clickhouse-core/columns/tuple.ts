import type { ColumnBuilderBaseConfig } from '~/column-builder.ts';
import type { ColumnBaseConfig } from '~/column.ts';
import { entityKind } from '~/entity.ts';
import type { ClickHouseTable } from '~/clickhouse-core/table.ts';
import { ClickHouseColumn, ClickHouseColumnBuilder } from './common.ts';

export interface ClickHouseTupleConfig<TItems extends ClickHouseColumnBuilder[] = ClickHouseColumnBuilder[]> {
	items: TItems;
}

export class ClickHouseTupleBuilder<T extends ColumnBuilderBaseConfig<'array'>, TItems extends ClickHouseColumnBuilder[]>
	extends ClickHouseColumnBuilder<T, ClickHouseTupleConfig<TItems>>
{
	static override readonly [entityKind]: string = 'ClickHouseTupleBuilder';

	constructor(name: string, items: TItems) {
		super(name, 'array', 'Tuple');
		this.config.items = items;
	}

	/** @internal */
	override build(table: ClickHouseTable) {
		const itemColumns = this.config.items.map((item) => item.build(table) as ClickHouseColumn);
		return new ClickHouseTuple(table, {
			...this.config,
			itemColumns,
		} as any);
	}
}

export class ClickHouseTuple<
	T extends ColumnBaseConfig<'array'>,
	TItems extends ClickHouseColumnBuilder[],
> extends ClickHouseColumn<T, ClickHouseTupleConfig<TItems> & { itemColumns: ClickHouseColumn[] }> {
	static override readonly [entityKind]: string = 'ClickHouseTuple';

	override getSQLType(): string {
		return `Tuple(${this.config.itemColumns.map((item) => item.getSQLType()).join(', ')})`;
	}

	override mapFromDriverValue = (value: unknown[]): unknown[] => {
		return value.map((item, index) => this.config.itemColumns[index]?.mapFromDriverValue(item) ?? item);
	};

	override mapToDriverValue = (value: unknown[]): unknown[] => {
		return value.map((item, index) => this.config.itemColumns[index]?.mapToDriverValue(item) ?? item);
	};
}

export function tuple<TName extends string, TItems extends ClickHouseColumnBuilder[]>(
	name: TName,
	...items: TItems
): ClickHouseTupleBuilder<{
	name: TName;
	dataType: 'array';
	data: TItems[number]['_']['data'][];
	driverParam: unknown[];
}, TItems>;
export function tuple<TItems extends ClickHouseColumnBuilder[]>(...items: TItems): ClickHouseTupleBuilder<{
	name: '';
	dataType: 'array';
	data: TItems[number]['_']['data'][];
	driverParam: unknown[];
}, TItems>;
export function tuple(a: string | ClickHouseColumnBuilder, ...rest: ClickHouseColumnBuilder[]) {
	const name = typeof a === 'string' ? a : '';
	const items = typeof a === 'string' ? rest : [a, ...rest];
	return new ClickHouseTupleBuilder(name, items);
}
