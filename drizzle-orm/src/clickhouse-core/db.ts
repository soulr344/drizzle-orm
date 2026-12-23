import { entityKind } from '~/entity.ts';
import { DrizzleError } from '~/errors.ts';
import type { SQLWrapper } from '~/sql/sql.ts';
import { sql } from '~/sql/sql.ts';
import type { ClickHouseDialect } from './dialect.ts';
import { ClickHouseCountBuilder } from './query-builders/count.ts';
import { ClickHouseDeleteBase } from './query-builders/delete.ts';
import { ClickHouseInsertBuilder } from './query-builders/insert.ts';
import { ClickHouseSelectBuilder } from './query-builders/select.ts';
import type { SelectedFields } from './query-builders/select.types.ts';
import { ClickHouseUpdateBuilder } from './query-builders/update.ts';
import type { ClickHouseQueryResultHKT, ClickHouseSession } from './session.ts';
import type { ClickHouseTable } from './table.ts';
import type { ClickHouseViewBase } from './view-base.ts';

export class ClickHouseDatabase<
	TQueryResult extends ClickHouseQueryResultHKT,
> {
	static readonly [entityKind]: string = 'ClickHouseDatabase';

	constructor(
		/** @internal */
		readonly dialect: ClickHouseDialect,
		/** @internal */
		readonly session: ClickHouseSession,
	) {}

	/**
	 * Creates a select query.
	 *
	 * See docs: {@link https://orm.drizzle.team/docs/select}
	 */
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

	$count(source: ClickHouseTable | ClickHouseViewBase | SQLWrapper, filters?: SQLWrapper) {
		return new ClickHouseCountBuilder({
			source,
			filters: filters as any,
			session: this.session,
		});
	}

	update<TTable extends ClickHouseTable>(table: TTable): ClickHouseUpdateBuilder<TTable, TQueryResult> {
		return new ClickHouseUpdateBuilder(table, this.session, this.dialect);
	}

	insert<TTable extends ClickHouseTable>(table: TTable): ClickHouseInsertBuilder<TTable, TQueryResult> {
		return new ClickHouseInsertBuilder(table, this.session, this.dialect);
	}

	delete<TTable extends ClickHouseTable>(table: TTable): ClickHouseDeleteBase<TTable, TQueryResult> {
		return new ClickHouseDeleteBase(table, this.session, this.dialect);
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
