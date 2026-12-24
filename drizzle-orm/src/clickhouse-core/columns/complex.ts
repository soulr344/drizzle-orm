import type { ColumnBuilderBaseConfig } from '~/column-builder.ts';
import type { ColumnBaseConfig } from '~/column.ts';
import { entityKind } from '~/entity.ts';
import type { ClickHouseTable } from '~/clickhouse-core/table.ts';
import { ClickHouseColumn, ClickHouseColumnBuilder } from './common.ts';

/* ---------------------------------------------------------------------------
 * Variant
 * ------------------------------------------------------------------------- */

export interface ClickHouseVariantConfig<TItems extends ClickHouseColumnBuilder[] = ClickHouseColumnBuilder[]> {
	items: TItems;
}

export class ClickHouseVariantBuilder<
	T extends ColumnBuilderBaseConfig<'custom'>,
	TItems extends ClickHouseColumnBuilder[],
> extends ClickHouseColumnBuilder<T, ClickHouseVariantConfig<TItems>> {
	static override readonly [entityKind]: string = 'ClickHouseVariantBuilder';

	constructor(name: string, items: TItems) {
		super(name, 'custom', 'Variant');
		this.config.items = items;
	}

	/** @internal */
	override build(table: ClickHouseTable) {
		const itemColumns = this.config.items.map((item) => item.build(table) as ClickHouseColumn);
		return new ClickHouseVariant(table, {
			...this.config,
			itemColumns,
		} as any);
	}
}

export class ClickHouseVariant<
	T extends ColumnBaseConfig<'custom'>,
	TItems extends ClickHouseColumnBuilder[],
> extends ClickHouseColumn<T, ClickHouseVariantConfig<TItems> & { itemColumns: ClickHouseColumn[] }> {
	static override readonly [entityKind]: string = 'ClickHouseVariant';

	override getSQLType(): string {
		return `Variant(${this.config.itemColumns.map((item) => item.getSQLType()).join(', ')})`;
	}

	override mapFromDriverValue = (value: unknown): unknown => {
		for (const column of this.config.itemColumns) {
			try {
				return column.mapFromDriverValue(value);
			} catch {
				// try the next variant member
			}
		}
		return value;
	};
}

export function variant<TName extends string, TItems extends ClickHouseColumnBuilder[]>(
	name: TName,
	...items: TItems
): ClickHouseVariantBuilder<{
	name: TName;
	dataType: 'custom';
	data: TItems[number]['_']['data'];
	driverParam: unknown;
}, TItems>;
export function variant<TItems extends ClickHouseColumnBuilder[]>(...items: TItems): ClickHouseVariantBuilder<{
	name: '';
	dataType: 'custom';
	data: TItems[number]['_']['data'];
	driverParam: unknown;
}, TItems>;
export function variant(a: string | ClickHouseColumnBuilder, ...rest: ClickHouseColumnBuilder[]) {
	const name = typeof a === 'string' ? a : '';
	const items = typeof a === 'string' ? rest : [a, ...rest];
	return new ClickHouseVariantBuilder(name, items);
}

/* ---------------------------------------------------------------------------
 * Dynamic / Nothing
 * ------------------------------------------------------------------------- */

export class ClickHouseDynamicBuilder<T extends ColumnBuilderBaseConfig<'custom'>>
	extends ClickHouseColumnBuilder<T>
{
	static override readonly [entityKind]: string = 'ClickHouseDynamicBuilder';

	/** @internal */
	override build(table: ClickHouseTable) {
		return new ClickHouseDynamic(table, this.config as any);
	}
}

export class ClickHouseDynamic<T extends ColumnBaseConfig<'custom'>> extends ClickHouseColumn<T> {
	static override readonly [entityKind]: string = 'ClickHouseDynamic';

	override getSQLType(): string {
		return 'Dynamic';
	}
}

export function dynamic<TName extends string>(name?: TName): ClickHouseDynamicBuilder<{
	name: TName;
	dataType: 'custom';
	data: unknown;
	driverParam: unknown;
}> {
	return new ClickHouseDynamicBuilder((name ?? '') as TName, 'custom', 'Dynamic');
}

export class ClickHouseNothingBuilder<T extends ColumnBuilderBaseConfig<'custom'>>
	extends ClickHouseColumnBuilder<T>
{
	static override readonly [entityKind]: string = 'ClickHouseNothingBuilder';

	/** @internal */
	override build(table: ClickHouseTable) {
		return new ClickHouseNothing(table, this.config as any);
	}
}

