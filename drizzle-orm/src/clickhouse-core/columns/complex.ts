import type { ColumnBuilderBaseConfig, ColumnBuilderRuntimeConfig, MakeColumnConfig } from '~/column-builder.ts';
import type { ColumnBaseConfig } from '~/column.ts';
import { entityKind } from '~/entity.ts';
import type { AnyClickHouseTable } from '~/clickhouse-core/table.ts';
import { ClickHouseColumn, ClickHouseColumnBuilder } from './common.ts';

/* ---------------------------------------------------------------------------
 * Variant
 * ------------------------------------------------------------------------- */

export interface ClickHouseVariantConfig<TItems extends ClickHouseColumnBuilder[] = ClickHouseColumnBuilder[]> {
	items: TItems;
}

export class ClickHouseVariantBuilder<
	T extends ColumnBuilderBaseConfig<'custom', 'Variant'>,
	TItems extends ClickHouseColumnBuilder[],
> extends ClickHouseColumnBuilder<T, ClickHouseVariantConfig<TItems>> {
	static override readonly [entityKind]: string = 'ClickHouseVariantBuilder';

	constructor(name: T['name'], items: TItems) {
		super(name, 'custom', 'Variant');
		this.config.items = items;
	}

	/** @internal */
	override build<TTableName extends string>(
		table: AnyClickHouseTable<{ name: TTableName }>,
	): ClickHouseVariant<MakeColumnConfig<T, TTableName>, TItems> {
		const itemColumns = this.config.items.map((item) => item.build(table) as ClickHouseColumn);
		return new ClickHouseVariant<MakeColumnConfig<T, TTableName>, TItems>(table, {
			...this.config,
			itemColumns,
		} as ColumnBuilderRuntimeConfig<any, any>);
	}
}

export class ClickHouseVariant<
	T extends ColumnBaseConfig<'custom', 'Variant'>,
	TItems extends ClickHouseColumnBuilder[],
> extends ClickHouseColumn<T, ClickHouseVariantConfig<TItems> & { itemColumns: ClickHouseColumn[] }> {
	static override readonly [entityKind]: string = 'ClickHouseVariant';

	override getSQLType(): string {
		return `Variant(${this.config.itemColumns.map((item) => item.getSQLType()).join(', ')})`;
	}

	override mapFromDriverValue(value: unknown): unknown {
		for (const column of this.config.itemColumns) {
			try {
				return column.mapFromDriverValue(value);
			} catch {
				// try the next variant member
			}
		}
		return value;
	}
}

export function variant<TName extends string, TItems extends ClickHouseColumnBuilder[]>(
	name: TName,
	...items: TItems
): ClickHouseVariantBuilder<{
	name: TName;
	dataType: 'custom';
	columnType: 'Variant';
	data: TItems[number]['_']['data'];
	driverParam: unknown;
	enumValues: undefined;
}, TItems>;
export function variant<TItems extends ClickHouseColumnBuilder[]>(...items: TItems): ClickHouseVariantBuilder<{
	name: '';
	dataType: 'custom';
	columnType: 'Variant';
	data: TItems[number]['_']['data'];
	driverParam: unknown;
	enumValues: undefined;
}, TItems>;
export function variant(a: string | ClickHouseColumnBuilder, ...rest: ClickHouseColumnBuilder[]) {
	const name = typeof a === 'string' ? a : '';
	const items = typeof a === 'string' ? rest : [a, ...rest];
	return new ClickHouseVariantBuilder(name, items);
}

/* ---------------------------------------------------------------------------
 * Dynamic / Nothing
 * ------------------------------------------------------------------------- */

export class ClickHouseDynamicBuilder<T extends ColumnBuilderBaseConfig<'custom', 'Dynamic'>>
	extends ClickHouseColumnBuilder<T>
{
	static override readonly [entityKind]: string = 'ClickHouseDynamicBuilder';

	/** @internal */
	override build<TTableName extends string>(
		table: AnyClickHouseTable<{ name: TTableName }>,
	): ClickHouseDynamic<MakeColumnConfig<T, TTableName>> {
		return new ClickHouseDynamic<MakeColumnConfig<T, TTableName>>(
			table,
			this.config as ColumnBuilderRuntimeConfig<any, any>,
		);
	}
}

export class ClickHouseDynamic<T extends ColumnBaseConfig<'custom', 'Dynamic'>> extends ClickHouseColumn<T> {
	static override readonly [entityKind]: string = 'ClickHouseDynamic';

	override getSQLType(): string {
		return 'Dynamic';
	}
}

export function dynamic<TName extends string>(name?: TName): ClickHouseDynamicBuilder<{
	name: TName;
	dataType: 'custom';
	columnType: 'Dynamic';
	data: unknown;
	driverParam: unknown;
	enumValues: undefined;
}> {
	return new ClickHouseDynamicBuilder((name ?? '') as TName, 'custom', 'Dynamic');
}

export class ClickHouseNothingBuilder<T extends ColumnBuilderBaseConfig<'custom', 'Nothing'>>
	extends ClickHouseColumnBuilder<T>
{
	static override readonly [entityKind]: string = 'ClickHouseNothingBuilder';

	/** @internal */
	override build<TTableName extends string>(
		table: AnyClickHouseTable<{ name: TTableName }>,
	): ClickHouseNothing<MakeColumnConfig<T, TTableName>> {
		return new ClickHouseNothing<MakeColumnConfig<T, TTableName>>(
			table,
			this.config as ColumnBuilderRuntimeConfig<any, any>,
		);
	}
}

