import { entityKind, is } from '~/entity.ts';
import { ClickHouseDialect } from '../dialect.ts';
import { ClickHouseSelectBuilder } from './select.ts';
import type { SelectedFields } from './select.types.ts';

export class QueryBuilder {
	static readonly [entityKind]: string = 'ClickHouseQueryBuilder';

	private dialect: ClickHouseDialect | undefined;

	constructor(dialect?: ClickHouseDialect) {
		this.dialect = is(dialect, ClickHouseDialect) ? dialect : undefined;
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
