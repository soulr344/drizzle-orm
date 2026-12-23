import type { BuildColumns } from '~/column-builder.ts';
import { entityKind } from '~/entity.ts';
import type { TypedQueryBuilder } from '~/query-builders/query-builder.ts';
import type { AddAliasToSelection } from '~/query-builders/select.types.ts';
import { SelectionProxyHandler } from '~/selection-proxy.ts';
import type { ColumnsSelection, SQL } from '~/sql/sql.ts';
import { getTableColumns } from '~/utils.ts';
import type { ClickHouseColumnBuilderBase } from './columns/common.ts';
import type { ClickHouseColumn } from './columns/common.ts';
import type { ClickHouseEngine } from './engine.ts';
import { QueryBuilder } from './query-builders/query-builder.ts';
import { clickhouseTable } from './table.ts';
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

export class ViewBuilderCore<TConfig extends { name: string; columns?: unknown }> {
	static readonly [entityKind]: string = 'ClickHouseViewBuilder';

	declare readonly _: {
		readonly name: TConfig['name'];
		readonly columns: TConfig['columns'];
	};

	constructor(
		protected name: TConfig['name'],
		protected schema: string | undefined,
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

export class ViewBuilder<TName extends string = string> extends ViewBuilderCore<{ name: TName }> {
	static override readonly [entityKind]: string = 'ClickHouseViewBuilder';

	as<TSelectedFields extends ColumnsSelection>(
		qb: TypedQueryBuilder<TSelectedFields> | ((qb: QueryBuilder) => TypedQueryBuilder<TSelectedFields>),
	): ClickHouseViewWithSelection<TName, false, AddAliasToSelection<TSelectedFields, TName, 'clickhouse'>> {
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
		) as ClickHouseViewWithSelection<TName, false, AddAliasToSelection<TSelectedFields, TName, 'clickhouse'>>;
	}
}

export class ManualViewBuilder<
	TName extends string = string,
	TColumns extends Record<string, ClickHouseColumnBuilderBase> = Record<string, ClickHouseColumnBuilderBase>,
> extends ViewBuilderCore<{ name: TName; columns: TColumns }> {
	static override readonly [entityKind]: string = 'ClickHouseManualViewBuilder';

	private columns: Record<string, any>;

	constructor(
		name: TName,
		columns: TColumns,
		schema: string | undefined,
	) {
		super(name, schema);
		this.columns = getTableColumns(clickhouseTable(name, columns));
	}

	existing(): ClickHouseViewWithSelection<TName, true, BuildColumns<TName, TColumns, 'clickhouse'>> {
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
		) as any;
	}

	as(query: SQL): ClickHouseViewWithSelection<TName, false, BuildColumns<TName, TColumns, 'clickhouse'>> {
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
		) as any;
	}
}

export class ClickHouseView<
	TName extends string = string,
	TExisting extends boolean = boolean,
	TSelectedFields extends ColumnsSelection = ColumnsSelection,
> extends ClickHouseViewBase<TName, TExisting, TSelectedFields> {
	static override readonly [entityKind]: string = 'ClickHouseView';

	declare protected $ClickHouseViewBrand: 'ClickHouseView';

	[ClickHouseViewConfig]: ViewBuilderConfig | undefined;

	constructor({ clickhouseConfig, config }: {
		clickhouseConfig: ViewBuilderConfig | undefined;
		config: {
			name: TName;
			schema: string | undefined;
			selectedFields: ColumnsSelection;
			query: SQL | undefined;
		};
	}) {
		super(config);
		this[ClickHouseViewConfig] = clickhouseConfig;
	}
}

export type ClickHouseViewWithSelection<
	TName extends string,
	TExisting extends boolean,
	TSelectedFields extends ColumnsSelection,
> = ClickHouseView<TName, TExisting, TSelectedFields> & TSelectedFields;

/** @internal */
export function clickhouseViewWithSchema(
	name: string,
	columns: Record<string, ClickHouseColumnBuilderBase> | undefined,
	schema: string | undefined,
): ViewBuilder | ManualViewBuilder {
	if (columns) {
		return new ManualViewBuilder(name, columns, schema);
	}
	return new ViewBuilder(name, schema);
}

export function clickhouseView<TName extends string>(name: TName): ViewBuilder<TName>;
export function clickhouseView<TName extends string, TColumns extends Record<string, ClickHouseColumnBuilderBase>>(
	name: TName,
	columns: TColumns,
): ManualViewBuilder<TName, TColumns>;
export function clickhouseView(name: string, columns?: Record<string, ClickHouseColumnBuilderBase>) {
	return clickhouseViewWithSchema(name, columns, undefined);
}

export function clickhouseMaterializedView<TName extends string>(name: TName): ViewBuilder<TName> {
	return new ViewBuilder(name, undefined).materialized();
}
