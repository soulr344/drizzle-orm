import { entityKind, is } from '~/entity.ts';
import type { Placeholder, Query, SQLWrapper } from '~/sql/sql.ts';
import { SQL } from '~/sql/sql.ts';
import { Subquery } from '~/subquery.ts';
import { QueryPromise } from '~/query-promise.ts';
import type {
	GetSelectTableName,
	GetSelectTableSelection,
} from '~/query-builders/select.types.ts';
import { SelectResultFields } from '~/query-builders/select.types.ts';
import { type Assume, getTableColumns, makeDefaultQueryMapper, orderSelectedFields, type Simplify } from '~/utils.ts';
import { ViewBaseConfig } from '~/view-common.ts';
import type { ClickHouseColumn } from '../columns/index.ts';
import type { ClickHouseDialect } from '../dialect.ts';
import type {
	ClickHouseAsyncPreparedQuery,
	ClickHousePreparedQueryConfig,
	ClickHouseSession,
} from '../session.ts';
import type { ClickHouseTable } from '../table.ts';
import { ClickHouseViewBase } from '../view-base.ts';
import type {
	ClickHouseSelectConfig,
	ClickHouseSelectJoinConfig,
	SelectedFields,
	SelectedFieldsOrdered,
} from './select.types.ts';

export type ClickHouseSelectResult<
	TSelection extends SelectedFields | undefined,
	TTable extends ClickHouseTable | ClickHouseViewBase | Subquery | SQL | undefined,
> = TSelection extends SelectedFields ? Simplify<SelectResultFields<TSelection>>
	: TTable extends ClickHouseTable ? Simplify<SelectResultFields<TTable['_']['columns']>>
	: TTable extends ClickHouseViewBase ? Simplify<SelectResultFields<TTable['_']['selectedFields']>>
	: Record<string, unknown>;

export type ClickHouseSelectPrepare<TResult> = ClickHouseAsyncPreparedQuery<
	ClickHousePreparedQueryConfig & {
		execute: TResult[];
		iterator: TResult;
	}
>;

export class ClickHouseSelectBuilder<
	TSelection extends SelectedFields | undefined,
> {
	static readonly [entityKind]: string = 'ClickHouseSelectBuilder';

	private fields: TSelection;
	private session: ClickHouseSession | undefined;
	private dialect: ClickHouseDialect;
	private distinct: boolean | undefined;

	constructor(
		config: {
			fields: TSelection;
			session: ClickHouseSession | undefined;
			dialect: ClickHouseDialect;
			distinct?: boolean;
		},
	) {
		this.fields = config.fields;
		this.session = config.session;
		this.dialect = config.dialect;
		this.distinct = config.distinct;
	}

	from<TFrom extends ClickHouseTable | ClickHouseViewBase | Subquery | SQL>(
		source: TFrom,
	): ClickHouseSelect<
		TFrom,
		Assume<TSelection extends undefined ? GetSelectTableSelection<TFrom> : TSelection, SelectedFields>
	> {
		let fields: SelectedFields;
		if (this.fields) {
			fields = this.fields;
		} else if (is(source, ClickHouseViewBase)) {
			fields = source[ViewBaseConfig].selectedFields as SelectedFields;
		} else if (is(source, Subquery)) {
			fields = source._.selectedFields as SelectedFields;
		} else if (is(source, SQL)) {
			fields = {};
		} else {
			fields = getTableColumns(source as ClickHouseTable) as SelectedFields;
		}

		return new ClickHouseSelect({
			table: source,
			fields,
			session: this.session,
			dialect: this.dialect,
			distinct: this.distinct,
		}) as any;
	}
}

export class ClickHouseSelect<
	TTable extends ClickHouseTable | ClickHouseViewBase | Subquery | SQL,
	TSelection extends SelectedFields,
