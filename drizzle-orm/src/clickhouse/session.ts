import type { ClickHouseClient, ExecResult } from '@clickhouse/client';
import { entityKind } from '~/entity.ts';
import type { Logger } from '~/logger.ts';
import { NoopLogger } from '~/logger.ts';
import type { ClickHouseDialect } from '~/clickhouse-core/dialect.ts';
import {
	ClickHouseAsyncPreparedQuery,
	ClickHouseAsyncSession,
	type AnyClickHouseMapper,
	type ClickHouseInsertValues,
	type ClickHousePreparedQueryConfig,
	type ClickHouseQueryResultHKT,
} from '~/clickhouse-core/session.ts';
import type { Query } from '~/sql/sql.ts';
import { fillPlaceholders } from '~/sql/sql.ts';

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

async function queryArrays(
	client: ClickHouseClient,
	query: string,
	query_params: Record<string, unknown>,
): Promise<unknown[][]> {
	const resultSet = await client.query({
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

async function queryObjects<T>(
	client: ClickHouseClient,
	query: string,
	query_params: Record<string, unknown>,
): Promise<T[]> {
	const resultSet = await client.query({
		query,
		query_params,
		format: 'JSONEachRow',
	});
	return await resultSet.json<T>();
}

export class ClickHouseJsPreparedQuery<T extends ClickHousePreparedQueryConfig> extends ClickHouseAsyncPreparedQuery<T> {
	static override readonly [entityKind]: string = 'ClickHouseJsPreparedQuery';

	constructor(
		private client: ClickHouseClient,
		query: Query,
		mapper: AnyClickHouseMapper | undefined,
		mode: 'arrays' | 'objects' | 'raw',
		logger: Logger,
		paramsInErrors: boolean | undefined,
		private insertValues?: ClickHouseInsertValues,
	) {
		super(
			async (params: unknown[] = []) => {
				if (insertValues) {
					return await client.insert({
						table: insertValues.table,
						values: insertValues.values,
						format: 'JSONEachRow',
					});
				}

				const queryParams = clickHouseQueryParams(params);

				if (mode === 'arrays') {
					return await queryArrays(client, query.sql, queryParams);
				}

				if (mode === 'objects') {
					return await queryObjects(client, query.sql, queryParams);
				}

				if (isSelectQuery(query.sql)) {
					return await queryObjects(client, query.sql, queryParams);
				}

				const result = await client.exec({
					query: query.sql,
					query_params: queryParams,
				});
				await drainStream(result.stream);
				return result;
			},
			query,
			mapper,
			mode,
			logger,
			paramsInErrors,
		);
	}

	override async *iterator(placeholderValues: Record<string, unknown> = {}): AsyncGenerator<T['iterator']> {
		const { query, logger, mapper } = this;
		const sql = query._sql ? query._sql.join(' ') : query.sql;
		const params = query.params.length === 0
			? query.params
			: fillPlaceholders(query.params, placeholderValues);
		logger.logQuery(sql, params);

		const resultSet = await this.client.query({
			query: sql,
			query_params: clickHouseQueryParams(params),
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
				if (mapper) {
					yield mapper([row])[0] as T['iterator'];
				} else {
					yield row as T['iterator'];
				}
			}
		}
		if (buffer) {
			const row = JSON.parse(buffer) as unknown[];
			if (mapper) {
				yield mapper([row])[0] as T['iterator'];
			} else {
				yield row as T['iterator'];
			}
		}
	}
}

export interface ClickHouseJsSessionOptions {
	logger?: Logger;
	paramsInErrors?: boolean;
}

export class ClickHouseJsSession extends ClickHouseAsyncSession {
	static override readonly [entityKind]: string = 'ClickHouseJsSession';

	private logger: Logger;

	constructor(
		private client: ClickHouseClient,
		dialect: ClickHouseDialect,
		options: ClickHouseJsSessionOptions = {},
	) {
		super(dialect);
		this.logger = options.logger ?? new NoopLogger();
	}

	override prepareQuery<T extends ClickHousePreparedQueryConfig>(
		query: Query,
		mode: 'arrays' | 'objects' | 'raw',
		mapper?: AnyClickHouseMapper,
		insertValues?: ClickHouseInsertValues,
	): ClickHouseJsPreparedQuery<T> {
		return new ClickHouseJsPreparedQuery(
			this.client,
			query,
			mapper,
			mode,
			this.logger,
			undefined,
			insertValues,
		);
	}
}

export interface ClickHouseJsQueryResultHKT extends ClickHouseQueryResultHKT {
	type: ExecResult<any>;
}
