import { DrizzleError } from '~/errors.ts';
import { entityKind } from '~/entity.ts';
import type { SQLWrapper } from '~/sql/sql.ts';
import { sql } from '~/sql/sql.ts';
import type { ClickHouseDialect } from './dialect.ts';
import { ClickHouseCountBuilder } from './query-builders/count.ts';
import { ClickHouseDeleteBase } from './query-builders/delete.ts';
import { ClickHouseInsertBuilder } from './query-builders/insert.ts';
import { ClickHouseSelectBuilder } from './query-builders/select.ts';
import type { SelectedFields } from './query-builders/select.types.ts';
import { ClickHouseUpdateBuilder } from './query-builders/update.ts';
import type {
	ClickHouseQueryResultHKT,
	ClickHouseSession,
	PreparedQueryHKTBase,
} from './session.ts';
import type { ClickHouseTable } from './table.ts';

export class ClickHouseDatabase<
	TQueryResult extends ClickHouseQueryResultHKT,
	TPreparedQueryHKT extends PreparedQueryHKTBase,
> {
	static readonly [entityKind]: string = 'ClickHouseDatabase';

	constructor(
		/** @internal */
		readonly dialect: ClickHouseDialect,
		/** @internal */
		readonly session: ClickHouseSession<any, any, any, any>,
	) {}

	/**
	 * Creates a select query.
	 *
	 * See docs: {@link https://orm.drizzle.team/docs/select}
	 */
	select(): ClickHouseSelectBuilder<undefined, TPreparedQueryHKT>;
	select<TSelection extends SelectedFields>(
		fields: TSelection,
	): ClickHouseSelectBuilder<TSelection, TPreparedQueryHKT>;
	select(fields?: SelectedFields): ClickHouseSelectBuilder<SelectedFields | undefined, TPreparedQueryHKT> {
		return new ClickHouseSelectBuilder({ fields: fields ?? undefined, session: this.session, dialect: this.dialect });
	}

	selectDistinct(): ClickHouseSelectBuilder<undefined, TPreparedQueryHKT>;
	selectDistinct<TSelection extends SelectedFields>(
		fields: TSelection,
	): ClickHouseSelectBuilder<TSelection, TPreparedQueryHKT>;
	selectDistinct(fields?: SelectedFields): ClickHouseSelectBuilder<SelectedFields | undefined, TPreparedQueryHKT> {
		return new ClickHouseSelectBuilder({
			fields: fields ?? undefined,
			session: this.session,
			dialect: this.dialect,
			distinct: true,
		});
	}

	$count(source: ClickHouseTable | SQLWrapper, filters?: SQLWrapper) {
		return new ClickHouseCountBuilder({
			source,
			filters: filters as any,
			session: this.session,
		});
	}

	update<TTable extends ClickHouseTable>(table: TTable): ClickHouseUpdateBuilder<TTable, TQueryResult, TPreparedQueryHKT> {
		return new ClickHouseUpdateBuilder(table, this.session, this.dialect);
	}

	insert<TTable extends ClickHouseTable>(table: TTable): ClickHouseInsertBuilder<TTable, TQueryResult, TPreparedQueryHKT> {
		return new ClickHouseInsertBuilder(table, this.session, this.dialect);
	}

	delete<TTable extends ClickHouseTable>(table: TTable): ClickHouseDeleteBase<TTable, TQueryResult, TPreparedQueryHKT> {
		return new ClickHouseDeleteBase(table, this.session, this.dialect);
	}

	execute<T = unknown>(query: SQLWrapper | string): Promise<T> {
		return this.session.execute(typeof query === 'string' ? sql.raw(query) : query.getSQL());
	}

	transaction<T>(
		_transaction: (tx: ClickHouseDatabase<TQueryResult, TPreparedQueryHKT>) => Promise<T>,
	): Promise<T> {
		return Promise.reject(new DrizzleError({ message: 'ClickHouse does not support transactions' }));
	}
}