> extends QueryPromise<ClickHouseSelectResult<TSelection, TTable>[]> implements SQLWrapper {
	static override readonly [entityKind]: string = 'ClickHouseSelect';

	declare protected $table: TTable;

	declare readonly _: {
		readonly dialect: 'clickhouse';
		readonly tableName: GetSelectTableName<TTable>;
		readonly result: ClickHouseSelectResult<TSelection, TTable>[];
		readonly selectedFields: TSelection;
		readonly config?: unknown;
	};

	private config: ClickHouseSelectConfig;
	private session: ClickHouseSession | undefined;
	private dialect: ClickHouseDialect;

	constructor(config: {
		table: TTable;
		fields: TSelection;
		session: ClickHouseSession | undefined;
		dialect: ClickHouseDialect;
		where?: SQL;
		having?: SQL;
		joins?: ClickHouseSelectJoinConfig[];
		orderBy?: (ClickHouseColumn | SQL | SQL.Aliased)[];
		groupBy?: (ClickHouseColumn | SQL | SQL.Aliased)[];
		limit?: number;
		offset?: number;
		distinct?: boolean;
	}) {
		super();
		this.config = {
			table: config.table,
			fields: config.fields,
			where: config.where,
			having: config.having,
			joins: config.joins,
			orderBy: config.orderBy,
			groupBy: config.groupBy,
			limit: config.limit,
			offset: config.offset,
			distinct: config.distinct,
		};
		this.session = config.session;
		this.dialect = config.dialect;
	}

	where(where: SQL | undefined): this {
		this.config.where = where;
		return this;
	}

	innerJoin(table: ClickHouseTable | Subquery | SQL, on: SQL | undefined): this {
		this.config.joins = [...(this.config.joins ?? []), { table, on, alias: undefined, joinType: 'inner' }];
		return this;
	}

	leftJoin(table: ClickHouseTable | Subquery | SQL, on: SQL | undefined): this {
		this.config.joins = [...(this.config.joins ?? []), { table, on, alias: undefined, joinType: 'left' }];
		return this;
	}

	rightJoin(table: ClickHouseTable | Subquery | SQL, on: SQL | undefined): this {
		this.config.joins = [...(this.config.joins ?? []), { table, on, alias: undefined, joinType: 'right' }];
		return this;
	}

	fullJoin(table: ClickHouseTable | Subquery | SQL, on: SQL | undefined): this {
		this.config.joins = [...(this.config.joins ?? []), { table, on, alias: undefined, joinType: 'full' }];
		return this;
	}

	crossJoin(table: ClickHouseTable | Subquery | SQL): this {
		this.config.joins = [...(this.config.joins ?? []), { table, on: undefined, alias: undefined, joinType: 'cross' }];
		return this;
	}

	having(having: SQL | undefined): this {
		this.config.having = having;
		return this;
	}

	orderBy(...columns: (ClickHouseColumn | SQL | SQL.Aliased)[]): this {
		this.config.orderBy = [...(this.config.orderBy ?? []), ...columns];
		return this;
	}

	groupBy(...columns: (ClickHouseColumn | SQL | SQL.Aliased)[]): this {
		this.config.groupBy = [...(this.config.groupBy ?? []), ...columns];
		return this;
	}

	limit(limit: number | Placeholder): this {
		this.config.limit = limit;
		return this;
	}

	offset(offset: number | Placeholder): this {
		this.config.offset = offset;
		return this;
	}

	$dynamic(): this {
		return this;
	}

	getSelectedFields(): TSelection {
		return this.config.fields as TSelection;
	}

	getSQL(): SQL {
		return this.dialect.buildSelectQuery(this.config);
	}

	toSQL(): Query {
		return this.dialect.sqlToQuery(this.getSQL());
	}

	_prepare(): ClickHouseSelectPrepare<ClickHouseSelectResult<TSelection, TTable>> {
		if (!this.session) {
			throw new Error('Cannot execute a query on a query builder. Please use a database instance instead.');
		}
		const fieldsList = orderSelectedFields<ClickHouseColumn>(
			this.config.fields,
			undefined,
			this.dialect.codecs,
		) as SelectedFieldsOrdered;
		const mapper = makeDefaultQueryMapper<ClickHouseSelectResult<TSelection, TTable>[]>(fieldsList, undefined);

		return this.session.prepareQuery(
			this.dialect.sqlToQuery(this.getSQL()),
			'arrays',
			mapper,
		) as ClickHouseSelectPrepare<ClickHouseSelectResult<TSelection, TTable>>;
	}

	prepare(): ClickHouseSelectPrepare<ClickHouseSelectResult<TSelection, TTable>> {
		return this._prepare();
	}

	override execute(placeholderValues?: Record<string, unknown>): Promise<ClickHouseSelectResult<TSelection, TTable>[]> {
		return this._prepare().execute(placeholderValues);
	}

	async *iterator(
		placeholderValues?: Record<string, unknown>,
	): AsyncGenerator<ClickHouseSelectResult<TSelection, TTable>> {
		yield* this._prepare().iterator(placeholderValues);
	}
}
