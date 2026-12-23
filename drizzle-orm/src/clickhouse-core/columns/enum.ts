import type { ColumnBuilderBaseConfig, ColumnBuilderRuntimeConfig, MakeColumnConfig } from '~/column-builder.ts';
import type { ColumnBaseConfig } from '~/column.ts';
import { entityKind } from '~/entity.ts';
import type { AnyClickHouseTable } from '~/clickhouse-core/table.ts';
import { ClickHouseColumn, ClickHouseColumnBuilder } from './common.ts';

export type ClickHouseEnumValues = Record<string, number>;

export interface ClickHouseEnumConfig<TValues extends ClickHouseEnumValues = ClickHouseEnumValues> {
	values: TValues;
}

function escapeEnumValue(value: string): string {
	return value.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

export class ClickHouseEnumBuilder<
	T extends ColumnBuilderBaseConfig<'string', string>,
	TValues extends ClickHouseEnumValues,
> extends ClickHouseColumnBuilder<T, ClickHouseEnumConfig<TValues>> {
	static override readonly [entityKind]: string = 'ClickHouseEnumBuilder';

	constructor(name: T['name'], columnType: T['columnType'], values: TValues) {
		super(name, 'string', columnType);
		this.config.values = values;
	}

	/** @internal */
	override build<TTableName extends string>(
		table: AnyClickHouseTable<{ name: TTableName }>,
	): ClickHouseEnum<MakeColumnConfig<T, TTableName>, TValues> {
		return new ClickHouseEnum<MakeColumnConfig<T, TTableName>, TValues>(
			table,
			this.config as ColumnBuilderRuntimeConfig<any, any>,
		);
	}
}

export class ClickHouseEnum<
	T extends ColumnBaseConfig<'string', string>,
	TValues extends ClickHouseEnumValues,
> extends ClickHouseColumn<T, ClickHouseEnumConfig<TValues>> {
	static override readonly [entityKind]: string = 'ClickHouseEnum';

	override readonly enumValues = Object.keys(this.config.values);

	override getSQLType(): string {
		const values = Object.entries(this.config.values)
			.map(([key, value]) => `'${escapeEnumValue(key)}' = ${value}`)
			.join(', ');
		return this.withNullability(`${this.columnType}(${values})`);
	}
}

export function enum8<TValues extends ClickHouseEnumValues>(values: TValues): ClickHouseEnumBuilder<{
	name: '';
	dataType: 'string';
	columnType: 'Enum8';
	data: keyof TValues & string;
	driverParam: string;
	enumValues: (keyof TValues & string)[];
}, TValues>;
export function enum8<TName extends string, TValues extends ClickHouseEnumValues>(
	name: TName,
	values: TValues,
): ClickHouseEnumBuilder<{
	name: TName;
	dataType: 'string';
	columnType: 'Enum8';
	data: keyof TValues & string;
	driverParam: string;
	enumValues: (keyof TValues & string)[];
}, TValues>;
export function enum8(a: string | ClickHouseEnumValues, b?: ClickHouseEnumValues) {
	const name = typeof a === 'string' ? a : '';
	const values = (typeof a === 'string' ? b : a)!;
	return new ClickHouseEnumBuilder(name, 'Enum8', values);
}

export function enum16<TValues extends ClickHouseEnumValues>(values: TValues): ClickHouseEnumBuilder<{
	name: '';
	dataType: 'string';
	columnType: 'Enum16';
	data: keyof TValues & string;
	driverParam: string;
	enumValues: (keyof TValues & string)[];
}, TValues>;
export function enum16<TName extends string, TValues extends ClickHouseEnumValues>(
	name: TName,
	values: TValues,
): ClickHouseEnumBuilder<{
	name: TName;
	dataType: 'string';
	columnType: 'Enum16';
	data: keyof TValues & string;
	driverParam: string;
	enumValues: (keyof TValues & string)[];
}, TValues>;
export function enum16(a: string | ClickHouseEnumValues, b?: ClickHouseEnumValues) {
	const name = typeof a === 'string' ? a : '';
	const values = (typeof a === 'string' ? b : a)!;
	return new ClickHouseEnumBuilder(name, 'Enum16', values);
}
