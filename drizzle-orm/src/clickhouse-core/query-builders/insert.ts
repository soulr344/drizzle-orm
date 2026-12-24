import { entityKind, is } from '~/entity.ts';
import type { TypedQueryBuilder } from '~/query-builders/query-builder.ts';
import { QueryPromise } from '~/query-promise.ts';
import type { Placeholder, Query, SQLWrapper } from '~/sql/sql.ts';
import type { Subquery } from '~/subquery.ts';
import { Param, SQL } from '~/sql/sql.ts';
import { Table } from '~/table.ts';
import { getTableName, type InferInsertModel } from '~/table.ts';
import { haveSameKeys } from '~/utils.ts';
import type { AnyClickHouseColumn, ClickHouseColumn } from '../columns/common.ts';
import type { ClickHouseDialect } from '../dialect.ts';
import type {
	ClickHouseAsyncPreparedQuery,
	ClickHouseInsertValues,
	ClickHousePreparedQueryConfig,
	ClickHouseQueryResultHKT,
	ClickHouseQueryResultKind,
	ClickHouseSession,
} from '../session.ts';
import type { ClickHouseTable } from '../table.ts';
import { QueryBuilder } from './query-builder.ts';

export interface ClickHouseInsertConfig<TTable extends ClickHouseTable = ClickHouseTable> {
	table: TTable;
	values: Record<string, Param | SQL>[] | ClickHouseInsertSelectQueryBuilder<TTable> | SQL;
	select?: boolean;
	withList?: Subquery[];
}

export type ClickHouseInsertValue<TTable extends ClickHouseTable> =
	& {
		[Key in keyof InferInsertModel<TTable>]: InferInsertModel<TTable>[Key] | SQL | Placeholder;
	}
	& {};

export type ClickHouseInsertSelectQueryBuilder<TTable extends ClickHouseTable> = TypedQueryBuilder<
	{ [K in keyof InferInsertModel<TTable>]: AnyClickHouseColumn | SQL | SQL.Aliased | InferInsertModel<TTable>[K] }
>;

export class ClickHouseInsertBuilder<
	TTable extends ClickHouseTable,
	TQueryResult extends ClickHouseQueryResultHKT,
> {
	static readonly [entityKind]: string = 'ClickHouseInsertBuilder';

	constructor(
		private table: TTable,
		private session: ClickHouseSession,
		private dialect: ClickHouseDialect,
		private withList?: Subquery[],
	) {}

	values(value: ClickHouseInsertValue<TTable>): ClickHouseInsert<TTable, TQueryResult>;
	values(values: ClickHouseInsertValue<TTable>[]): ClickHouseInsert<TTable, TQueryResult>;
	values(
		values: ClickHouseInsertValue<TTable> | ClickHouseInsertValue<TTable>[],
	): ClickHouseInsert<TTable, TQueryResult> {
		values = Array.isArray(values) ? values : [values];
		if (values.length === 0) {
			throw new Error('values() must be called with at least one value');
		}
		const mappedValues = values.map((entry) => {
			const result: Record<string, Param | SQL> = {};
			const cols = this.table[Table.Symbol.Columns];
			for (const colKey of Object.keys(entry)) {
				const colValue = entry[colKey as keyof typeof entry];
				result[colKey] = is(colValue, SQL) ? colValue : new Param(colValue as any, cols[colKey] as ClickHouseColumn);
			}
			return result;
		});

		return new ClickHouseInsert(this.table, mappedValues, this.session, this.dialect, false, this.withList);
	}

	select(
		selectQuery: (qb: QueryBuilder) => ClickHouseInsertSelectQueryBuilder<TTable>,
	): ClickHouseInsert<TTable, TQueryResult>;
	select(selectQuery: (qb: QueryBuilder) => SQL): ClickHouseInsert<TTable, TQueryResult>;
	select(selectQuery: SQL): ClickHouseInsert<TTable, TQueryResult>;
	select(selectQuery: ClickHouseInsertSelectQueryBuilder<TTable>): ClickHouseInsert<TTable, TQueryResult>;
	select(
		selectQuery:
			| SQL
			| ClickHouseInsertSelectQueryBuilder<TTable>
			| ((qb: QueryBuilder) => ClickHouseInsertSelectQueryBuilder<TTable> | SQL),
	): ClickHouseInsert<TTable, TQueryResult> {
		const select = typeof selectQuery === 'function' ? selectQuery(new QueryBuilder()) : selectQuery;

		if (!is(select, SQL) && !haveSameKeys(this.table[Table.Symbol.Columns], select._.selectedFields)) {
			throw new Error(
				'Insert select error: selected fields are not the same or are in a different order compared to the table definition',
			);
		}

		return new ClickHouseInsert(this.table, select as any, this.session, this.dialect, true, this.withList);
	}
}

export type ClickHouseInsertPrepare<TQueryResult extends ClickHouseQueryResultHKT> = ClickHouseAsyncPreparedQuery<
	ClickHousePreparedQueryConfig & {
		execute: ClickHouseQueryResultKind<TQueryResult, never>;
		iterator: never;
	}
>;

export class ClickHouseInsert<
	TTable extends ClickHouseTable,
	TQueryResult extends ClickHouseQueryResultHKT,
> extends QueryPromise<ClickHouseQueryResultKind<TQueryResult, never>> implements SQLWrapper {
	static override readonly [entityKind]: string = 'ClickHouseInsert';

	declare protected $table: TTable;

	declare readonly _: {
		readonly dialect: 'clickhouse';
		readonly table: TTable;
		readonly queryResult: TQueryResult;
		readonly result: ClickHouseQueryResultKind<TQueryResult, never>;
	};

	private config: ClickHouseInsertConfig<TTable>;

	constructor(
		table: TTable,
		values: ClickHouseInsertConfig['values'],
		private session: ClickHouseSession,
		private dialect: ClickHouseDialect,
		select?: boolean,
		withList?: Subquery[],
	) {
		super();
		this.config = { table, values: values as any, select, withList };
	}

	/** @internal */
	getSQL(): SQL {
		return this.dialect.buildInsertQuery(this.config).sql;
	}

	toSQL(): Query {
		return this.dialect.sqlToQuery(this.getSQL());
	}

	_prepare(): ClickHouseInsertPrepare<TQueryResult> {
		return this.session.prepareQuery(
			this.dialect.sqlToQuery(this.getSQL()),
			'raw',
			undefined,
			this.getInsertValues(),
		) as ClickHouseInsertPrepare<TQueryResult>;
	}

	prepare(): ClickHouseInsertPrepare<TQueryResult> {
		return this._prepare();
	}

	private getInsertValues(): ClickHouseInsertValues | undefined {
		if (this.config.select === true || !Array.isArray(this.config.values)) {
			return undefined;
		}

		const table = this.config.table;
		const schema = table[Table.Symbol.Schema];
		const tableName = schema ? `${schema}.${getTableName(table)}` : getTableName(table);
		const columns = table[Table.Symbol.Columns];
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

	override execute(placeholderValues?: Record<string, unknown>): Promise<ClickHouseQueryResultKind<TQueryResult, never>> {
		return this._prepare().execute(placeholderValues);
	}

	async *iterator(placeholderValues?: Record<string, unknown>): AsyncGenerator<never> {
		yield* this._prepare().iterator(placeholderValues);
	}

	$dynamic(): this {
		return this;
	}
}
