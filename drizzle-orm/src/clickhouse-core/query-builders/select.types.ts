import type {
	SelectedFields as SelectedFieldsBase,
	SelectedFieldsFlat as SelectedFieldsFlatBase,
	SelectedFieldsOrdered as SelectedFieldsOrderedBase,
	SelectedFieldsReturning as SelectedFieldsReturningBase,
	SelectedFieldsReturningNested as SelectedFieldsReturningNestedBase,
} from '~/operations.ts';
import type { ClickHouseColumn } from '~/clickhouse-core/columns/index.ts';
import type { ClickHouseTable, ClickHouseTableWithColumns } from '~/clickhouse-core/table.ts';
import type { ClickHouseViewBase } from '~/clickhouse-core/view-base.ts';
import type { ClickHouseView, ClickHouseViewWithSelection } from '~/clickhouse-core/view.ts';
import type { TypedQueryBuilder } from '~/query-builders/query-builder.ts';
import type { QueryRuntimeHKT } from '~/query-builders/runtime.ts';
import type {
	AppendToNullabilityMap,
	AppendToResult,
	BuildSubquerySelection,
	GetSelectTableName,
	JoinNullability,
	JoinType,
	MapColumnsToTableAlias,
	MapSelectionToAlias,
	SelectMode,
	SelectResult,
	SetOperator,
} from '~/query-builders/select.types.ts';
import type { ColumnsSelection, Placeholder, SQL, SQLWrapper } from '~/sql/sql.ts';
import type { Subquery } from '~/subquery.ts';
import type { Table, UpdateTableConfig } from '~/table.ts';
import type { Assume, DrizzleTypeError, Equal, ValidateShape, ValueOrArray } from '~/utils.ts';
import type { UpdateViewConfig, View } from '~/view.ts';
import type { ClickHouseSelectBase } from './select.ts';

export interface ClickHouseSelectJoinConfig {
	on: SQL | undefined;
	table: ClickHouseTable | Subquery | ClickHouseViewBase | SQL;
	alias: string | undefined;
	joinType: JoinType;
	lateral?: boolean;
}

export type BuildAliasTable<TTable extends ClickHouseTable | View, TAlias extends string> = TTable extends Table
	? ClickHouseTableWithColumns<
		UpdateTableConfig<TTable['_'], {
			name: TAlias;
			columns: MapColumnsToTableAlias<TTable['_']['columns'], TAlias, 'clickhouse'>;
			isAlias: true;
		}>
	>
	: TTable extends View ? ClickHouseViewWithSelection<
			UpdateViewConfig<TTable['_'], {
				name: TAlias;
				selectedFields: MapSelectionToAlias<TTable['_']['selectedFields'], TAlias, 'clickhouse'>;
				isAlias: true;
			}>
		>
	: never;

export interface ClickHouseSelectConfig {
	withList?: Subquery[];
	// Either fields or fieldsFlat must be defined
	fields: Record<string, unknown>;
	fieldsFlat?: SelectedFieldsOrdered;
	where?: SQL;
	having?: SQL;
	table: ClickHouseTable | Subquery | ClickHouseViewBase | SQL;
	limit?: number | Placeholder;
	offset?: number | Placeholder;
	joins?: ClickHouseSelectJoinConfig[];
	orderBy?: (ClickHouseColumn | SQL | SQL.Aliased)[];
	groupBy?: (ClickHouseColumn | SQL | SQL.Aliased)[];
	distinct?: boolean | {
		on: (ClickHouseColumn | SQLWrapper)[];
	};
	setOperators: {
		rightSelect: TypedQueryBuilder<any, any>;
		type: SetOperator;
		isAll: boolean;
		orderBy?: (ClickHouseColumn | SQL | SQL.Aliased)[];
		limit?: number | Placeholder;
		offset?: number | Placeholder;
	}[];
	setFieldsFlat?: SelectedFieldsOrdered;
	shape?: any;
	mapper?: (raw: any) => any;
	comment?: SQL;
}

