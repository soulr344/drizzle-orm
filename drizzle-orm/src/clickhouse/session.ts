import type { ClickHouseClient, ExecResult } from '@clickhouse/client';
import { type Cache, NoopCache } from '~/cache/core/index.ts';
import type { WithCacheConfig } from '~/cache/core/types.ts';
import { entityKind } from '~/entity.ts';
import type { Logger } from '~/logger.ts';
import { NoopLogger } from '~/logger.ts';
import type { ClickHouseDialect } from '~/clickhouse-core/dialect.ts';
import type { SelectedFieldsOrdered } from '~/clickhouse-core/query-builders/select.types.ts';
import {
	ClickHousePreparedQuery,
	type ClickHousePreparedQueryConfig,
	type ClickHousePreparedQueryHKT,
	type ClickHouseInsertValues,
	type ClickHouseQueryResultHKT,
	ClickHouseSession,
	type PreparedQueryKind,
} from '~/clickhouse-core/session.ts';
import type { Query, SQL } from '~/sql/sql.ts';
import { fillPlaceholders } from '~/sql/sql.ts';
import { type Assume, mapResultRow } from '~/utils.ts';

export function clickHouseQueryParams(params: unknown[]): Record<string, unknown> {
	const result: Record<string, unknown> = {};
	for (let i = 0; i < params.length; i++) {
		result[`p${i}`] = params[i];
	}
	return result;
}

function isSelectQuery(query: string): boolean {
	return /^\s*(select|with|show|describe|desc|explain)\b/i.test(query);
}

async function drainStream(stream: unknown): Promise<void> {
	if (stream && typeof (stream as AsyncIterable<unknown>)[Symbol.asyncIterator] === 'function') {
		for await (const _chunk of stream as AsyncIterable<unknown>) {
			// consume the response so the connection is released back to the pool
		}
	}
}

export class ClickHouseJsPreparedQuery<T extends ClickHousePreparedQueryConfig> extends ClickHousePreparedQuery<T> {
	static override readonly [entityKind]: string = 'ClickHouseJsPreparedQuery';

	constructor(
		private client: ClickHouseClient,
		private query: Query,
		private fields: SelectedFieldsOrdered | undefined,
		private logger: Logger,
		cache: Cache,
		queryMetadata: {
			type: 'select' | 'update' | 'delete' | 'insert';
			tables: string[];
		} | undefined,
		cacheConfig: WithCacheConfig | undefined,
		private customResultMapper?: (rows: unknown[][]) => T['execute'],
		private insertValues?: ClickHouseInsertValues,
	) {
		super(cache, queryMetadata, cacheConfig);
	}

	async execute(placeholderValues: Record<string, unknown> = {}): Promise<T['execute']> {
		const params = fillPlaceholders(this.query.params, placeholderValues);
		this.logger.logQuery(this.query.sql, params);

		if (this.insertValues) {
			return this.queryWithCache(this.query.sql, params, async () => {
				return await this.client.insert({
					table: this.insertValues!.table,
					values: this.insertValues!.values,
					format: 'JSONEachRow',
				}) as T['execute'];
			});
		}

		const queryParams = clickHouseQueryParams(params);

		return this.queryWithCache(this.query.sql, params, async () => {
			if (this.fields || this.customResultMapper) {
				const rows = await this.queryArrays(this.query.sql, queryParams);
				if (this.customResultMapper) {
					return this.customResultMapper(rows) as T['execute'];
				}
				return rows.map((row) =>
					mapResultRow<T['execute']>(this.fields!, row, this.joinsNotNullableMap)
				) as T['execute'];
			}

			if (isSelectQuery(this.query.sql)) {
				return await this.queryObjects(this.query.sql, queryParams) as T['execute'];
			}

			const result = await this.client.exec({
				query: this.query.sql,
				query_params: queryParams,
			});
			await drainStream(result.stream);
			return result as T['execute'];
		});
	}

