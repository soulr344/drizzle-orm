import { entityKind, is } from '~/entity.ts';
import type { ClickHouseDialectConfig } from '../dialect.ts';
import { ClickHouseDialect } from '../dialect.ts';
import { ClickHouseSelectBuilder } from './select.ts';
import type { SelectedFields } from './select.types.ts';

export class QueryBuilder {
	static readonly [entityKind]: string = 'ClickHouseQueryBuilder';

	private dialect: ClickHouseDialect | undefined;
	private dialectConfig: ClickHouseDialectConfig | undefined;

	constructor(dialect?: ClickHouseDialect | ClickHouseDialectConfig) {
		this.dialect = is(dialect, ClickHouseDialect) ? dialect : undefined;
		this.dialectConfig = is(dialect, ClickHouseDialect) ? undefined : dialect;
	}

	select(): ClickHouseSelectBuilder<undefined, never>;
	select<TSelection extends SelectedFields>(fields: TSelection): ClickHouseSelectBuilder<TSelection, never>;
	select<TSelection extends SelectedFields>(
		fields?: TSelection,
	): ClickHouseSelectBuilder<TSelection | undefined, never> {
		return new ClickHouseSelectBuilder({ fields: fields ?? undefined, session: undefined, dialect: this.getDialect() });
	}

	selectDistinct(): ClickHouseSelectBuilder<undefined, never>;
	selectDistinct<TSelection extends SelectedFields>(
		fields: TSelection,
	): ClickHouseSelectBuilder<TSelection, never>;
	selectDistinct<TSelection extends SelectedFields>(
		fields?: TSelection,
	): ClickHouseSelectBuilder<TSelection | undefined, never> {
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
			this.dialect = new ClickHouseDialect(this.dialectConfig);
		}

		return this.dialect;
	}
}