export type TableLikeHasEmptySelection<T extends ClickHouseTable | Subquery | ClickHouseViewBase | SQL> = T extends Subquery
	? Equal<T['_']['selectedFields'], {}> extends true ? true : false
	: false;

export type CheckTableLikeSelection<T extends ClickHouseTable | Subquery | ClickHouseViewBase | SQL> =
	TableLikeHasEmptySelection<T> extends true ?
			| DrizzleTypeError<
				"Cannot reference a data-modifying statement subquery if it doesn't contain a `returning` clause"
			>
			| ClickHouseTable
			| ClickHouseViewBase
			| SQL
		: T;

export type ClickHouseSelectJoin<
	T extends AnyClickHouseSelectQueryBuilder,
	TDynamic extends boolean,
	TJoinType extends JoinType,
	TJoinedTable extends ClickHouseTable | Subquery | ClickHouseViewBase | SQL,
	TJoinedName extends GetSelectTableName<TJoinedTable> = GetSelectTableName<TJoinedTable>,
> = T extends any ? ClickHouseSelectWithout<
		ClickHouseSelectKind<
			T['_']['hkt'],
			T['_']['tableName'],
			AppendToResult<
				T['_']['tableName'],
				T['_']['selection'],
				TJoinedName,
				TJoinedTable extends Table ? TJoinedTable['_']['columns']
					: TJoinedTable extends Subquery | View ? TJoinedTable['_']['selectedFields']
					: never,
				T['_']['selectMode']
			>,
			T['_']['selectMode'] extends 'partial' ? T['_']['selectMode'] : 'multiple',
			AppendToNullabilityMap<T['_']['nullabilityMap'], TJoinedName, TJoinType>,
			T['_']['dynamic'],
			T['_']['excludedMethods']
		>,
		TDynamic,
		T['_']['excludedMethods']
	>
	: never;

export type ClickHouseSelectJoinFn<
	T extends AnyClickHouseSelectQueryBuilder,
	TDynamic extends boolean,
	TJoinType extends JoinType,
	TIsLateral extends boolean,
> = <
	TJoinedTable extends (TIsLateral extends true ? Subquery | SQL : ClickHouseTable | Subquery | ClickHouseViewBase | SQL),
	TJoinedName extends GetSelectTableName<TJoinedTable> = GetSelectTableName<TJoinedTable>,
>(
	table: CheckTableLikeSelection<TJoinedTable>,
	on: ((aliases: T['_']['selection']) => SQL | undefined) | SQL | undefined,
) => ClickHouseSelectJoin<T, TDynamic, TJoinType, TJoinedTable, TJoinedName>;

export type ClickHouseSelectCrossJoinFn<
	T extends AnyClickHouseSelectQueryBuilder,
	TDynamic extends boolean,
	TIsLateral extends boolean,
> = <
	TJoinedTable extends (TIsLateral extends true ? Subquery | SQL : ClickHouseTable | Subquery | ClickHouseViewBase | SQL),
	TJoinedName extends GetSelectTableName<TJoinedTable> = GetSelectTableName<TJoinedTable>,
>(
	table: CheckTableLikeSelection<TJoinedTable>,
) => ClickHouseSelectJoin<T, TDynamic, 'cross', TJoinedTable, TJoinedName>;

export type SelectedFieldsFlat = SelectedFieldsFlatBase<ClickHouseColumn>;

export type SelectedFieldsReturning = SelectedFieldsReturningBase<ClickHouseColumn>;

export type SelectedFieldsReturningNested = SelectedFieldsReturningNestedBase<ClickHouseColumn, ClickHouseTable>;

export type SelectedFields = SelectedFieldsBase<ClickHouseColumn, ClickHouseTable>;

export type SelectedFieldsOrdered = SelectedFieldsOrderedBase<ClickHouseColumn>;

export interface ClickHouseSelectHKTBase {
	/** How the builder's runtime wraps its results */
	runtime: QueryRuntimeHKT;
	tableName: string | undefined;
	selection: unknown;
	selectMode: SelectMode;
	nullabilityMap: unknown;
	dynamic: boolean;
	excludedMethods: string;
	result: unknown;
	selectedFields: unknown;
	_type: unknown;
}

