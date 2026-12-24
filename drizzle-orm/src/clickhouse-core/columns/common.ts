import type {
	ColumnBuilderBaseConfig,
	ColumnBuilderExtraConfig,
	ColumnType,
	HasGenerated,
} from '~/column-builder.ts';
import { ColumnBuilder } from '~/column-builder.ts';
import type { ColumnBaseConfig } from '~/column.ts';
import { Column } from '~/column.ts';
import { entityKind } from '~/entity.ts';
import type { ClickHouseTable } from '~/clickhouse-core/table.ts';
import type { SQL } from '~/sql/sql.ts';
import type { Update } from '~/utils.ts';

export interface ClickHouseColumnExtraConfig {
	codec?: string[];
	ttl?: SQL;
	defaultKind?: 'materialized' | 'alias' | 'ephemeral';
	comment?: string;
}

export abstract class ClickHouseColumnBuilder<
	T extends ColumnBuilderBaseConfig<ColumnType> = ColumnBuilderBaseConfig<ColumnType> & {
		data: any;
	},
	TRuntimeConfig extends object = object,
	TExtraConfig extends ColumnBuilderExtraConfig = ColumnBuilderExtraConfig,
> extends ColumnBuilder<T, TRuntimeConfig & ClickHouseColumnExtraConfig, TExtraConfig> {
	static override readonly [entityKind]: string = 'ClickHouseColumnBuilder';

	codec(...codecs: string[]): this {
		this.config.codec = codecs;
		return this;
	}

	ttl(ttl: SQL): this {
		this.config.ttl = ttl;
		return this;
	}

	comment(comment: string): this {
		this.config.comment = comment;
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
	abstract build(table: ClickHouseTable): ClickHouseColumn;
}

// To understand how to use `ClickHouseColumn` and `AnyClickHouseColumn`, see `Column` and `AnyColumn` documentation.
export abstract class ClickHouseColumn<
	T extends ColumnBaseConfig<ColumnType> = ColumnBaseConfig<ColumnType>,
	TRuntimeConfig extends object = {},
> extends Column<T, TRuntimeConfig & ClickHouseColumnExtraConfig> {
	static override readonly [entityKind]: string = 'ClickHouseColumn';

	override readonly codec: string | undefined;

	constructor(
		table: ConstructorParameters<typeof Column>[0],
		config: ConstructorParameters<typeof Column>[1],
	) {
		super(table, config as any);
		this.codec = this.config.codec?.join(', ');
	}

	getSQLType(): string {
		return this.withNullability(this.columnType);
	}

	get ttl(): SQL | undefined {
		return this.config.ttl;
	}

	get defaultKind(): 'materialized' | 'alias' | 'ephemeral' | undefined {
		return this.config.defaultKind;
	}

	get comment(): string | undefined {
		return this.config.comment;
	}

	protected withNullability(type: string): string {
		return this.notNull ? type : `Nullable(${type})`;
	}
}

export type AnyClickHouseColumn<TPartial extends Partial<ColumnBaseConfig<ColumnType>> = {}> = ClickHouseColumn<
	Required<Update<ColumnBaseConfig<ColumnType>, TPartial>>
>;
