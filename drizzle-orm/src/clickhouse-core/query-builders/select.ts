import { entityKind, is } from '~/entity.ts';
import type { ClickHouseColumn } from '~/clickhouse-core/columns/index.ts';
import type { ClickHouseDialect } from '~/clickhouse-core/dialect.ts';
import type { ClickHouseBasePreparedQuery, ClickHouseQueryResultHKT, ClickHouseSession } from '~/clickhouse-core/session.ts';
import type { SubqueryWithSelection } from '~/clickhouse-core/subquery.ts';
import { ClickHouseTable } from '~/clickhouse-core/table.ts';
import { TypedQueryBuilder } from '~/query-builders/query-builder.ts';
import type {
	BuildSubquerySelection,
	GetSelectTableName,
	GetSelectTableSelection,
	JoinNullability,
	SelectMode,
	SelectResult,
	SetOperator,
} from '~/query-builders/select.types.ts';
import { SelectionProxyHandler } from '~/selection-proxy.ts';
import type { ColumnsSelection, CommentInput, Placeholder, Query, SQLChunk } from '~/sql/sql.ts';
import { SQL, sql } from '~/sql/sql.ts';
import { Subquery } from '~/subquery.ts';
import { Table } from '~/table.ts';
import type { ValueOrArray } from '~/utils.ts';
import {
	getTableColumns,
	getTableLikeName,
	haveSameKeys,
	orderSelectedFields,
	resolveNullableObjectPaths,
} from '~/utils.ts';
import { ViewBaseConfig } from '~/view-common.ts';
import { View } from '~/view.ts';
import { ClickHouseViewBase } from '../view-base.ts';
import type { ClickHousePreparedQueryConfig } from '../session.ts';
import { ClickHouseAsyncPreparedQuery } from '../session.ts';
import type {
	AnyClickHouseSelectQueryBuilder,
	ClickHouseCreateSetOperatorFn,
	ClickHouseSelectConfig,
	ClickHouseSelectDynamic,
	ClickHouseSelectHKTBase,
	ClickHouseSelectKind,
	ClickHouseSelectQueryBuilderHKT,
	ClickHouseSelectWithout,
	ClickHouseSetOperatorExcludedMethods,
	ClickHouseSetOperatorWithResult,
	GetClickHouseSetOperators,
	SelectedFields,
	SetOperatorRightSelect,
} from './select.types.ts';

export type ClickHouseSelectPrepare<TResult extends any[]> = ClickHouseAsyncPreparedQuery<
	ClickHousePreparedQueryConfig & {
		execute: TResult;
		iterator: TResult[number];
	}
>;

export class ClickHouseSelectBuilder<
	TSelection extends SelectedFields | undefined,
	THKT extends ClickHouseSelectHKTBase = ClickHouseSelectQueryBuilderHKT,
> {
	static readonly [entityKind]: string = 'ClickHouseSelectBuilder';
	static [Symbol.hasInstance](value: unknown): boolean {
		return is(value, this);
	}

	private fields: TSelection;
	private session: ClickHouseSession | undefined;
	private dialect: ClickHouseDialect;
	private withList: Subquery[] = [];
	private distinct: boolean | undefined;

	constructor(config: {
		fields: TSelection;
		session: ClickHouseSession | undefined;
		dialect: ClickHouseDialect;
		withList?: Subquery[];
		distinct?: boolean;
	}) {
		this.fields = config.fields;
		this.session = config.session;
		this.dialect = config.dialect;
		if (config.withList) this.withList = config.withList;
		this.distinct = config.distinct;
	}

	from<TFrom extends ClickHouseTable | Subquery | ClickHouseViewBase | SQL>(
		source: TFrom,
	): ClickHouseSelectKind<
		THKT,
		GetSelectTableName<TFrom>,
		TSelection extends undefined ? GetSelectTableSelection<TFrom> : TSelection,
		TSelection extends undefined ? 'single' : 'partial',
		GetSelectTableName<TFrom> extends string ? Record<GetSelectTableName<TFrom>, 'not-null'> : {},
		false,
		never
	> {
		const isPartialSelect = !!this.fields;

		let fields: SelectedFields;
		if (this.fields) {
			fields = this.fields;
		} else if (is(source, Subquery)) {
			fields = Object.fromEntries(
				Object.keys(source._.selectedFields).map((key) => [
					key,
					source[key as unknown as keyof typeof source] as unknown as SelectedFields[string],
				]),
			);
		} else if (is(source, ClickHouseViewBase)) {
			fields = source[ViewBaseConfig].selectedFields as SelectedFields;
		} else if (is(source, SQL)) {
			fields = {};
		} else {
			fields = getTableColumns<ClickHouseTable>(source as ClickHouseTable);
		}

		return new ClickHouseSelectBase({
			table: source,
			fields,
			isPartialSelect,
			session: this.session,
			dialect: this.dialect,
			withList: this.withList,
			distinct: this.distinct,
		}) as any;
	}
}