export type ClickHouseSelectKind<
	T extends ClickHouseSelectHKTBase,
	TTableName extends string | undefined,
	TSelection extends ColumnsSelection,
	TSelectMode extends SelectMode,
	TNullabilityMap extends Record<string, JoinNullability>,
	TDynamic extends boolean,
	TExcludedMethods extends string,
	TResult = SelectResult<TSelection, TSelectMode, TNullabilityMap>[],
	TSelectedFields = BuildSubquerySelection<TSelection, TNullabilityMap>,
> = (T & {
	tableName: TTableName;
	selection: TSelection;
	selectMode: TSelectMode;
	nullabilityMap: TNullabilityMap;
	dynamic: TDynamic;
	excludedMethods: TExcludedMethods;
	result: TResult;
	selectedFields: TSelectedFields;
})['_type'];

export interface ClickHouseSelectQueryBuilderHKT extends ClickHouseSelectHKTBase {
	/** Any runtime: `QueryBuilder` selects aren't run, and the generic select types (`ClickHouseSelect`) take both runtimes' */
	runtime: QueryRuntimeHKT;
	_type: ClickHouseSelectBase<
		ClickHouseSelectQueryBuilderHKT,
		this['tableName'],
		Assume<this['selection'], ColumnsSelection>,
		this['selectMode'],
		Assume<this['nullabilityMap'], Record<string, JoinNullability>>,
		this['dynamic'],
		this['excludedMethods'],
		Assume<this['result'], any[]>,
		Assume<this['selectedFields'], ColumnsSelection>
	>;
}

export type ClickHouseSetOperatorExcludedMethods =
	| 'leftJoin'
	| 'rightJoin'
	| 'innerJoin'
	| 'fullJoin'
	| 'where'
	| 'having'
	| 'groupBy';

export type ClickHouseSelectWithout<
	T extends AnyClickHouseSelectQueryBuilder,
	TDynamic extends boolean,
	K extends keyof T & string,
	TResetExcluded extends boolean = false,
> = TDynamic extends true ? T : Omit<
	ClickHouseSelectKind<
		T['_']['hkt'],
		T['_']['tableName'],
		T['_']['selection'],
		T['_']['selectMode'],
		T['_']['nullabilityMap'],
		TDynamic,
		TResetExcluded extends true ? K : T['_']['excludedMethods'] | K,
		T['_']['result'],
		T['_']['selectedFields']
	>,
	TResetExcluded extends true ? K : T['_']['excludedMethods'] | K
>;

export type ClickHouseSelectDynamic<T extends AnyClickHouseSelectQueryBuilder> = ClickHouseSelectKind<
	T['_']['hkt'],
	T['_']['tableName'],
	T['_']['selection'],
	T['_']['selectMode'],
	T['_']['nullabilityMap'],
	true,
	never,
	T['_']['result'],
	T['_']['selectedFields']
>;

export type AnyClickHouseSelectQueryBuilder = ClickHouseSelectBase<any, any, any, any, any, any, any, any, any>;

export type AnyClickHouseSetOperatorInterface = ClickHouseSetOperatorInterface<any, any, any, any, any, any, any, any>;

export interface ClickHouseSetOperatorInterface<
	THKT extends ClickHouseSelectHKTBase,
	TTableName extends string | undefined,
	TSelection extends ColumnsSelection,
	TSelectMode extends SelectMode,
	TNullabilityMap extends Record<string, JoinNullability> = TTableName extends string ? Record<TTableName, 'not-null'>
		: {},
	TDynamic extends boolean = false,
	TExcludedMethods extends string = never,
	TResult extends any[] = SelectResult<TSelection, TSelectMode, TNullabilityMap>[],
	TSelectedFields extends ColumnsSelection = BuildSubquerySelection<TSelection, TNullabilityMap>,
> {
	_: {
		readonly hkt: THKT;
		readonly tableName: TTableName;
		readonly selection: TSelection;
		readonly selectMode: TSelectMode;
		readonly nullabilityMap: TNullabilityMap;
		readonly dynamic: TDynamic;
		readonly excludedMethods: TExcludedMethods;
		readonly result: TResult;
		readonly selectedFields: TSelectedFields;
	};
}

