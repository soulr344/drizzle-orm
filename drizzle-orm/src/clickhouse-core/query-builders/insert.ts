import type { WithCacheConfig } from '~/cache/core/types.ts';
import { entityKind, is } from '~/entity.ts';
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
import type { TypedQueryBuilder } from '~/query-builders/query-builder.ts';
import { QueryPromise } from '~/query-promise.ts';
import type { Placeholder, Query, SQLWrapper } from '~/sql/sql.ts';
import { Param, SQL, sql } from '~/sql/sql.ts';
import { Columns, Table } from '~/table.ts';
import { getTableName } from '~/table.ts';
import { haveSameKeys } from '~/utils.ts';
import type { AnyClickHouseColumn } from '../columns/common.ts';
import { extractUsedTable } from '../utils.ts';
import { QueryBuilder } from './query-builder.ts';
import type { ClickHouseInsertValues } from '../session.ts';

export interface ClickHouseInsertConfig<TTable extends ClickHouseTable = ClickHouseTable> {
	table: TTable;
	values: Record<string, Param | SQL>[] | ClickHouseInsertSelectQueryBuilder<TTable> | SQL;
	select?: boolean;
}

export type ClickHouseInsertValue<TTable extends ClickHouseTable> =
	& {
		[Key in keyof TTable['$inferInsert']]: TTable['$inferInsert'][Key] | SQL | Placeholder;
	}
	& {};

export type ClickHouseInsertSelectQueryBuilder<TTable extends ClickHouseTable> = TypedQueryBuilder<
	{ [K in keyof TTable['$inferInsert']]: AnyClickHouseColumn | SQL | SQL.Aliased | TTable['$inferInsert'][K] }
>;

export class ClickHouseInsertBuilder<
	TTable extends ClickHouseTable,
	TQueryResult extends ClickHouseQueryResultHKT,
	TPreparedQueryHKT extends PreparedQueryHKTBase,
> {
	static readonly [entityKind]: string = 'ClickHouseInsertBuilder';

	constructor(
		private table: TTable,
		private session: ClickHouseSession,
		private dialect: ClickHouseDialect,
	) {}

	values(value: ClickHouseInsertValue<TTable>): ClickHouseInsertBase<TTable, TQueryResult, TPreparedQueryHKT>;
	values(values: ClickHouseInsertValue<TTable>[]): ClickHouseInsertBase<TTable, TQueryResult, TPreparedQueryHKT>;
	values(
		values: ClickHouseInsertValue<TTable> | ClickHouseInsertValue<TTable>[],
	): ClickHouseInsertBase<TTable, TQueryResult, TPreparedQueryHKT> {
		values = Array.isArray(values) ? values : [values];
		if (values.length === 0) {
			throw new Error('values() must be called with at least one value');
		}
		const mappedValues = values.map((entry) => {
			const result: Record<string, Param | SQL> = {};
			const cols = this.table[Table.Symbol.Columns];
			for (const colKey of Object.keys(entry)) {
				const colValue = entry[colKey as keyof typeof entry];
				result[colKey] = is(colValue, SQL) ? colValue : new Param(colValue, cols[colKey]);
			}
			return result;
		});

		return new ClickHouseInsertBase(this.table, mappedValues, this.session, this.dialect);
	}

	select(
		selectQuery: (qb: QueryBuilder) => ClickHouseInsertSelectQueryBuilder<TTable>,
	): ClickHouseInsertBase<TTable, TQueryResult, TPreparedQueryHKT>;
	select(selectQuery: (qb: QueryBuilder) => SQL): ClickHouseInsertBase<TTable, TQueryResult, TPreparedQueryHKT>;
	select(selectQuery: SQL): ClickHouseInsertBase<TTable, TQueryResult, TPreparedQueryHKT>;
	select(selectQuery: ClickHouseInsertSelectQueryBuilder<TTable>): ClickHouseInsertBase<TTable, TQueryResult, TPreparedQueryHKT>;
	select(
		selectQuery:
			| SQL
			| ClickHouseInsertSelectQueryBuilder<TTable>
			| ((qb: QueryBuilder) => ClickHouseInsertSelectQueryBuilder<TTable> | SQL),
	): ClickHouseInsertBase<TTable, TQueryResult, TPreparedQueryHKT> {
		const select = typeof selectQuery === 'function' ? selectQuery(new QueryBuilder()) : selectQuery;

		if (!is(select, SQL) && !haveSameKeys(this.table[Columns], select._.selectedFields)) {
			throw new Error(
				'Insert select error: selected fields are not the same or are in a different order compared to the table definition',
			);
		}

		return new ClickHouseInsertBase(this.table, select as any, this.session, this.dialect, true);
	}
}