export class ClickHouseNothing<T extends ColumnBaseConfig<'custom', 'Nothing'>> extends ClickHouseColumn<T> {
	static override readonly [entityKind]: string = 'ClickHouseNothing';
}

export function nothing<TName extends string>(name?: TName): ClickHouseNothingBuilder<{
	name: TName;
	dataType: 'custom';
	columnType: 'Nothing';
	data: null;
	driverParam: unknown;
	enumValues: undefined;
}> {
	return new ClickHouseNothingBuilder((name ?? '') as TName, 'custom', 'Nothing');
}

/* ---------------------------------------------------------------------------
 * Nested
 * ------------------------------------------------------------------------- */

export interface ClickHouseNestedConfig<TShape extends Record<string, ClickHouseColumnBuilder> = Record<string, ClickHouseColumnBuilder>> {
	shape: TShape;
}

export class ClickHouseNestedBuilder<TShape extends Record<string, ClickHouseColumnBuilder>>
	extends ClickHouseColumnBuilder<
		{
			name: string;
			dataType: 'json';
			columnType: 'Nested';
			data: { [K in keyof TShape]: TShape[K]['_']['data'] };
			driverParam: unknown;
			enumValues: undefined;
		},
		ClickHouseNestedConfig<TShape>
	>
{
	static override readonly [entityKind]: string = 'ClickHouseNestedBuilder';

	constructor(name: string, shape: TShape) {
		super(name, 'json', 'Nested');
		this.config.shape = shape;
	}

	/** @internal */
	override build<TTableName extends string>(
		table: AnyClickHouseTable<{ name: TTableName }>,
	): ClickHouseNested<MakeColumnConfig<{
		name: string;
		dataType: 'json';
		columnType: 'Nested';
		data: { [K in keyof TShape]: TShape[K]['_']['data'] };
		driverParam: unknown;
		enumValues: undefined;
	}, TTableName>, TShape> {
		const columns = Object.fromEntries(
			Object.entries(this.config.shape).map(([key, builder]) => {
				builder.setName(key);
				return [key, builder.build(table) as ClickHouseColumn];
			}),
		);
		return new ClickHouseNested(table, { ...this.config, columns } as ColumnBuilderRuntimeConfig<any, any>);
	}
}

export class ClickHouseNested<
	T extends ColumnBaseConfig<'json', 'Nested'>,
	TShape extends Record<string, ClickHouseColumnBuilder>,
> extends ClickHouseColumn<T, ClickHouseNestedConfig<TShape> & { columns: Record<string, ClickHouseColumn> }> {
	static override readonly [entityKind]: string = 'ClickHouseNested';

	override getSQLType(): string {
		return `Nested(${
			Object.values(this.config.columns)
				.map((column) => `${column.name} ${column.getSQLType()}`)
				.join(', ')
		})`;
	}
}

export function nested<TName extends string, TShape extends Record<string, ClickHouseColumnBuilder>>(
	name: TName,
	shape: TShape,
): ClickHouseNestedBuilder<TShape>;
export function nested<TShape extends Record<string, ClickHouseColumnBuilder>>(
	shape: TShape,
): ClickHouseNestedBuilder<TShape>;
export function nested(a: string | Record<string, ClickHouseColumnBuilder>, b?: Record<string, ClickHouseColumnBuilder>) {
	const name = typeof a === 'string' ? a : '';
	const shape = typeof a === 'string' ? b! : a;
	return new ClickHouseNestedBuilder(name, shape);
}

/* ---------------------------------------------------------------------------
 * Geo types
 * ------------------------------------------------------------------------- */

export function point() {
	return new ClickHouseGeoBuilder('Point') as ClickHouseGeoBuilder<'Point'>;
}

export function ring() {
	return new ClickHouseGeoBuilder('Ring') as ClickHouseGeoBuilder<'Ring'>;
}

export function polygon() {
	return new ClickHouseGeoBuilder('Polygon') as ClickHouseGeoBuilder<'Polygon'>;
}

export function multiPolygon() {
	return new ClickHouseGeoBuilder('MultiPolygon') as ClickHouseGeoBuilder<'MultiPolygon'>;
}

export class ClickHouseGeoBuilder<TColumnType extends string>
	extends ClickHouseColumnBuilder<{
		name: '';
		dataType: 'custom';
		columnType: TColumnType;
		data: unknown;
		driverParam: unknown;
		enumValues: undefined;
	}>
{
	static override readonly [entityKind]: string = 'ClickHouseGeoBuilder';

	constructor(columnType: TColumnType) {
		super('', 'custom', columnType);
	}

	/** @internal */
	override build<TTableName extends string>(
		table: AnyClickHouseTable<{ name: TTableName }>,
	): ClickHouseGeo<
		MakeColumnConfig<{
			name: '';
			dataType: 'custom';
			columnType: TColumnType;
			data: unknown;
			driverParam: unknown;
			enumValues: undefined;
		}, TTableName>
	> {
		return new ClickHouseGeo(table, this.config as ColumnBuilderRuntimeConfig<any, any>);
	}
}

export class ClickHouseGeo<T extends ColumnBaseConfig<'custom', string>>
	extends ClickHouseColumn<T>
{
	static override readonly [entityKind]: string = 'ClickHouseGeo';

	override getSQLType(): string {
		return this.columnType;
	}
}