export type ClickHouseSetOperatorWithResult<TResult extends any[]> = ClickHouseSetOperatorInterface<
	ClickHouseSelectQueryBuilderHKT,
	any,
	any,
	any,
	any,
	any,
	any,
	TResult,
	any
>;

export type ClickHouseSetOperator<
	TTableName extends string | undefined = string | undefined,
	TSelection extends ColumnsSelection = Record<string, any>,
	TSelectMode extends SelectMode = SelectMode,
	TNullabilityMap extends Record<string, JoinNullability> = Record<string, JoinNullability>,
> = ClickHouseSelectBase<
	ClickHouseSelectQueryBuilderHKT,
	TTableName,
	TSelection,
	TSelectMode,
	TNullabilityMap,
	true,
	ClickHouseSetOperatorExcludedMethods
>;

export type SetOperatorRightSelect<
	TValue extends ClickHouseSetOperatorWithResult<TResult>,
	TResult extends any[],
> = TValue extends ClickHouseSetOperatorInterface<any, any, any, any, any, any, any, infer TValueResult, any> ? ValidateShape<
		TValueResult[number],
		TResult[number],
		TypedQueryBuilder<any, TValueResult>
	>
	: TValue;

export type SetOperatorRestSelect<
	TValue extends readonly ClickHouseSetOperatorWithResult<TResult>[],
	TResult extends any[],
> = TValue extends [infer First, ...infer Rest]
	? First extends ClickHouseSetOperatorInterface<any, any, any, any, any, any, any, infer TValueResult, any>
		? Rest extends AnyClickHouseSetOperatorInterface[] ? [
				ValidateShape<TValueResult[number], TResult[number], TypedQueryBuilder<any, TValueResult>>,
				...SetOperatorRestSelect<Rest, TResult>,
			]
		: ValidateShape<TValueResult[number], TResult[number], TypedQueryBuilder<any, TValueResult>[]>
	: never
	: TValue;

export type ClickHouseCreateSetOperatorFn = <
	THKT extends ClickHouseSelectHKTBase,
	TTableName extends string | undefined,
	TSelection extends ColumnsSelection,
	TSelectMode extends SelectMode,
	TValue extends ClickHouseSetOperatorWithResult<TResult>,
	TRest extends ClickHouseSetOperatorWithResult<TResult>[],
	TNullabilityMap extends Record<string, JoinNullability> = TTableName extends string ? Record<TTableName, 'not-null'>
		: {},
	TDynamic extends boolean = false,
	TExcludedMethods extends string = never,
	TResult extends any[] = SelectResult<TSelection, TSelectMode, TNullabilityMap>[],
	TSelectedFields extends ColumnsSelection = BuildSubquerySelection<TSelection, TNullabilityMap>,
>(
	leftSelect: ClickHouseSetOperatorInterface<
		THKT,
		TTableName,
		TSelection,
		TSelectMode,
		TNullabilityMap,
		TDynamic,
		TExcludedMethods,
		TResult,
		TSelectedFields
	>,
	rightSelect: SetOperatorRightSelect<TValue, TResult>,
	...restSelects: SetOperatorRestSelect<TRest, TResult>
) => ClickHouseSelectWithout<
	ClickHouseSelectBase<
		THKT,
		TTableName,
		TSelection,
		TSelectMode,
		TNullabilityMap,
		TDynamic,
		TExcludedMethods,
		TResult,
		TSelectedFields
	>,
	false,
	ClickHouseSetOperatorExcludedMethods,
	true
>;

export type GetClickHouseSetOperators = {
	union: ClickHouseCreateSetOperatorFn;
	intersect: ClickHouseCreateSetOperatorFn;
	except: ClickHouseCreateSetOperatorFn;
	unionAll: ClickHouseCreateSetOperatorFn;
	intersectAll: ClickHouseCreateSetOperatorFn;
	exceptAll: ClickHouseCreateSetOperatorFn;
};
