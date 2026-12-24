import type { ColumnBuilderBaseConfig } from '~/column-builder.ts';
import type { ColumnBaseConfig } from '~/column.ts';
import { entityKind } from '~/entity.ts';
import type { ClickHouseTable } from '~/clickhouse-core/table.ts';
import type { SQL, SQLGenerator } from '~/sql/sql.ts';
import { type Equal, getColumnNameAndConfig } from '~/utils.ts';
import { ClickHouseColumn, ClickHouseColumnBuilder } from './common.ts';

export type ConvertCustomConfig<TName extends string, T extends Partial<CustomTypeValues>> =
	& {
		name: TName;
		dataType: 'custom';
		data: T['data'];
		driverParam: T['driverData'];
	}
	& (T['notNull'] extends true ? { notNull: true } : {})
	& (T['default'] extends true ? { hasDefault: true } : {});

export class ClickHouseCustomColumnBuilder<T extends ColumnBuilderBaseConfig<'custom'>>
	extends ClickHouseColumnBuilder<
		T,
		{
			fieldConfig: CustomTypeValues['config'];
			customTypeParams: CustomTypeParams<any>;
		}
	>
{
	static override readonly [entityKind]: string = 'ClickHouseCustomColumnBuilder';

	constructor(
		name: string,
		fieldConfig: CustomTypeValues['config'],
		customTypeParams: CustomTypeParams<any>,
	) {
		super(name, 'custom', 'ClickHouseCustomColumn');
		this.config.fieldConfig = fieldConfig;
		this.config.customTypeParams = customTypeParams;
	}

	/** @internal */
	override build(table: ClickHouseTable) {
		return new ClickHouseCustomColumn(table, this.config as any);
	}
}

export class ClickHouseCustomColumn<T extends ColumnBaseConfig<'custom'>>
	extends ClickHouseColumn<T>
{
	static override readonly [entityKind]: string = 'ClickHouseCustomColumn';

	private sqlName: string;
	private mapTo?: (value: T['data']) => T['driverParam'];
	private mapFrom?: (value: T['driverParam']) => T['data'];
	readonly mapFromJsonValue?: (value: unknown) => T['data'];
	readonly jsonSelectIdentifier?: (identifier: SQL, sql: SQLGenerator, arrayDimensions?: number) => SQL;

	constructor(
		table: ClickHouseTable,
		config: ClickHouseCustomColumnBuilder<T>['config'],
	) {
		super(table, config);
		this.sqlName = config.customTypeParams.dataType(config.fieldConfig);
		this.mapTo = config.customTypeParams.toDriver;
		this.mapFrom = config.customTypeParams.fromDriver;
		this.mapFromJsonValue = config.customTypeParams.fromJson;
		this.jsonSelectIdentifier = config.customTypeParams.forJsonSelect;
	}

	override getSQLType(): string {
		return this.withNullability(this.sqlName);
	}

	override mapFromDriverValue = (value: T['driverParam']): T['data'] => {
		return typeof this.mapFrom === 'function' ? this.mapFrom(value) : value as T['data'];
	};

	override mapToDriverValue = (value: T['data']): T['driverParam'] => {
		return typeof this.mapTo === 'function' ? this.mapTo(value) : value as T['data'];
	};
}

export type CustomTypeValues = {
	/**
	 * Required type for custom column, that will infer proper type model
	 */
	data: unknown;
	/**
	 * Type helper, that represents what type database driver is accepting for specific database data type
	 */
	driverData?: unknown;
	/**
	 * Type helper, that represents what type field returns after being aggregated to JSON
	 */
	jsonData?: unknown;
	/**
	 * What config type should be used for {@link CustomTypeParams} `dataType` generation
	 */
	config?: Record<string, any>;
	/**
	 * Whether the config argument should be required or not
	 * @default false
	 */
	configRequired?: boolean;
	/**
	 * If your custom data type should be notNull by default you can use `notNull: true`
	 */
	notNull?: boolean;
	/**
	 * If your custom data type has default you can use `default: true`
	 */
	default?: boolean;
};

export interface CustomTypeParams<T extends CustomTypeValues> {
	/**
	 * Database data type string representation, that is used for migrations
	 */
	dataType: (config: T['config'] | (Equal<T['configRequired'], true> extends true ? never : undefined)) => string;
	/**
	 * Optional mapping function, between user input and driver
	 */
	toDriver?: (value: T['data']) => T['driverData'] | SQL;
	/**
	 * Optional mapping function, that is responsible for data mapping from database to JS/TS code
	 */
	fromDriver?: (value: T['driverData']) => T['data'];
	/**
	 * Maps a field value received from a relational query JSON aggregate to the JS/TS type.
	 */
	fromJson?: (value: T['jsonData']) => T['data'];
	/**
	 * Optional selection modifier used when a column is selected inside a relational query JSON aggregate.
	 */
	forJsonSelect?: (identifier: SQL, sql: SQLGenerator, arrayDimensions?: number) => SQL;
}

/**
 * Custom ClickHouse database data type generator
 */
export function customType<T extends CustomTypeValues = CustomTypeValues>(
	customTypeParams: CustomTypeParams<T>,
): Equal<T['configRequired'], true> extends true ? {
		<TConfig extends Record<string, any> & T['config']>(
			fieldConfig: TConfig,
		): ClickHouseCustomColumnBuilder<ConvertCustomConfig<'', T>>;
		<TName extends string>(
			dbName: TName,
			fieldConfig: T['config'],
		): ClickHouseCustomColumnBuilder<ConvertCustomConfig<TName, T>>;
	}
	: {
		(): ClickHouseCustomColumnBuilder<ConvertCustomConfig<'', T>>;
		<TConfig extends Record<string, any> & T['config']>(
			fieldConfig?: TConfig,
		): ClickHouseCustomColumnBuilder<ConvertCustomConfig<'', T>>;
		<TName extends string>(
			dbName: TName,
			fieldConfig?: T['config'],
		): ClickHouseCustomColumnBuilder<ConvertCustomConfig<TName, T>>;
	}
{
	return <TName extends string>(
		a?: TName | T['config'],
		b?: T['config'],
	): ClickHouseCustomColumnBuilder<ConvertCustomConfig<TName, T>> => {
		const { name, config } = getColumnNameAndConfig<T['config']>(a, b);
		return new ClickHouseCustomColumnBuilder(
			name,
			config,
			customTypeParams,
		);
	};
}
