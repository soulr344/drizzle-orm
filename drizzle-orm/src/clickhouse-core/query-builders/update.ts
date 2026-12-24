import type { GetColumnData } from '~/column.ts';
import { entityKind } from '~/entity.ts';
import { QueryPromise } from '~/query-promise.ts';
import type { Query, SQL, SQLWrapper } from '~/sql/sql.ts';
import type { Subquery } from '~/subquery.ts';
import type { InferInsertModel } from '~/table.ts';
import { mapUpdateSet, type UpdateSet } from '~/utils.ts';
import type { ClickHouseDialect } from '../dialect.ts';
import type {
	ClickHouseAsyncPreparedQuery,
	ClickHousePreparedQueryConfig,
	ClickHouseQueryResultHKT,
	ClickHouseQueryResultKind,
	ClickHouseSession,
} from '../session.ts';
import type { ClickHouseTable } from '../table.ts';

export interface ClickHouseUpdateConfig {
	where?: SQL | undefined;
	set: UpdateSet;
	table: ClickHouseTable;
	withList?: Subquery[];
}

export type ClickHouseUpdateSetSource<TTable extends ClickHouseTable> =
	& {
		[Key in keyof InferInsertModel<TTable> & string]?:
			| GetColumnData<TTable['_']['columns'][Key], 'query'>
			| SQL
			| undefined;
	}
	& {};

export class ClickHouseUpdateBuilder<
	TTable extends ClickHouseTable,
	TQueryResult extends ClickHouseQueryResultHKT,
> {
	static readonly [entityKind]: string = 'ClickHouseUpdateBuilder';

	declare readonly _: {
		readonly table: TTable;
	};

	constructor(
		private table: TTable,
		private session: ClickHouseSession,
		private dialect: ClickHouseDialect,
		private withList?: Subquery[],
	) {}

	set(values: ClickHouseUpdateSetSource<TTable>): ClickHouseUpdate<TTable, TQueryResult> {
		return new ClickHouseUpdateBase(this.table, mapUpdateSet(this.table, values), this.session, this.dialect, this.withList);
	}
}

export type ClickHouseUpdatePrepare<TQueryResult extends ClickHouseQueryResultHKT> = ClickHouseAsyncPreparedQuery<
	ClickHousePreparedQueryConfig & {
		execute: ClickHouseQueryResultKind<TQueryResult, never>;
		iterator: never;
	}
>;

export type ClickHouseUpdate<
	TTable extends ClickHouseTable = ClickHouseTable,
	TQueryResult extends ClickHouseQueryResultHKT = ClickHouseQueryResultHKT,
> = ClickHouseUpdateBase<TTable, TQueryResult>;

export class ClickHouseUpdateBase<
	TTable extends ClickHouseTable,
	TQueryResult extends ClickHouseQueryResultHKT,
> extends QueryPromise<ClickHouseQueryResultKind<TQueryResult, never>> implements SQLWrapper {
	static override readonly [entityKind]: string = 'ClickHouseUpdate';

	declare readonly _: {
		readonly table: TTable;
		readonly queryResult: TQueryResult;
	};

	private config: ClickHouseUpdateConfig;

	constructor(
		table: TTable,
		set: UpdateSet,
		private session: ClickHouseSession,
		private dialect: ClickHouseDialect,
		withList?: Subquery[],
	) {
		super();
		this.config = { set, table, withList };
	}

	where(where: SQL | undefined): this {
		this.config.where = where;
		return this;
	}

	/** @internal */
	getSQL(): SQL {
		return this.dialect.buildUpdateQuery(this.config);
	}

	toSQL(): Query {
		return this.dialect.sqlToQuery(this.getSQL());
	}

	_prepare(): ClickHouseUpdatePrepare<TQueryResult> {
		return this.session.prepareQuery(
			this.dialect.sqlToQuery(this.getSQL()),
			'raw',
		) as ClickHouseUpdatePrepare<TQueryResult>;
	}

	prepare(): ClickHouseUpdatePrepare<TQueryResult> {
		return this._prepare();
	}

	override execute(placeholderValues?: Record<string, unknown>): Promise<ClickHouseQueryResultKind<TQueryResult, never>> {
		return this._prepare().execute(placeholderValues);
	}

	$dynamic(): this {
		return this;
	}
}
