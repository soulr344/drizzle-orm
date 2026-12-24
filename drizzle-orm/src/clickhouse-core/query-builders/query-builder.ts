import { entityKind, is } from '~/entity.ts';
import type { TypedQueryBuilder } from '~/query-builders/query-builder.ts';
import { SelectionProxyHandler } from '~/selection-proxy.ts';
import type { ColumnsSelection, SQL } from '~/sql/sql.ts';
import { WithSubquery } from '~/subquery.ts';
import type { WithBuilder } from '../subquery.ts';
import { ClickHouseDialect } from '../dialect.ts';
import { ClickHouseSelectBuilder } from './select.ts';
import type { SelectedFields } from './select.types.ts';

export class QueryBuilder {
	static readonly [entityKind]: string = 'ClickHouseQueryBuilder';
	static [Symbol.hasInstance](value: unknown): boolean {
		return is(value, this);
	}

	private dialect: ClickHouseDialect | undefined;

	constructor(dialect?: ClickHouseDialect) {
		this.dialect = is(dialect, ClickHouseDialect) ? dialect : undefined;
	}

	$with: WithBuilder = (alias: string, selection?: ColumnsSelection) => {
		const queryBuilder = this;
		const as = (
			qb:
				| TypedQueryBuilder<ColumnsSelection | undefined>
				| SQL
				| ((qb: QueryBuilder) => TypedQueryBuilder<ColumnsSelection | undefined> | SQL),
		) => {
			if (typeof qb === 'function') {
				qb = qb(queryBuilder);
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
		const self = this;

		function select(): ClickHouseSelectBuilder<undefined>;
		function select<TSelection extends SelectedFields>(fields: TSelection): ClickHouseSelectBuilder<TSelection>;
		function select<TSelection extends SelectedFields>(
			fields?: TSelection,
		): ClickHouseSelectBuilder<TSelection | undefined> {
			return new ClickHouseSelectBuilder({
				fields: fields ?? undefined,
				session: undefined,
				dialect: self.getDialect(),
				withList: queries,
			});
		}

		function selectDistinct(): ClickHouseSelectBuilder<undefined>;
		function selectDistinct<TSelection extends SelectedFields>(
			fields: TSelection,
		): ClickHouseSelectBuilder<TSelection>;
		function selectDistinct<TSelection extends SelectedFields>(
			fields?: TSelection,
		): ClickHouseSelectBuilder<TSelection | undefined> {
			return new ClickHouseSelectBuilder({
				fields: fields ?? undefined,
				session: undefined,
				dialect: self.getDialect(),
				distinct: true,
				withList: queries,
			});
		}

		return { select, selectDistinct };
	}

	select(): ClickHouseSelectBuilder<undefined>;
	select<TSelection extends SelectedFields>(fields: TSelection): ClickHouseSelectBuilder<TSelection>;
	select<TSelection extends SelectedFields>(
		fields?: TSelection,
	): ClickHouseSelectBuilder<TSelection | undefined> {
		return new ClickHouseSelectBuilder({ fields: fields ?? undefined, session: undefined, dialect: this.getDialect() });
	}

	selectDistinct(): ClickHouseSelectBuilder<undefined>;
	selectDistinct<TSelection extends SelectedFields>(
		fields: TSelection,
	): ClickHouseSelectBuilder<TSelection>;
	selectDistinct<TSelection extends SelectedFields>(
		fields?: TSelection,
	): ClickHouseSelectBuilder<TSelection | undefined> {
		return new ClickHouseSelectBuilder({
			fields: fields ?? undefined,
			session: undefined,
			dialect: this.getDialect(),
			distinct: true,
		});
	}

	// Lazy load dialect to avoid circular dependency
	private getDialect() {
		if (!this.dialect) {
			this.dialect = new ClickHouseDialect();
		}

		return this.dialect;
	}
}
