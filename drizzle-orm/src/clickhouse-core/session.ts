import { type Cache, hashQuery, NoopCache } from '~/cache/core/cache.ts';
import type { WithCacheConfig } from '~/cache/core/types.ts';
import { entityKind } from '~/entity.ts';
import { DrizzleQueryError } from '~/errors.ts';
import type { RelationalSchemaConfig, TablesRelationalConfig } from '~/relations.ts';
import type { Query, SQL } from '~/sql/sql.ts';
import type { Equal, Assume } from '~/utils.ts';
import type { ClickHouseDialect } from './dialect.ts';
import type { SelectedFieldsOrdered } from './query-builders/select.types.ts';

export interface ClickHouseQueryResultHKT {
	readonly $brand: 'ClickHouseQueryResultHKT';
	readonly row: unknown;
	readonly type: unknown;
}

export interface AnyClickHouseQueryResultHKT extends ClickHouseQueryResultHKT {
	readonly type: any;
}

export type ClickHouseQueryResultKind<TKind extends ClickHouseQueryResultHKT, TRow> = (TKind & {
	readonly row: TRow;
})['type'];

export interface ClickHouseInsertValues {
	table: string;
	values: Record<string, unknown>[];
}

export interface ClickHousePreparedQueryConfig {
	execute: unknown;
	iterator: unknown;
}

export interface ClickHousePreparedQueryHKT {
	readonly $brand: 'ClickHousePreparedQueryHKT';
	readonly config: unknown;
	readonly type: unknown;
}

export type PreparedQueryKind<
	TKind extends ClickHousePreparedQueryHKT,
	TConfig extends ClickHousePreparedQueryConfig,
	TAssume extends boolean = false,
> = Equal<TAssume, true> extends true
	? Assume<(TKind & { readonly config: TConfig })['type'], ClickHousePreparedQuery<TConfig>>
	: (TKind & { readonly config: TConfig })['type'];

export abstract class ClickHousePreparedQuery<T extends ClickHousePreparedQueryConfig> {
	static readonly [entityKind]: string = 'ClickHousePreparedQuery';

	constructor(
		private cache: Cache | undefined,
		private queryMetadata: {
			type: 'select' | 'update' | 'delete' | 'insert';
			tables: string[];
		} | undefined,
		private cacheConfig?: WithCacheConfig,
	) {
		if (cache && cache.strategy() === 'all' && cacheConfig === undefined) {
			this.cacheConfig = { enable: true, autoInvalidate: true };
		}
		if (!this.cacheConfig?.enable) {
			this.cacheConfig = undefined;
		}
	}

	/** @internal */
	protected async queryWithCache<T>(
		queryString: string,
		params: any[],
		query: () => Promise<T>,
	): Promise<T> {
		if (this.cache === undefined || this.cache instanceof NoopCache || this.queryMetadata === undefined) {
			try {
				return await query();
			} catch (e) {
				throw new DrizzleQueryError(queryString, params, e as Error);
			}
		}

		if (this.cacheConfig && !this.cacheConfig.enable) {
			try {
				return await query();
			} catch (e) {
				throw new DrizzleQueryError(queryString, params, e as Error);
			}
		}

		if (
			(
				this.queryMetadata.type === 'insert' || this.queryMetadata.type === 'update'
				|| this.queryMetadata.type === 'delete'
			) && this.queryMetadata.tables.length > 0
		) {
			try {
				const [res] = await Promise.all([
					query(),
					this.cache.onMutate({ tables: this.queryMetadata.tables }),
				]);
				return res;
			} catch (e) {
				throw new DrizzleQueryError(queryString, params, e as Error);
			}
		}

		if (!this.cacheConfig) {
			try {
				return await query();
			} catch (e) {
				throw new DrizzleQueryError(queryString, params, e as Error);
			}
		}

		if (this.queryMetadata.type === 'select') {
			const fromCache = await this.cache.get(
				this.cacheConfig.tag ?? await hashQuery(queryString, params),
				this.queryMetadata.tables,
				this.cacheConfig.tag !== undefined,
				this.cacheConfig.autoInvalidate,
			);
			if (fromCache === undefined) {
				let result;
				try {
					result = await query();
				} catch (e) {
					throw new DrizzleQueryError(queryString, params, e as Error);
				}

				await this.cache.put(
					this.cacheConfig.tag ?? await hashQuery(queryString, params),
					result,
					this.cacheConfig.autoInvalidate ? this.queryMetadata.tables : [],
					this.cacheConfig.tag !== undefined,
					this.cacheConfig.config,
				);
				return result;
			}

			return fromCache as unknown as T;
		}
		try {
			return await query();
		} catch (e) {
			throw new DrizzleQueryError(queryString, params, e as Error);
		}
	}

	/** @internal */
	joinsNotNullableMap?: Record<string, boolean>;

	abstract execute(placeholderValues?: Record<string, unknown>): Promise<T['execute']>;

	abstract iterator(placeholderValues?: Record<string, unknown>): AsyncGenerator<T['iterator']>;
}

export abstract class ClickHouseSession<
	TQueryResult extends ClickHouseQueryResultHKT = ClickHouseQueryResultHKT,
	TPreparedQueryHKT extends ClickHousePreparedQueryHKT = PreparedQueryHKTBase,
	TFullSchema extends Record<string, unknown> = Record<string, never>,
	TSchema extends TablesRelationalConfig = Record<string, never>,
> {
	static readonly [entityKind]: string = 'ClickHouseSession';

	constructor(protected dialect: ClickHouseDialect) {}

	abstract prepareQuery<T extends ClickHousePreparedQueryConfig, TPreparedQueryHKT extends ClickHousePreparedQueryHKT>(
		query: Query,
		fields: SelectedFieldsOrdered | undefined,
		customResultMapper?: (rows: unknown[][]) => T['execute'],
		queryMetadata?: {
			type: 'select' | 'update' | 'delete' | 'insert';
			tables: string[];
		},
		cacheConfig?: WithCacheConfig,
		insertValues?: ClickHouseInsertValues,
	): PreparedQueryKind<TPreparedQueryHKT, T>;

	execute<T>(query: SQL): Promise<T> {
		return this.prepareQuery<ClickHousePreparedQueryConfig & { execute: T }, PreparedQueryHKTBase>(
			this.dialect.sqlToQuery(query),
			undefined,
		).execute();
	}

	abstract all<T = unknown>(query: SQL): Promise<T[]>;

	async count(sql: SQL): Promise<number> {
		const res = await this.all<{ count: string }>(sql);
		return Number(res[0]?.['count'] ?? 0);
	}

	transaction<T>(
		_transaction: (tx: ClickHouseSession<TQueryResult, TPreparedQueryHKT, TFullSchema, TSchema>) => Promise<T>,
	): Promise<T> {
		return Promise.reject(new Error('ClickHouse does not support transactions'));
	}
}

export interface PreparedQueryHKTBase extends ClickHousePreparedQueryHKT {
	type: ClickHousePreparedQuery<Assume<this['config'], ClickHousePreparedQueryConfig>>;
}
