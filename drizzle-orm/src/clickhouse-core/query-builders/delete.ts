import { entityKind } from '~/entity.ts';
import type { ClickHouseDialect } from '../dialect.ts';
import type {
	ClickHousePreparedQueryConfig,
	ClickHouseQueryResultHKT,
	ClickHouseQueryResultKind,
	ClickHouseSession,
	PreparedQueryHKTBase,
	PreparedQueryKind,
} from '../session.ts';
import type { ClickHouseTable } from '../table.ts';
import { QueryPromise } from '~/query-promise.ts';
import type { Query, SQL, SQLWrapper } from '~/sql/sql.ts';
import { extractUsedTable } from '../utils.ts';

export interface ClickHouseDeleteConfig {
	where?: SQL | undefined;
	table: ClickHouseTable;
}

export type ClickHouseDeletePrepare<T extends AnyClickHouseDeleteBase> = PreparedQueryKind<
	T['_']['preparedQueryHKT'],
	ClickHousePreparedQueryConfig & {
		execute: ClickHouseQueryResultKind<T['_']['queryResult'], never>;
		iterator: never;
	},
	true
>;

export type ClickHouseDelete<
	TTable extends ClickHouseTable = ClickHouseTable,
	TQueryResult extends ClickHouseQueryResultHKT = ClickHouseQueryResultHKT,
	TPreparedQueryHKT extends PreparedQueryHKTBase = PreparedQueryHKTBase,
> = ClickHouseDeleteBase<TTable, TQueryResult, TPreparedQueryHKT>;

export type AnyClickHouseDeleteBase = ClickHouseDeleteBase<any, any, any>;

export interface ClickHouseDeleteBase<
	TTable extends ClickHouseTable,
	TQueryResult extends ClickHouseQueryResultHKT,
	TPreparedQueryHKT extends PreparedQueryHKTBase,
> extends QueryPromise<ClickHouseQueryResultKind<TQueryResult, never>>, SQLWrapper {
	readonly _: {
		readonly table: TTable;
		readonly queryResult: TQueryResult;
		readonly preparedQueryHKT: TPreparedQueryHKT;
	};
}

export class ClickHouseDeleteBase<
	TTable extends ClickHouseTable,
	TQueryResult extends ClickHouseQueryResultHKT,
	TPreparedQueryHKT extends PreparedQueryHKTBase,
> extends QueryPromise<ClickHouseQueryResultKind<TQueryResult, never>> implements SQLWrapper {
	static override readonly [entityKind]: string = 'ClickHouseDelete';

	declare readonly _: {
		readonly table: TTable;
		readonly queryResult: TQueryResult;
		readonly preparedQueryHKT: TPreparedQueryHKT;
	};

	private config: ClickHouseDeleteConfig;

	constructor(
		table: TTable,
		private session: ClickHouseSession,
		private dialect: ClickHouseDialect,
	) {
		super();
		this.config = { table };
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
		const { typings: _typings, ...rest } = this.dialect.sqlToQuery(this.getSQL());
		return rest;
	}

	prepare(): ClickHouseDeletePrepare<this> {
		return this.session.prepareQuery(
			this.dialect.sqlToQuery(this.getSQL()),
			undefined,
			undefined,
			{ type: 'delete', tables: extractUsedTable(this.config.table) },
		) as ClickHouseDeletePrepare<this>;
	}

	override execute: ReturnType<this['prepare']>['execute'] = (placeholderValues) => {
		return this.prepare().execute(placeholderValues);
	};
}