export type ClickHouseSelect<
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
	never
>;

export class ClickHouseSelectBase<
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
> extends TypedQueryBuilder<TSelectedFields, TResult> implements Promise<TResult> {
	static override readonly [entityKind]: string = 'ClickHouseSelectQueryBuilder';

	override readonly _: {
		readonly hkt: THKT;
		readonly tableName: TTableName;
		readonly selection: TSelection;
		readonly selectMode: TSelectMode;
		readonly nullabilityMap: TNullabilityMap;
		readonly dynamic: TDynamic;
		readonly excludedMethods: TExcludedMethods;
		readonly result: TResult;
		readonly selectedFields: TSelectedFields;
		readonly config: ClickHouseSelectConfig;
	};

	[Symbol.toStringTag] = 'ClickHouseSelectQueryBuilder';

	protected config: ClickHouseSelectConfig;
	protected joinsNotNullableMap: Record<string, boolean>;
	private tableName: string | undefined;
	private isPartialSelect: boolean;
	readonly session: ClickHouseSession | undefined;
	protected dialect: ClickHouseDialect;

	constructor(
		{ table, fields, isPartialSelect, session, dialect, withList, distinct }: {
			table: ClickHouseSelectConfig['table'];
			fields: ClickHouseSelectConfig['fields'];
			isPartialSelect: boolean;
			session: ClickHouseSession | undefined;
			dialect: ClickHouseDialect;
			withList: Subquery[];
			distinct: boolean | undefined;
		},
	) {
		super();
		this.config = {
			withList,
			table,
			fields: { ...fields },
			distinct,
			setOperators: [],
		};
		this.isPartialSelect = isPartialSelect;
		this.session = session;
		this.dialect = dialect;
		this._ = {
			selectedFields: fields as TSelectedFields,
			config: this.config,
		} as this['_'];
		this.tableName = getTableLikeName(table);
		this.joinsNotNullableMap = typeof this.tableName === 'string' ? { [this.tableName]: true } : {};
	}

	private createJoin<TJoinType extends ClickHouseSelectConfig['joins'] extends (infer J)[] | undefined
		? J extends { joinType: infer JT } ? JT : never
		: never>(
		joinType: TJoinType,
	): <
		TJoinedTable extends ClickHouseTable | Subquery | ClickHouseViewBase | SQL,
		TJoinedName extends GetSelectTableName<TJoinedTable> = GetSelectTableName<TJoinedTable>,
	>(
		table: ClickHouseTable | Subquery | ClickHouseViewBase | SQL,
		on?: ((aliases: TSelection) => SQL | undefined) | SQL | undefined,
	) => any {
		return ((table: ClickHouseTable | Subquery | ClickHouseViewBase | SQL, on?: any) => {
			const baseTableName = this.tableName;
			const tableName = getTableLikeName(table);

			if (typeof tableName === 'string' && this.config.joins?.some((join) => join.alias === tableName)) {
				throw new Error(`Alias "${tableName}" is already used in this query`);
			}

			this.config.fieldsFlat = undefined;
			this.config.setFieldsFlat = undefined;
			this.config.shape = undefined;
			this.config.mapper = undefined;

			if (!this.isPartialSelect) {
				if (Object.keys(this.joinsNotNullableMap).length === 1 && typeof baseTableName === 'string') {
					this.config.fields = {
						[baseTableName]: this.config.fields,
					};
				}
				if (typeof tableName === 'string' && !is(table, SQL)) {
					const selection = is(table, Subquery)
						? table._.selectedFields
						: is(table, View)
						? table[ViewBaseConfig].selectedFields
						: table[Table.Symbol.Columns];
					this.config.fields[tableName] = selection;
				}
			}

			if (typeof on === 'function') {
				on = on(
					new Proxy(
						this.config.fields,
						new SelectionProxyHandler({ sqlAliasedBehavior: 'sql', sqlBehavior: 'sql' }),
					) as TSelection,
				);
			}

			if (!this.config.joins) this.config.joins = [];
			this.config.joins.push({ on, table, joinType, alias: tableName });

			if (typeof tableName === 'string') {
				switch (joinType) {
					case 'left': {
						this.joinsNotNullableMap[tableName] = false;
						break;
					}
					case 'right': {
						this.joinsNotNullableMap = Object.fromEntries(
							Object.entries(this.joinsNotNullableMap).map(([key]) => [key, false]),
						);
						this.joinsNotNullableMap[tableName] = true;
						break;
					}
					case 'full': {
						this.joinsNotNullableMap = Object.fromEntries(
							Object.entries(this.joinsNotNullableMap).map(([key]) => [key, false]),
						);
						this.joinsNotNullableMap[tableName] = false;
						break;
					}
					case 'cross':
					case 'inner': {
						this.joinsNotNullableMap[tableName] = true;
						break;
					}
				}
			}

			return this as any;
		}) as any;
	}

	leftJoin = this.createJoin('left');

	rightJoin = this.createJoin('right');

	innerJoin = this.createJoin('inner');

	fullJoin = this.createJoin('full');

	crossJoin = (table: ClickHouseTable | Subquery | ClickHouseViewBase | SQL) => this.createJoin('cross')(table);

	private createSetOperator(
		type: SetOperator,
		isAll: boolean,
	): <TValue extends ClickHouseSetOperatorWithResult<TResult>>(
		rightSelection:
			| ((setOperators: GetClickHouseSetOperators) => SetOperatorRightSelect<TValue, TResult>)
			| SetOperatorRightSelect<TValue, TResult>,
	) => ClickHouseSelectWithout<
		this,
		TDynamic,
		ClickHouseSetOperatorExcludedMethods,
		true
	> {
		return (rightSelection) => {
			const rightSelect = (typeof rightSelection === 'function'
				? rightSelection(getClickHouseSetOperators())
				: rightSelection) as TypedQueryBuilder<any, TResult>;

			if (!haveSameKeys(this.getSelectedFields(), rightSelect.getSelectedFields())) {
				throw new Error(
					'Set operator error (union / intersect / except): selected fields are not the same or are in a different order',
				);
			}

			this.config.setOperators.push({ type, isAll, rightSelect });
			return this as any;
		};
	}

	union = this.createSetOperator('union', false);

	unionAll = this.createSetOperator('union', true);

	intersect = this.createSetOperator('intersect', false);

	intersectAll = this.createSetOperator('intersect', true);

	except = this.createSetOperator('except', false);

	exceptAll = this.createSetOperator('except', true);

	/** @internal */
	addSetOperators(setOperators: ClickHouseSelectConfig['setOperators']): ClickHouseSelectWithout<
		this,
		TDynamic,
		ClickHouseSetOperatorExcludedMethods,
		true
	> {
		this.config.setOperators.push(...setOperators);
		return this as any;
	}

	where(
		where: ((aliases: this['_']['selection']) => SQL | undefined) | SQL | undefined,
	): ClickHouseSelectWithout<this, TDynamic, 'where'> {
		if (typeof where === 'function') {
			where = where(
				new Proxy(
					this.config.fields,
					new SelectionProxyHandler({ sqlAliasedBehavior: 'sql', sqlBehavior: 'sql' }),
				) as TSelection,
			);
		}
		this.config.where = where;
		return this as any;
	}

	having(
		having: ((aliases: this['_']['selection']) => SQL | undefined) | SQL | undefined,
	): ClickHouseSelectWithout<this, TDynamic, 'having'> {
		if (typeof having === 'function') {
			having = having(
				new Proxy(
					this.config.fields,
					new SelectionProxyHandler({ sqlAliasedBehavior: 'sql', sqlBehavior: 'sql' }),
				) as TSelection,
			);
		}
		this.config.having = having;
		return this as any;
	}

	groupBy(
		builder: (aliases: this['_']['selection']) => ValueOrArray<ClickHouseColumn | SQL | SQL.Aliased>,
	): ClickHouseSelectWithout<this, TDynamic, 'groupBy'>;
	groupBy(...columns: (ClickHouseColumn | SQL | SQL.Aliased)[]): ClickHouseSelectWithout<this, TDynamic, 'groupBy'>;
	groupBy(
		...columns:
			| [(aliases: this['_']['selection']) => ValueOrArray<ClickHouseColumn | SQL | SQL.Aliased>]
			| (ClickHouseColumn | SQL | SQL.Aliased)[]
	): ClickHouseSelectWithout<this, TDynamic, 'groupBy'> {
		if (typeof columns[0] === 'function') {
			const groupBy = columns[0](
				new Proxy(
					this.config.fields,
					new SelectionProxyHandler({ sqlAliasedBehavior: 'alias', sqlBehavior: 'sql' }),
				) as TSelection,
			);
			this.config.groupBy = Array.isArray(groupBy) ? groupBy : [groupBy];
		} else {
			this.config.groupBy = columns as (ClickHouseColumn | SQL | SQL.Aliased)[];
		}
		return this as any;
	}

	orderBy(
		builder: (aliases: this['_']['selection']) => ValueOrArray<ClickHouseColumn | SQL | SQL.Aliased>,
	): ClickHouseSelectWithout<this, TDynamic, 'orderBy'>;
	orderBy(...columns: (ClickHouseColumn | SQL | SQL.Aliased)[]): ClickHouseSelectWithout<this, TDynamic, 'orderBy'>;
	orderBy(
		...columns:
			| [(aliases: this['_']['selection']) => ValueOrArray<ClickHouseColumn | SQL | SQL.Aliased>]
			| (ClickHouseColumn | SQL | SQL.Aliased)[]
	): ClickHouseSelectWithout<this, TDynamic, 'orderBy'> {
		if (typeof columns[0] === 'function') {
			const orderBy = columns[0](
				new Proxy(
					this.config.fields,
					new SelectionProxyHandler({ sqlAliasedBehavior: 'alias', sqlBehavior: 'sql' }),
				) as TSelection,
			);
			const orderByArray = Array.isArray(orderBy) ? orderBy : [orderBy];
			if (this.config.setOperators.length > 0) {
				this.config.setOperators.at(-1)!.orderBy = orderByArray;
			} else {
				this.config.orderBy = orderByArray;
			}
		} else {
			const orderByArray = columns as (ClickHouseColumn | SQL | SQL.Aliased)[];
			if (this.config.setOperators.length > 0) {
				this.config.setOperators.at(-1)!.orderBy = orderByArray;
			} else {
				this.config.orderBy = orderByArray;
			}
		}
		return this as any;
	}

	limit(limit: number | Placeholder): ClickHouseSelectWithout<this, TDynamic, 'limit'> {
		if (this.config.setOperators.length > 0) {
			this.config.setOperators.at(-1)!.limit = limit;
		} else {
			this.config.limit = limit;
		}
		return this as any;
	}

	offset(offset: number | Placeholder): ClickHouseSelectWithout<this, TDynamic, 'offset'> {
		if (this.config.setOperators.length > 0) {
			this.config.setOperators.at(-1)!.offset = offset;
		} else {
			this.config.offset = offset;
		}
		return this as any;
	}

	comment(comment: CommentInput): ClickHouseSelectWithout<this, TDynamic, 'comment'> {
		this.config.comment = sql.comment(comment);
		return this as any;
	}

	getSQL(): SQL {
		this.config.fieldsFlat ??= orderSelectedFields<ClickHouseColumn>(this.config.fields, undefined, this.dialect.codecs);
		return this.dialect.buildSelectQuery(this.config);
	}

	toSQL(): Query {
		return this.dialect.sqlToQuery(this.getSQL());
	}

	as<TAlias extends string>(
		alias: TAlias,
	): SubqueryWithSelection<this['_']['selectedFields'], TAlias> {
		return new Proxy(
			new Subquery(this.getSQL(), this.config.fields, alias),
			new SelectionProxyHandler({ alias, sqlAliasedBehavior: 'alias', sqlBehavior: 'error' }),
		) as SubqueryWithSelection<this['_']['selectedFields'], TAlias>;
	}

	/** @internal */
	override getSelectedFields(): this['_']['selectedFields'] {
		return new Proxy(
			this.config.fields,
			new SelectionProxyHandler({ alias: this.tableName, sqlAliasedBehavior: 'alias', sqlBehavior: 'error' }),
		) as this['_']['selectedFields'];
	}

	$dynamic(): ClickHouseSelectDynamic<this> {
		return this as any;
	}

	_prepare(): ClickHouseSelectPrepare<TResult> {
		if (!this.session) {
			throw new Error('Cannot execute a query on a query builder. Please use a database instance instead.');
		}
		const query = this.dialect.sqlToQuery(this.getSQL());
		const fieldsList = this.config.fieldsFlat!;
		const mapper = this.config.mapper ??= this.dialect.mapperGenerators.rows(
			fieldsList,
			resolveNullableObjectPaths(fieldsList, this.joinsNotNullableMap),
		);

		return this.session.prepareQuery(query, 'arrays', mapper) as ClickHouseSelectPrepare<TResult>;
	}

	prepare(): ClickHouseSelectPrepare<TResult> {
		return this._prepare();
	}

	execute(placeholderValues?: Record<string, unknown>): Promise<TResult> {
		return this._prepare().execute(placeholderValues) as Promise<TResult>;
	}

	then<TResult1 = TResult, TResult2 = never>(
		onfulfilled?: ((value: TResult) => TResult1 | PromiseLike<TResult1>) | null | undefined,
		onrejected?: ((reason: any) => TResult2 | PromiseLike<TResult2>) | null | undefined,
	): Promise<TResult1 | TResult2> {
		return this.execute().then(onfulfilled, onrejected);
	}

	catch<TResult2 = never>(
		onrejected?: ((reason: any) => TResult2 | PromiseLike<TResult2>) | null | undefined,
	): Promise<TResult | TResult2> {
		return this.execute().catch(onrejected);
	}

	finally(onfinally?: (() => void) | null | undefined): Promise<TResult> {
		return this.execute().finally(onfinally);
	}

	async *iterator(
		placeholderValues?: Record<string, unknown>,
	): AsyncGenerator<TResult[number]> {
		yield* this._prepare().iterator(placeholderValues);
	}
}

function createSetOperator(type: SetOperator, isAll: boolean): ClickHouseCreateSetOperatorFn {
	return (leftSelect, rightSelect, ...restSelects) => {
		const setOperators = [rightSelect, ...restSelects].map((select) => ({
			type,
			isAll,
			rightSelect: select as AnyClickHouseSelectQueryBuilder,
		}));

		for (const setOperator of setOperators) {
			if (!haveSameKeys((leftSelect as any).getSelectedFields(), setOperator.rightSelect.getSelectedFields())) {
				throw new Error(
					'Set operator error (union / intersect / except): selected fields are not the same or are in a different order',
				);
			}
		}

		return (leftSelect as AnyClickHouseSelectQueryBuilder).addSetOperators(setOperators) as any;
	};
}

const getClickHouseSetOperators = (): GetClickHouseSetOperators => ({
	union,
	unionAll,
	intersect,
	intersectAll,
	except,
	exceptAll,
});

export const union = createSetOperator('union', false);
export const unionAll = createSetOperator('union', true);
export const intersect = createSetOperator('intersect', false);
export const intersectAll = createSetOperator('intersect', true);
export const except = createSetOperator('except', false);
export const exceptAll = createSetOperator('except', true);