export class ClickHouseNothing<T extends ColumnBaseConfig<'custom'>> extends ClickHouseColumn<T> {
	static override readonly [entityKind]: string = 'ClickHouseNothing';
}

export function nothing<TName extends string>(name?: TName): ClickHouseNothingBuilder<{
	name: TName;
	dataType: 'custom';
	data: null;
	driverParam: unknown;
}> {
	return new ClickHouseNothingBuilder((name ?? '') as TName, 'custom', 'Nothing');
}

/* ---------------------------------------------------------------------------
 * Nested
 * ------------------------------------------------------------------------- */

export type ClickHouseNestedRow<TShape extends Record<string, ClickHouseColumnBuilder>> = {
	[K in keyof TShape]: TShape[K]['_']['data'];
};

export interface ClickHouseNestedConfig<TShape extends Record<string, ClickHouseColumnBuilder> = Record<string, ClickHouseColumnBuilder>> {
	shape: TShape;
}

export class ClickHouseNestedBuilder<TShape extends Record<string, ClickHouseColumnBuilder>>
	extends ClickHouseColumnBuilder<
		{
			dataType: 'array';
			data: ClickHouseNestedRow<TShape>[];
			driverParam: unknown;
		},
		ClickHouseNestedConfig<TShape>
	>
{
	static override readonly [entityKind]: string = 'ClickHouseNestedBuilder';

	constructor(name: string, shape: TShape) {
		super(name, 'array', 'Nested');
		this.config.shape = shape;
	}

	/** @internal */
	override build(table: ClickHouseTable) {
		const columns = Object.fromEntries(
			Object.entries(this.config.shape).map(([key, builder]) => {
				builder.setName(key, (n) => n);
				return [key, builder.build(table) as ClickHouseColumn];
			}),
		);
		return new ClickHouseNested(table, { ...this.config, columns } as any);
	}
}

