import type { Casing } from '~/casing.ts';
import type { BuildColumns, ColumnBuilderBase } from '~/column-builder.ts';
import { entityKind, is } from '~/entity.ts';
import type { TypedQueryBuilder } from '~/query-builders/query-builder.ts';
import type { MapSelectionToAlias } from '~/query-builders/select.types.ts';
import { SelectionProxyHandler } from '~/selection-proxy.ts';
import type { ColumnsSelection, SQL } from '~/sql/sql.ts';
import { getTableColumns } from '~/utils.ts';
import type { UpdateViewConfig, ViewConfig } from '~/view.ts';
import type { ClickHouseColumn, ClickHouseColumnBuilder } from './columns/common.ts';
import type { ClickHouseEngine } from './engine.ts';
import { QueryBuilder } from './query-builders/query-builder.ts';
import { clickhouseTableWithSchema } from './table.ts';
import type { ClickHouseTable } from './table.ts';
import { ClickHouseViewBase } from './view-base.ts';
import { ClickHouseViewConfig } from './view-common.ts';

export interface ViewBuilderConfig {
	materialized?: boolean;
	engine?: ClickHouseEngine;
	to?: ClickHouseTable;
	orderBy?: (ClickHouseColumn | SQL)[];
	partitionBy?: (ClickHouseColumn | SQL)[];
	primaryKey?: (ClickHouseColumn | SQL)[];
	sampleBy?: (ClickHouseColumn | SQL)[];
	ttl?: SQL;
	settings?: Record<string, string | number>;
}

export class ViewBuilderCore<
	TConfig extends { name: string; columns?: unknown },
	TSchema extends string | undefined = undefined,
> {
	static readonly [entityKind]: string = 'ClickHouseViewBuilder';
	static [Symbol.hasInstance](value: unknown): boolean {
		return is(value, this);
	}

	declare readonly _: {
		readonly name: TConfig['name'];
		readonly columns: TConfig['columns'];
	};

	constructor(
		protected name: TConfig['name'],
		protected schema: TSchema,
	) {}

	protected config: ViewBuilderConfig = {};

	materialized(): this {
		this.config.materialized = true;
		return this;
	}

	engine(engine: ClickHouseEngine): this {
		this.config.engine = engine;
		return this;
	}

	to(table: ClickHouseTable): this {
		this.config.to = table;
		return this;
	}

	orderBy(...columns: (ClickHouseColumn | SQL)[]): this {
		this.config.orderBy = [...(this.config.orderBy ?? []), ...columns];
		return this;
	}

	partitionBy(...columns: (ClickHouseColumn | SQL)[]): this {
		this.config.partitionBy = [...(this.config.partitionBy ?? []), ...columns];
		return this;
	}

	primaryKey(...columns: (ClickHouseColumn | SQL)[]): this {
		this.config.primaryKey = [...(this.config.primaryKey ?? []), ...columns];
		return this;
	}

	sampleBy(...columns: (ClickHouseColumn | SQL)[]): this {
		this.config.sampleBy = [...(this.config.sampleBy ?? []), ...columns];
		return this;
	}

	ttl(ttl: SQL): this {
		this.config.ttl = ttl;
		return this;
	}

	settings(settings: Record<string, string | number>): this {
		this.config.settings = { ...(this.config.settings ?? {}), ...settings };
		return this;
	}
}

export class ViewBuilder<
	TName extends string = string,
	TSchema extends string | undefined = undefined,
> extends ViewBuilderCore<{ name: TName }, TSchema> {
	static override readonly [entityKind]: string = 'ClickHouseViewBuilder';

	as<TSelectedFields extends ColumnsSelection>(
		qb: TypedQueryBuilder<TSelectedFields> | ((qb: QueryBuilder) => TypedQueryBuilder<TSelectedFields>),
	): ClickHouseViewWithSelection<{
		name: TName;
		schema: TSchema;
		existing: false;
		isAlias: false;
		selectedFields: MapSelectionToAlias<TSelectedFields, TName, 'clickhouse'>;
	}> {
		if (typeof qb === 'function') {
			qb = qb(new QueryBuilder());
		}
		const selectionProxy = new SelectionProxyHandler<TSelectedFields>({
			alias: this.name,
			sqlBehavior: 'error',
			sqlAliasedBehavior: 'alias',
			replaceOriginalName: true,
		});
		const aliasedSelection = new Proxy(qb.getSelectedFields(), selectionProxy);
		return new Proxy(
			new ClickHouseView({
				clickhouseConfig: this.config,
				config: {
					name: this.name,
					schema: this.schema,
					selectedFields: aliasedSelection,
					query: qb.getSQL().inlineParams(),
				},
			}),
			selectionProxy as any,
		) as ClickHouseViewWithSelection<{
			name: TName;
			schema: TSchema;
			existing: false;
			isAlias: false;
			selectedFields: MapSelectionToAlias<TSelectedFields, TName, 'clickhouse'>;
		}>;
	}
}

export class ManualViewBuilder<
	TName extends string = string,
	TColumns extends Record<string, ColumnBuilderBase> = Record<string, ColumnBuilderBase>,
	TSchema extends string | undefined = undefined,