	async *iterator(placeholderValues: Record<string, unknown> = {}): AsyncGenerator<T['iterator']> {
		const params = fillPlaceholders(this.query.params, placeholderValues);
		this.logger.logQuery(this.query.sql, params);
		const queryParams = clickHouseQueryParams(params);

		const resultSet = await this.client.query({
			query: this.query.sql,
			query_params: queryParams,
			format: 'JSONCompactEachRow',
		});
		const stream = resultSet.stream();
		let buffer = '';
		for await (const chunk of stream) {
			buffer += chunk.toString();
			const lines = buffer.split('\n');
			buffer = lines.pop() ?? '';
			for (const line of lines) {
				if (!line) {
					continue;
				}
				const row = JSON.parse(line) as unknown[];
				if (this.customResultMapper) {
					yield this.customResultMapper([row]) as T['iterator'];
				} else {
					yield mapResultRow<T['iterator']>(this.fields!, row, this.joinsNotNullableMap);
				}
			}
		}
		if (buffer) {
			const row = JSON.parse(buffer) as unknown[];
			if (this.customResultMapper) {
				yield this.customResultMapper([row]) as T['iterator'];
			} else {
				yield mapResultRow<T['iterator']>(this.fields!, row, this.joinsNotNullableMap);
			}
		}
	}

	private async queryArrays(query: string, query_params: Record<string, unknown>): Promise<unknown[][]> {
		const resultSet = await this.client.query({
			query,
			query_params,
			format: 'JSONCompactEachRow',
		});
		const text = await resultSet.text();
		return text
			.split('\n')
			.filter((line) => line.length > 0)
			.map((line) => JSON.parse(line));
	}

	private async queryObjects<T>(query: string, query_params: Record<string, unknown>): Promise<T[]> {
		const resultSet = await this.client.query({
			query,
			query_params,
			format: 'JSONEachRow',
		});
		return await resultSet.json<T>();
	}
}

export interface ClickHouseJsSessionOptions {
	logger?: Logger;
	cache?: Cache;
}

export class ClickHouseJsSession<
	TFullSchema extends Record<string, unknown>,
	TSchema extends Record<string, any>,
> extends ClickHouseSession<ClickHouseJsQueryResultHKT, ClickHouseJsPreparedQueryHKT, TFullSchema, TSchema> {
	static override readonly [entityKind]: string = 'ClickHouseJsSession';

	private logger: Logger;
	private cache: Cache;

	constructor(
		private client: ClickHouseClient,
		dialect: ClickHouseDialect,
		private schema: Record<string, unknown> | undefined,
		options: ClickHouseJsSessionOptions = {},
	) {
		super(dialect);
		this.logger = options.logger ?? new NoopLogger();
		this.cache = options.cache ?? new NoopCache();
	}

	prepareQuery<T extends ClickHousePreparedQueryConfig>(
		query: Query,
		fields: SelectedFieldsOrdered | undefined,
		customResultMapper?: (rows: unknown[][]) => T['execute'],
		queryMetadata?: {
			type: 'select' | 'update' | 'delete' | 'insert';
			tables: string[];
		},
		cacheConfig?: WithCacheConfig,
		insertValues?: ClickHouseInsertValues,
	): PreparedQueryKind<ClickHouseJsPreparedQueryHKT, T> {
		return new ClickHouseJsPreparedQuery(
			this.client,
			query,
			fields,
			this.logger,
			this.cache,
			queryMetadata,
			cacheConfig,
			customResultMapper,
			insertValues,
		) as PreparedQueryKind<ClickHouseJsPreparedQueryHKT, T>;
	}

	override async all<T = unknown>(query: SQL): Promise<T[]> {
		const querySql = this.dialect.sqlToQuery(query);
		this.logger.logQuery(querySql.sql, querySql.params);
		const resultSet = await this.client.query({
			query: querySql.sql,
			query_params: clickHouseQueryParams(querySql.params),
			format: 'JSONEachRow',
		});
		return await resultSet.json<T>();
	}
}

export interface ClickHouseJsQueryResultHKT extends ClickHouseQueryResultHKT {
	type: ExecResult<any>;
}

export interface ClickHouseJsPreparedQueryHKT extends ClickHousePreparedQueryHKT {
	type: ClickHouseJsPreparedQuery<Assume<this['config'], ClickHousePreparedQueryConfig>>;
}