export class ClickHouseNested<
	T extends ColumnBaseConfig<'array'>,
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

	/** Subcolumns in ClickHouse storage, e.g. `n.a Array(UInt32)`, `n.b Array(String)` */
	get subColumns(): { key: string; column: ClickHouseColumn; name: string }[] {
		return Object.entries(this.config.columns).map(([key, column]) => ({
			key,
			column,
			name: `${this.name}.${column.name}`,
		}));
	}

	/** Maps an array of ClickHouse `Nested` objects to the ORM array-of-objects value */
	override mapFromDriverValue = (value: unknown): unknown => {
		if (value === null || value === undefined) return value;
		if (!Array.isArray(value)) return value;

		const subColumns = this.subColumns;
		return value.map((row) => {
			if (Array.isArray(row)) {
				return Object.fromEntries(
					subColumns.map(({ key, column }, index) => [key, column.mapFromDriverValue(row[index])]),
				);
			}
			if (row !== null && typeof row === 'object') {
				return Object.fromEntries(
					subColumns.map(({ key, column }) => [key, column.mapFromDriverValue((row as Record<string, unknown>)[key])]),
				);
			}
			return row;
		});
	};

	override mapToDriverValue = (value: unknown): unknown => {
		if (value === null || value === undefined) return value;
		if (!Array.isArray(value)) return value;

		const subColumns = this.subColumns;
		return value.map((row) => {
			if (Array.isArray(row)) {
				return subColumns.map(({ column }, index) => column.mapToDriverValue(row[index]));
			}
			if (row !== null && typeof row === 'object') {
				return Object.fromEntries(
					subColumns.map(({ key, column }) => [key, column.mapToDriverValue((row as Record<string, unknown>)[key])]),
				);
			}
			return row;
		});
	};

	/**
	 * Flattens an ORM `Nested` value (an array of row objects) into ClickHouse's
	 * per-field array columns, e.g. `[{ a: 1, b: 'x' }]` -> `{ a: [1], b: ['x'] }`.
	 * Also accepts the object-of-arrays form for convenience.
	 *
	 * @internal
	 */
	flattenValue(value: unknown): Record<string, unknown[]> {
		const subColumns = this.subColumns;
		const result: Record<string, unknown[]> = Object.fromEntries(subColumns.map(({ key }) => [key, []]));

		if (value === null || value === undefined) return result;

		if (Array.isArray(value)) {
			for (const row of value) {
				if (Array.isArray(row)) {
					for (let i = 0; i < subColumns.length; ++i) {
						result[subColumns[i]!.key]!.push(row[i]);
					}
				} else if (row !== null && typeof row === 'object') {
					for (const { key } of subColumns) {
						result[key]!.push((row as Record<string, unknown>)[key]);
					}
				}
			}
			return result;
		}

		if (typeof value === 'object') {
			for (const { key } of subColumns) {
				const fieldValue = (value as Record<string, unknown>)[key];
				result[key] = Array.isArray(fieldValue) ? fieldValue : [fieldValue];
			}
		}

		return result;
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
 * QBit
 * ------------------------------------------------------------------------- */

export interface ClickHouseQBitConfig<TInner extends ClickHouseColumnBuilder = ClickHouseColumnBuilder> {
	inner: TInner;
	dimensions: number;
}

export class ClickHouseQBitBuilder<
	T extends ColumnBuilderBaseConfig<'custom'>,
	TInner extends ClickHouseColumnBuilder,
> extends ClickHouseColumnBuilder<T, ClickHouseQBitConfig<TInner>> {
	static override readonly [entityKind]: string = 'ClickHouseQBitBuilder';

	constructor(name: string, inner: TInner, dimensions: number) {
		super(name, 'custom', 'QBit');
		this.config.inner = inner.notNull() as TInner;
		this.config.dimensions = dimensions;
	}

	/** @internal */
	override build(table: ClickHouseTable) {
		return new ClickHouseQBit(table, {
			...this.config,
			innerColumn: this.config.inner.build(table) as ClickHouseColumn,
		} as any);
	}
}

export class ClickHouseQBit<
	T extends ColumnBaseConfig<'custom'>,
	TInner extends ClickHouseColumnBuilder,
> extends ClickHouseColumn<T, ClickHouseQBitConfig<TInner> & { innerColumn: ClickHouseColumn }> {
	static override readonly [entityKind]: string = 'ClickHouseQBit';

	override getSQLType(): string {
		return `QBit(${this.config.innerColumn.getSQLType()}, ${this.config.dimensions})`;
	}
}

export function qbit<TName extends string, TInner extends ClickHouseColumnBuilder>(
	name: TName,
	inner: TInner,
	dimensions: number,
): ClickHouseQBitBuilder<{
	name: TName;
	dataType: 'custom';
	data: unknown;
	driverParam: unknown;
}, TInner>;
export function qbit<TInner extends ClickHouseColumnBuilder>(
	inner: TInner,
	dimensions: number,
): ClickHouseQBitBuilder<{
	name: '';
	dataType: 'custom';
	data: unknown;
	driverParam: unknown;
}, TInner>;
export function qbit(
	a: string | ClickHouseColumnBuilder,
	b: ClickHouseColumnBuilder | number,
	c?: number,
) {
	const name = typeof a === 'string' ? a : '';
	const inner = (typeof a === 'string' ? b : a) as ClickHouseColumnBuilder;
	const dimensions = (typeof a === 'string' ? c : b) as number;
	return new ClickHouseQBitBuilder(name, inner, dimensions);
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

export function lineString() {
	return new ClickHouseGeoBuilder('LineString') as ClickHouseGeoBuilder<'LineString'>;
}

export function multiLineString() {
	return new ClickHouseGeoBuilder('MultiLineString') as ClickHouseGeoBuilder<'MultiLineString'>;
}

export function polygon() {
	return new ClickHouseGeoBuilder('Polygon') as ClickHouseGeoBuilder<'Polygon'>;
}

export function multiPolygon() {
	return new ClickHouseGeoBuilder('MultiPolygon') as ClickHouseGeoBuilder<'MultiPolygon'>;
}

export class ClickHouseGeoBuilder<TColumnType extends string>
	extends ClickHouseColumnBuilder<{
		dataType: 'custom';
		data: unknown;
		driverParam: unknown;
	}>
{
	static override readonly [entityKind]: string = 'ClickHouseGeoBuilder';

	constructor(columnType: TColumnType) {
		super('', 'custom', columnType);
	}

	/** @internal */
	override build(table: ClickHouseTable) {
		return new ClickHouseGeo(table, this.config as any);
	}
}

export class ClickHouseGeo<T extends ColumnBaseConfig<'custom'>>
	extends ClickHouseColumn<T>
{
	static override readonly [entityKind]: string = 'ClickHouseGeo';

	override getSQLType(): string {
		return this.columnType;
	}
}
