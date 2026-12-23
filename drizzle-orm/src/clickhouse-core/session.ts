import { entityKind, is } from '~/entity.ts';
import type { Logger } from '~/logger.ts';
import { asyncQueryRuntime } from '~/runtime/async.ts';
import type { QueryRuntime } from '~/runtime/core.ts';
import { executePreparedQuery, type PreparedQueryLogger } from '~/runtime/core.ts';
import type { PreparedQuery } from '~/session.ts';
import type { Query, SQL } from '~/sql/sql.ts';
import { fillPlaceholders } from '~/sql/sql.ts';
import type { ClickHouseDialect } from './dialect.ts';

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

export interface ClickHousePreparedQueryConfig {
	execute: unknown;
	iterator: unknown;
}

export interface ClickHouseInsertValues {
	table: string;
	values: Record<string, unknown>[];
}

export type AnyClickHouseMapper = (rows: any) => any;

/**
 * A prepared query of the async runtime: `execute` returns a Promise and `iterator` streams rows
 */
export abstract class ClickHouseBasePreparedQuery implements PreparedQuery {
	static readonly [entityKind]: string = 'ClickHouseBasePreparedQuery';
	static [Symbol.hasInstance](value: unknown): boolean {
		return is(value, this);
	}

	/** @internal */
	readonly mapper: AnyClickHouseMapper | undefined;

	/** @internal */
	abstract get runtime(): QueryRuntime;

	constructor(
		/** Runs the query with its params */
		protected executor: (params?: unknown[]) => unknown,
		protected query: Query,
		mapper: AnyClickHouseMapper | undefined,
		readonly mode: 'arrays' | 'objects' | 'raw',
		protected logger: PreparedQueryLogger,
		protected paramsInErrors: boolean | undefined,
	) {
		this.mapper = mapper;
	}

	getQuery(): Query {
		return this.query;
	}

	execute(placeholderValues?: Record<string, unknown>): unknown {
		return executePreparedQuery(
			this.runtime,
			this.query,
			this.logger,
			this.paramsInErrors,
			placeholderValues,
			this.executor,
			this.mapper,
		);
	}
}

export class ClickHouseAsyncPreparedQuery<T extends ClickHousePreparedQueryConfig> extends ClickHouseBasePreparedQuery {
	static override readonly [entityKind]: string = 'ClickHouseAsyncPreparedQuery';

	/** @internal */
	override get runtime(): QueryRuntime {
		return asyncQueryRuntime;
	}

	constructor(
		executor: (params?: unknown[]) => Promise<any>,
		query: Query,
		mapper: AnyClickHouseMapper | undefined,
		mode: 'arrays' | 'objects' | 'raw',
		logger: Logger,
		paramsInErrors?: boolean | undefined,
	) {
		super(executor, query, mapper, mode, logger, paramsInErrors);
	}

	override execute(placeholderValues?: Record<string, unknown>): Promise<T['execute']> {
		return super.execute(placeholderValues) as Promise<T['execute']>;
	}

	async *iterator(placeholderValues: Record<string, unknown> = {}): AsyncGenerator<T['iterator']> {
		const { query, logger, mapper } = this;
		const executor = this.executor as (params?: unknown[]) => Promise<any>;
		const sql = query._sql ? query._sql.join(' ') : query.sql;
		const params = query.params.length === 0
			? query.params
			: fillPlaceholders(query.params, placeholderValues);
		logger.logQuery(sql, params);

		const rows = await executor(params);
		if (mapper) {
			for (const row of rows) {
				yield mapper([row])[0];
			}
			return;
		}

		for (const row of rows) {
			yield row;
		}
	}
}

export abstract class ClickHouseSession {
	static readonly [entityKind]: string = 'ClickHouseSession';
	static [Symbol.hasInstance](value: unknown): boolean {
		return is(value, this);
	}

	/** @internal */
	abstract get runtime(): QueryRuntime;

	constructor(protected dialect: ClickHouseDialect) {}

	abstract prepareQuery(
		query: Query,
		mode: 'arrays' | 'objects' | 'raw',
		mapper?: AnyClickHouseMapper,
		insertValues?: ClickHouseInsertValues,
	): ClickHouseBasePreparedQuery;

	execute(query: SQL): unknown {
		return this.prepareQuery(this.dialect.sqlToQuery(query), 'raw').execute();
	}

	arrays(query: SQL): unknown {
		return this.prepareQuery(this.dialect.sqlToQuery(query), 'arrays').execute();
	}

	objects(query: SQL): unknown {
		return this.prepareQuery(this.dialect.sqlToQuery(query), 'objects').execute();
	}

	async count(query: SQL): Promise<number> {
		const res = await this.objects(query) as Record<string, unknown>[];
		return Number(res[0]?.['count'] ?? 0);
	}
}

export interface ClickHouseAsyncSession {
	execute<T>(query: SQL): Promise<T>;
	arrays<T>(query: SQL): Promise<T[]>;
	objects<T>(query: SQL): Promise<T[]>;
}

export abstract class ClickHouseAsyncSession extends ClickHouseSession {
	static override readonly [entityKind]: string = 'ClickHouseAsyncSession';

	/** @internal */
	override get runtime(): QueryRuntime {
		return asyncQueryRuntime;
	}

	abstract override prepareQuery<T extends ClickHousePreparedQueryConfig>(
		query: Query,
		mode: 'arrays' | 'objects' | 'raw',
		mapper?: AnyClickHouseMapper,
		insertValues?: ClickHouseInsertValues,
	): ClickHouseAsyncPreparedQuery<T>;

	override execute<T>(query: SQL): Promise<T> {
		return this.prepareQuery(this.dialect.sqlToQuery(query), 'raw').execute() as Promise<T>;
	}

	override arrays<T>(query: SQL): Promise<T[]> {
		return this.prepareQuery(this.dialect.sqlToQuery(query), 'arrays').execute() as Promise<T[]>;
	}

	override objects<T>(query: SQL): Promise<T[]> {
		return this.prepareQuery(this.dialect.sqlToQuery(query), 'objects').execute() as Promise<T[]>;
	}
}

export type AnyPreparedQueryLogger = PreparedQueryLogger;
