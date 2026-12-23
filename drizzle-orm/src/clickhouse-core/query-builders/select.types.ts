import type { ClickHouseColumn } from '../columns/index.ts';
import type { ClickHouseTable } from '../table.ts';
import type { ClickHouseViewBase } from '../view-base.ts';
import type {
	SelectedFields as SelectedFieldsBase,
	SelectedFieldsFlat as SelectedFieldsFlatBase,
	SelectedFieldsOrdered as SelectedFieldsOrderedBase,
} from '~/operations.ts';
import type { Placeholder, SQL } from '~/sql/sql.ts';
import type { Subquery } from '~/subquery.ts';

export type ClickHouseJoinType = 'inner' | 'left' | 'right' | 'full' | 'cross';

export interface ClickHouseSelectJoinConfig {
	on: SQL | undefined;
	table: ClickHouseTable | Subquery | SQL;
	alias: string | undefined;
	joinType: ClickHouseJoinType;
}

export interface ClickHouseSelectConfig {
	fields: Record<string, unknown>;
	fieldsFlat?: SelectedFieldsOrdered;
	where?: SQL;
	having?: SQL;
	table: ClickHouseTable | ClickHouseViewBase | Subquery | SQL;
	joins?: ClickHouseSelectJoinConfig[];
	limit?: number | Placeholder;
	offset?: number | Placeholder;
	orderBy?: (ClickHouseColumn | SQL | SQL.Aliased)[];
	groupBy?: (ClickHouseColumn | SQL | SQL.Aliased)[];
	distinct?: boolean;
}

export type SelectedFieldsFlat = SelectedFieldsFlatBase<ClickHouseColumn>;

export type SelectedFields = SelectedFieldsBase<ClickHouseColumn, ClickHouseTable>;

export type SelectedFieldsOrdered = SelectedFieldsOrderedBase<ClickHouseColumn>;