export type ClickHouseInsertPrepare<T extends AnyClickHouseInsert> = PreparedQueryKind<
	T['_']['preparedQueryHKT'],
	ClickHousePreparedQueryConfig & {
		execute: ClickHouseQueryResultKind<T['_']['queryResult'], never>;
		iterator: never;
	},
	true
>;

export type ClickHouseInsert<
	TTable extends ClickHouseTable = ClickHouseTable,
	TQueryResult extends ClickHouseQueryResultHKT = ClickHouseQueryResultHKT,
	TPreparedQueryHKT extends PreparedQueryHKTBase = PreparedQueryHKTBase,
> = ClickHouseInsertBase<TTable, TQueryResult, TPreparedQueryHKT>;

export type AnyClickHouseInsert = ClickHouseInsertBase<any, any, any>;

export interface ClickHouseInsertBase<
	TTable extends ClickHouseTable,
	TQueryResult extends ClickHouseQueryResultHKT,
	TPreparedQueryHKT extends PreparedQueryHKTBase,
> extends QueryPromise<ClickHouseQueryResultKind<TQueryResult, never>>, SQLWrapper {
	readonly _: {
		readonly dialect: 'clickhouse';
		readonly table: TTable;
		readonly queryResult: TQueryResult;
		readonly preparedQueryHKT: TPreparedQueryHKT;
		readonly result: ClickHouseQueryResultKind<TQueryResult, never>;
	};
}

export class ClickHouseInsertBase<
	TTable extends ClickHouseTable,
	TQueryResult extends ClickHouseQueryResultHKT,
	TPreparedQueryHKT extends PreparedQueryHKTBase,
> extends QueryPromise<ClickHouseQueryResultKind<TQueryResult, never>> implements SQLWrapper {
	static override readonly [entityKind]: string = 'ClickHouseInsert';

	declare protected $table: TTable;

	declare readonly _: {
		readonly dialect: 'clickhouse';
		readonly table: TTable;
		readonly queryResult: TQueryResult;
		readonly preparedQueryHKT: TPreparedQueryHKT;
		readonly result: ClickHouseQueryResultKind<TQueryResult, never>;
	};

	private config: ClickHouseInsertConfig<TTable>;
	protected cacheConfig?: WithCacheConfig;

	constructor(
		table: TTable,
		values: ClickHouseInsertConfig['values'],
		private session: ClickHouseSession,
		private dialect: ClickHouseDialect,
		select?: boolean,
	) {
		super();
		this.config = { table, values: values as any, select };
	}

	/** @internal */
	getSQL(): SQL {
		return this.dialect.buildInsertQuery(this.config);
	}

	toSQL(): Query {
		const { typings: _typings, ...rest } = this.dialect.sqlToQuery(this.getSQL());
		return rest;
	}

	prepare(): ClickHouseInsertPrepare<this> {
		return this.session.prepareQuery(
			this.dialect.sqlToQuery(this.getSQL()),
			undefined,
			undefined,
			{ type: 'insert', tables: extractUsedTable(this.config.table) },
			this.cacheConfig,
			this.getInsertValues(),
		) as ClickHouseInsertPrepare<this>;
	}

	private getInsertValues(): ClickHouseInsertValues | undefined {
		if (this.config.select === true || !Array.isArray(this.config.values)) {
			return undefined;
		}

		const tableName = getTableName(this.config.table);
		const columns = this.config.table[Table.Symbol.Columns];
		const values: Record<string, unknown>[] = [];

		for (const row of this.config.values) {
			const rowValues: Record<string, unknown> = {};

			for (const [key, value] of Object.entries(row)) {
				if (!is(value, Param)) {
					return undefined;
				}
				if (value.value === undefined) {
					continue;
				}
				if (typeof value.value === 'bigint' || value.value instanceof Date) {
					return undefined;
				}
				rowValues[key] = value.encoder.mapToDriverValue(value.value);
			}

			for (const [key, column] of Object.entries(columns)) {
				if (rowValues[key] === undefined && column.defaultFn !== undefined) {
					const defaultValue = column.defaultFn();
					if (is(defaultValue, SQL) || typeof defaultValue === 'bigint' || defaultValue instanceof Date) {
						return undefined;
					}
					rowValues[key] = column.mapToDriverValue(defaultValue);
				}
			}

			values.push(rowValues);
		}

		return { table: tableName, values };
	}

	override execute: ReturnType<this['prepare']>['execute'] = (placeholderValues) => {
		return this.prepare().execute(placeholderValues);
	};

	private createIterator = (): ReturnType<this['prepare']>['iterator'] => {
		const self = this;
		return async function*(placeholderValues) {
			yield* self.prepare().iterator(placeholderValues);
		};
	};

	iterator = this.createIterator();

	$dynamic(): this {
		return this;
	}
}
