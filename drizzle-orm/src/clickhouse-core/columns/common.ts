import type {
	ColumnBuilderBase,
	ColumnBuilderBaseConfig,
	ColumnBuilderExtraConfig,
	ColumnDataType,
	HasGenerated,
	MakeColumnConfig,
} from '~/column-builder.ts';
import { ColumnBuilder } from '~/column-builder.ts';
import type { ColumnBaseConfig } from '~/column.ts';
import { Column } from '~/column.ts';
import { entityKind } from '~/entity.ts';
import type { AnyClickHouseTable } from '~/clickhouse-core/table.ts';
import type { SQL } from '~/sql/sql.ts';
import type { Update } from '~/utils.ts';

export interface ClickHouseColumnBuilderBase<
	T extends ColumnBuilderBaseConfig<ColumnDataType, string> = ColumnBuilderBaseConfig<ColumnDataType, string>,
	TTypeConfig extends object = object,
> extends ColumnBuilderBase<T, TTypeConfig & { dialect: 'clickhouse' }> {}

export interface ClickHouseColumnExtraConfig {
	codec?: string[];
	ttl?: SQL;
	defaultKind?: 'materialized' | 'alias' | 'ephemeral';
}

export abstract class ClickHouseColumnBuilder<
	T extends ColumnBuilderBaseConfig<ColumnDataType, string> = ColumnBuilderBaseConfig<ColumnDataType, string> & {
		data: any;
	},
	TRuntimeConfig extends object = object,
	TTypeConfig extends object = object,
	TExtraConfig extends ColumnBuilderExtraConfig = ColumnBuilderExtraConfig,
> extends ColumnBuilder<T, TRuntimeConfig & ClickHouseColumnExtraConfig, TTypeConfig & { dialect: 'clickhouse' }, TExtraConfig>
	implements ClickHouseColumnBuilderBase<T, TTypeConfig>
{
	static override readonly [entityKind]: string = 'ClickHouseColumnBuilder';

	codec(...codecs: string[]): this {
		this.config.codec = codecs;
		return this;
	}

	ttl(ttl: SQL): this {
		this.config.ttl = ttl;
		return this;
	}

	materialized(value: SQL | T['data']): this {
		this.config.default = value;
		this.config.hasDefault = true;
		this.config.defaultKind = 'materialized';
		return this;
	}

	alias(value: SQL | T['data']): this {
		this.config.default = value;
		this.config.hasDefault = true;
		this.config.defaultKind = 'alias';
		return this;
	}

	ephemeral(): this {
		this.config.defaultKind = 'ephemeral';
		return this;
	}

	generatedAlwaysAs(
		as: SQL | T['data'] | (() => SQL),
		config?: { mode?: 'virtual' | 'stored' },
	): HasGenerated<this, { type: 'always' }> {
		this.config.generated = {
			as,
			type: 'always',
			mode: config?.mode ?? 'virtual',
		};
		return this as any;
	}

	/** @internal */
	abstract build<TTableName extends string>(
		table: AnyClickHouseTable<{ name: TTableName }>,
	): ClickHouseColumn<MakeColumnConfig<T, TTableName>>;
}

// To understand how to use `ClickHouseColumn` and `AnyClickHouseColumn`, see `Column` and `AnyColumn` documentation.
export abstract class ClickHouseColumn<
	T extends ColumnBaseConfig<ColumnDataType, string> = ColumnBaseConfig<ColumnDataType, string>,
	TRuntimeConfig extends object = {},
	TTypeConfig extends object = {},
> extends Column<T, TRuntimeConfig & ClickHouseColumnExtraConfig, TTypeConfig & { dialect: 'clickhouse' }> {
	static override readonly [entityKind]: string = 'ClickHouseColumn';

	getSQLType(): string {
		return this.withNullability(this.columnType);
	}

	get codec(): string[] | undefined {
		return this.config.codec;
	}

	get ttl(): SQL | undefined {
		return this.config.ttl;
	}

	get defaultKind(): 'materialized' | 'alias' | 'ephemeral' | undefined {
		return this.config.defaultKind;
	}

	protected withNullability(type: string): string {
		return this.notNull ? type : `Nullable(${type})`;
	}
}

export type AnyClickHouseColumn<TPartial extends Partial<ColumnBaseConfig<ColumnDataType, string>> = {}> =
	ClickHouseColumn<Required<Update<ColumnBaseConfig<ColumnDataType, string>, TPartial>>>;
