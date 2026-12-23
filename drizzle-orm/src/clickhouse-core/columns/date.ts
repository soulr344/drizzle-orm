import type { ColumnBuilderBaseConfig } from '~/column-builder.ts';
import type { ColumnBaseConfig } from '~/column.ts';
import { entityKind } from '~/entity.ts';
import type { ClickHouseTable } from '~/clickhouse-core/table.ts';
import { ClickHouseColumn, ClickHouseColumnBuilder } from './common.ts';

export interface ClickHouseDateTimeConfig {
	precision?: number;
	timezone?: string;
}

export class ClickHouseDateTimeBuilder<T extends ColumnBuilderBaseConfig<'string'>>
	extends ClickHouseColumnBuilder<T, ClickHouseDateTimeConfig>
{
	static override readonly [entityKind]: string = 'ClickHouseDateTimeBuilder';

	constructor(name: string, columnType: string, config?: ClickHouseDateTimeConfig) {
		super(name, 'string', columnType);
		this.config.precision = config?.precision;
		this.config.timezone = config?.timezone;
	}

	/** @internal */
	override build(table: ClickHouseTable) {
		return new ClickHouseDateTime(table, this.config as any);
	}
}

export class ClickHouseDateTime<T extends ColumnBaseConfig<'string'>>
	extends ClickHouseColumn<T, ClickHouseDateTimeConfig>
{
	static override readonly [entityKind]: string = 'ClickHouseDateTime';

	override getSQLType(): string {
		const timezone = this.config.timezone ? `, '${this.config.timezone}'` : '';
		switch (this.columnType) {
			case 'DateTime':
				return this.withNullability(
					`DateTime${this.config.timezone ? `('${this.config.timezone}')` : ''}`,
				);
			case 'DateTime64':
				return this.withNullability(`DateTime64(${this.config.precision ?? 3}${timezone})`);
			case 'Time64':
				return this.withNullability(`Time64(${this.config.precision ?? 3})`);
			default:
				return this.withNullability(this.columnType);
		}
	}

	override mapToDriverValue = (value: string | Date): string => {
		if (value instanceof Date) {
			return value.toISOString().replace('T', ' ').replace('Z', '');
		}
		return value;
	};
}

function dateType<TName extends string, TColumnType extends string>(
	name: TName,
	columnType: TColumnType,
	config?: ClickHouseDateTimeConfig,
) {
	return new ClickHouseDateTimeBuilder<{
		name: TName;
		dataType: 'string';
		columnType: TColumnType;
		data: string;
		driverParam: string;
		enumValues: undefined;
	}>(name, columnType, config);
}

export function date<TName extends string>(name?: TName) {
	return dateType(name ?? '', 'Date');
}

export function date32<TName extends string>(name?: TName) {
	return dateType(name ?? '', 'Date32');
}

export function dateTime<TName extends string>(name: TName, config?: ClickHouseDateTimeConfig): ReturnType<
	typeof dateType<TName, 'DateTime'>
>;
export function dateTime(config?: ClickHouseDateTimeConfig): ReturnType<typeof dateType<'', 'DateTime'>>;
export function dateTime(a?: string | ClickHouseDateTimeConfig, b?: ClickHouseDateTimeConfig) {
	const name = typeof a === 'string' ? a : '';
	const config = typeof a === 'string' ? b : a;
	return dateType(name, 'DateTime', config);
}

export function dateTime64<TName extends string>(name: TName, config?: ClickHouseDateTimeConfig): ReturnType<
	typeof dateType<TName, 'DateTime64'>
>;
export function dateTime64(config?: ClickHouseDateTimeConfig): ReturnType<typeof dateType<'', 'DateTime64'>>;
export function dateTime64(a?: string | ClickHouseDateTimeConfig, b?: ClickHouseDateTimeConfig) {
	const name = typeof a === 'string' ? a : '';
	const config = typeof a === 'string' ? b : a;
	return dateType(name, 'DateTime64', config);
}

export function time<TName extends string>(name?: TName) {
	return dateType(name ?? '', 'Time');
}

export function time64<TName extends string>(name: TName, config?: ClickHouseDateTimeConfig): ReturnType<
	typeof dateType<TName, 'Time64'>
>;
export function time64(config?: ClickHouseDateTimeConfig): ReturnType<typeof dateType<'', 'Time64'>>;
export function time64(a?: string | ClickHouseDateTimeConfig, b?: ClickHouseDateTimeConfig) {
	const name = typeof a === 'string' ? a : '';
	const config = typeof a === 'string' ? b : a;
	return dateType(name, 'Time64', config);
}
