import { entityKind, is } from '~/entity.ts';
import { DrizzleError } from '~/errors.ts';
import type { TypedQueryBuilder } from '~/query-builders/query-builder.ts';
import type { AnyRelations, EmptyRelations, TableRelationalConfig } from '~/relations.ts';
import { SelectionProxyHandler } from '~/selection-proxy.ts';
import type { SQL, SQLWrapper } from '~/sql/sql.ts';
import { sql } from '~/sql/sql.ts';
import type { ColumnsSelection } from '~/sql/sql.ts';
import { WithSubquery } from '~/subquery.ts';
import type { ClickHouseDialect } from './dialect.ts';
import { ClickHouseCountBuilder } from './query-builders/count.ts';
import { ClickHouseRelationalQueryBuilder } from './relational-query.ts';
import { ClickHouseDeleteBase } from './query-builders/delete.ts';
import { ClickHouseInsertBuilder } from './query-builders/insert.ts';
import { QueryBuilder } from './query-builders/query-builder.ts';
import { ClickHouseSelectBuilder } from './query-builders/select.ts';
import type { SelectedFields } from './query-builders/select.types.ts';
import { ClickHouseUpdateBuilder } from './query-builders/update.ts';
import type { ClickHouseQueryResultHKT, ClickHouseSession } from './session.ts';
import type { WithBuilder } from './subquery.ts';
import type { ClickHouseTable } from './table.ts';
import type { ClickHouseViewBase } from './view-base.ts';

export class ClickHouseDatabase<
	TQueryResult extends ClickHouseQueryResultHKT,
	TRelations extends AnyRelations = EmptyRelations,
> {
	static readonly [entityKind]: string = 'ClickHouseDatabase';

	query: {
		[K in keyof TRelations]: ClickHouseRelationalQueryBuilder<
			TRelations,
			TRelations[K]
		>;
	};

	constructor(
		/** @internal */
		readonly dialect: ClickHouseDialect,
		/** @internal */
		readonly session: ClickHouseSession,
		readonly relations: TRelations = {} as TRelations,
	) {
		const query: Record<string, unknown> = {};
		for (const [tableName, relation] of Object.entries(relations as AnyRelations)) {
			query[tableName] = new ClickHouseRelationalQueryBuilder(
				relations as AnyRelations,
				relation.table as any,
				relation,
				this.dialect,
				this.session,
			);
		}
		this.query = query as any;
	}

	select(): ClickHouseSelectBuilder<undefined>;
	select<TSelection extends SelectedFields>(
		fields: TSelection,
	): ClickHouseSelectBuilder<TSelection>;
	select(fields?: SelectedFields): ClickHouseSelectBuilder<SelectedFields | undefined> {
		return new ClickHouseSelectBuilder({ fields: fields ?? undefined, session: this.session, dialect: this.dialect });
	}

	selectDistinct(): ClickHouseSelectBuilder<undefined>;
	selectDistinct<TSelection extends SelectedFields>(
		fields: TSelection,
	): ClickHouseSelectBuilder<TSelection>;
	selectDistinct(fields?: SelectedFields): ClickHouseSelectBuilder<SelectedFields | undefined> {
		return new ClickHouseSelectBuilder({
			fields: fields ?? undefined,
			session: this.session,
			dialect: this.dialect,
			distinct: true,
		});
	}

	$with: WithBuilder = (alias: string, selection?: ColumnsSelection) => {
		const as = (
			qb:
				| TypedQueryBuilder<ColumnsSelection | undefined>
				| SQL
				| ((qb: QueryBuilder) => TypedQueryBuilder<ColumnsSelection | undefined> | SQL),
		) => {
			if (typeof qb === 'function') {
				qb = qb(new QueryBuilder(this.dialect));
			}

			const sql = qb.getSQL();
			return new Proxy(
				new WithSubquery(
					sql,
					selection ?? ('getSelectedFields' in qb ? qb.getSelectedFields() ?? {} : {}) as SelectedFields,
					alias,
					true,
				),
				new SelectionProxyHandler({ alias, sqlAliasedBehavior: 'alias', sqlBehavior: 'error' }),
			) as any;
		};
		return { as };
	};

	with(...queries: WithSubquery[]) {
		// ClickHouse supports leading WITH only on SELECT and INSERT ... SELECT.
		// ALTER TABLE ... UPDATE and DELETE do not accept leading CTEs, so they are
		// intentionally omitted here.
		return {
			select: (fields?: SelectedFields) => this.buildSelect(fields, undefined, queries),
			selectDistinct: (fields?: SelectedFields) => this.buildSelect(fields, true, queries),
			insert: (table: ClickHouseTable) => this.buildInsert(table, queries),
		};
	}

	$count(source: ClickHouseTable | ClickHouseViewBase | SQLWrapper, filters?: SQLWrapper) {
		return new ClickHouseCountBuilder({
			source,
			filters: filters as any,
			session: this.session,
		});
	}

	update<TTable extends ClickHouseTable>(table: TTable): ClickHouseUpdateBuilder<TTable, TQueryResult> {
		return this.buildUpdate(table, undefined);
	}

	insert<TTable extends ClickHouseTable>(table: TTable): ClickHouseInsertBuilder<TTable, TQueryResult> {
		return this.buildInsert(table, undefined);
	}

	delete<TTable extends ClickHouseTable>(table: TTable): ClickHouseDeleteBase<TTable, TQueryResult> {
		return this.buildDelete(table, undefined);
	}

	private buildSelect(
		fields: SelectedFields | undefined,
		distinct: true | undefined,
		withList: WithSubquery[] | undefined,
	) {
		return new ClickHouseSelectBuilder({
			fields: fields ?? undefined,
			session: this.session,
			dialect: this.dialect,
			withList,
			distinct,
		});
	}

	private buildUpdate<TTable extends ClickHouseTable>(
		table: TTable,
		withList: WithSubquery[] | undefined,
	): ClickHouseUpdateBuilder<TTable, TQueryResult> {
		return new ClickHouseUpdateBuilder(table, this.session, this.dialect, withList);
	}

	private buildInsert<TTable extends ClickHouseTable>(
		table: TTable,
		withList: WithSubquery[] | undefined,
	): ClickHouseInsertBuilder<TTable, TQueryResult> {
		return new ClickHouseInsertBuilder(table, this.session, this.dialect, withList);
	}

	private buildDelete<TTable extends ClickHouseTable>(
		table: TTable,
		withList: WithSubquery[] | undefined,
	): ClickHouseDeleteBase<TTable, TQueryResult> {
		return new ClickHouseDeleteBase(table, this.session, this.dialect, withList);
	}

	execute<T = unknown>(query: SQLWrapper | string): Promise<T> {
		return this.session.execute(typeof query === 'string' ? sql.raw(query) : query.getSQL()) as Promise<T>;
	}

	transaction<T>(
		_transaction: (tx: ClickHouseDatabase<TQueryResult>) => Promise<T>,
	): Promise<T> {
		return Promise.reject(new DrizzleError({ message: 'ClickHouse does not support transactions' }));
	}
}
