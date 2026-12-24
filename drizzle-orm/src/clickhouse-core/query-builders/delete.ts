import { entityKind } from '~/entity.ts';
import { QueryPromise } from '~/query-promise.ts';
import type { Query, SQL, SQLWrapper } from '~/sql/sql.ts';
import type { Subquery } from '~/subquery.ts';
import type { ClickHouseDialect } from '../dialect.ts';
import type {
	ClickHouseAsyncPreparedQuery,
	ClickHousePreparedQueryConfig,
	ClickHouseQueryResultHKT,
	ClickHouseQueryResultKind,
	ClickHouseSession,
} from '../session.ts';
import type { ClickHouseTable } from '../table.ts';

export interface ClickHouseDeleteConfig {
	where?: SQL | undefined;
	table: ClickHouseTable;
	withList?: Subquery[];
}

export type ClickHouseDeletePrepare<TQueryResult extends ClickHouseQueryResultHKT> = ClickHouseAsyncPreparedQuery<
	ClickHousePreparedQueryConfig & {
		execute: ClickHouseQueryResultKind<TQueryResult, never>;
		iterator: never;
	}
>;

export type ClickHouseDelete<
	TTable extends ClickHouseTable = ClickHouseTable,
	TQueryResult extends ClickHouseQueryResultHKT = ClickHouseQueryResultHKT,
> = ClickHouseDeleteBase<TTable, TQueryResult>;

export class ClickHouseDeleteBase<
	TTable extends ClickHouseTable,
	TQueryResult extends ClickHouseQueryResultHKT,
> extends QueryPromise<ClickHouseQueryResultKind<TQueryResult, never>> implements SQLWrapper {
	static override readonly [entityKind]: string = 'ClickHouseDelete';

	declare readonly _: {
		readonly table: TTable;
		readonly queryResult: TQueryResult;
	};

	private config: ClickHouseDeleteConfig;

	constructor(
		table: TTable,
		private session: ClickHouseSession,
		private dialect: ClickHouseDialect,
		withList?: Subquery[],
	) {
		super();
		this.config = { table, withList };
	}

	where(where: SQL | undefined): this {
		this.config.where = where;
		return this;
	}

	/** @internal */
	getSQL(): SQL {
		return this.dialect.buildDeleteQuery(this.config);
	}

	toSQL(): Query {
		return this.dialect.sqlToQuery(this.getSQL());
	}

	_prepare(): ClickHouseDeletePrepare<TQueryResult> {
		return this.session.prepareQuery(
			this.dialect.sqlToQuery(this.getSQL()),
			'raw',
		) as ClickHouseDeletePrepare<TQueryResult>;
	}

	prepare(): ClickHouseDeletePrepare<TQueryResult> {
		return this._prepare();
	}

	override execute(placeholderValues?: Record<string, unknown>): Promise<ClickHouseQueryResultKind<TQueryResult, never>> {
		return this._prepare().execute(placeholderValues);
	}

	$dynamic(): this {
		return this;
	}
}