> extends ViewBuilderCore<{ name: TName; columns: TColumns }, TSchema> {
	static override readonly [entityKind]: string = 'ClickHouseManualViewBuilder';

	private columns: Record<string, ClickHouseColumn>;

	constructor(
		name: TName,
		columns: TColumns,
		schema: TSchema,
		casing: Casing | undefined,
	) {
		super(name, schema);
		this.columns = getTableColumns(clickhouseTableWithSchema(name, columns, undefined, schema, casing)) as BuildColumns<
			TName,
			TColumns,
			'clickhouse'
		>;
	}

	existing(): ClickHouseViewWithSelection<{
		name: TName;
		schema: TSchema;
		existing: true;
		isAlias: false;
		selectedFields: BuildColumns<TName, TColumns, 'clickhouse'>;
	}> {
		return new Proxy(
			new ClickHouseView({
				clickhouseConfig: undefined,
				config: {
					name: this.name,
					schema: this.schema,
					selectedFields: this.columns,
					query: undefined,
				},
			}),
			new SelectionProxyHandler({
				alias: this.name,
				sqlBehavior: 'error',
				sqlAliasedBehavior: 'alias',
				replaceOriginalName: true,
			}),
		) as ClickHouseViewWithSelection<{
			name: TName;
			schema: TSchema;
			existing: true;
			isAlias: false;
			selectedFields: BuildColumns<TName, TColumns, 'clickhouse'>;
		}>;
	}

	as(query: SQL): ClickHouseViewWithSelection<{
		name: TName;
		schema: TSchema;
		existing: false;
		isAlias: false;
		selectedFields: BuildColumns<TName, TColumns, 'clickhouse'>;
	}> {
		return new Proxy(
			new ClickHouseView({
				clickhouseConfig: this.config,
				config: {
					name: this.name,
					schema: this.schema,
					selectedFields: this.columns,
					query: query.inlineParams(),
				},
			}),
			new SelectionProxyHandler({
				alias: this.name,
				sqlBehavior: 'error',
				sqlAliasedBehavior: 'alias',
				replaceOriginalName: true,
			}),
		) as ClickHouseViewWithSelection<{
			name: TName;
			schema: TSchema;
			existing: false;
			isAlias: false;
			selectedFields: BuildColumns<TName, TColumns, 'clickhouse'>;
		}>;
	}
}

export class ClickHouseView<T extends ViewConfig = ViewConfig> extends ClickHouseViewBase<T> {
	static override readonly [entityKind]: string = 'ClickHouseView';

	declare protected $ClickHouseViewBrand: 'ClickHouseView';

	[ClickHouseViewConfig]: ViewBuilderConfig | undefined;

	constructor({ clickhouseConfig, config }: {
		clickhouseConfig: ViewBuilderConfig | undefined;
		config: {
			name: T['name'];
			schema: T['schema'];
			selectedFields: ColumnsSelection;
			query: SQL | undefined;
		};
	}) {
		super(config);
		this[ClickHouseViewConfig] = clickhouseConfig;
	}
}

export type ClickHouseViewWithSelection<T extends ViewConfig> = ClickHouseView<T> & T['selectedFields'];

/**
 * Any ClickHouse view with a specified boundary, e.g. `AnyClickHouseView<{ name: 'my_view' }>`.
 *
 * To describe any view with any config, use `ClickHouseView` without type arguments.
 */
export type AnyClickHouseView<TPartial extends Partial<ViewConfig> = {}> = ClickHouseView<
	UpdateViewConfig<ViewConfig, TPartial>
>;

/** @internal */
export function clickhouseViewWithSchema<TSchema extends string | undefined>(
	name: string,
	selection: Record<string, ColumnBuilderBase> | undefined,
	schema: TSchema,
	casing: Casing | undefined,
): ViewBuilder<string, TSchema> | ManualViewBuilder<string, Record<string, ColumnBuilderBase>, TSchema> {
	if (selection) {
		return new ManualViewBuilder(name, selection, schema, casing);
	}
	return new ViewBuilder(name, schema);
}

export interface ClickHouseViewFn<TSchema extends string | undefined = undefined> {
	<TName extends string>(name: TName): ViewBuilder<TName, TSchema>;
	<TName extends string, TColumns extends Record<string, ColumnBuilderBase>>(
		name: TName,
		columns: TColumns,
	): ManualViewBuilder<TName, TColumns, TSchema>;
}

/** @internal */
export function clickhouseViewWithCasing(casing: Casing | undefined): ClickHouseViewFn {
	return ((name, columns) => clickhouseViewWithSchema(name, columns, undefined, casing)) as ClickHouseViewFn;
}

export const clickhouseView = clickhouseViewWithCasing(undefined);

export function clickhouseMaterializedViewWithSchema<
	TName extends string,
	TSchema extends string | undefined = undefined,
>(
	name: TName,
	schema: TSchema,
	columns?: Record<string, ColumnBuilderBase>,
	casing?: Casing,
): ViewBuilder<TName, TSchema> | ManualViewBuilder<TName, Record<string, ColumnBuilderBase>, TSchema> {
	if (columns) {
		return new ManualViewBuilder(name, columns, schema, casing).materialized();
	}
	return new ViewBuilder<TName, TSchema>(name, schema).materialized();
}

export function clickhouseMaterializedView<TName extends string, TSchema extends string | undefined = undefined>(
	name: TName,
): ViewBuilder<TName, TSchema> {
	return new ViewBuilder<TName, TSchema>(name, undefined as TSchema).materialized();
}
