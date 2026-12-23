import { type ClickHouseClient, type ClickHouseClientConfigOptions, createClient } from '@clickhouse/client';
import type { Cache } from '~/cache/core/index.ts';
import { entityKind } from '~/entity.ts';
import type { Logger } from '~/logger.ts';
import { DefaultLogger } from '~/logger.ts';
import { ClickHouseDatabase as ClickHouseDatabaseBase } from '~/clickhouse-core/db.ts';
import { ClickHouseDialect } from '~/clickhouse-core/dialect.ts';
import { type DrizzleConfig, isConfig } from '~/utils.ts';
import { ClickHouseJsSession, type ClickHouseJsPreparedQueryHKT, type ClickHouseJsQueryResultHKT } from './session.ts';

export interface ClickHouseDriverOptions {
	logger?: Logger;
	cache?: Cache;
}

export class ClickHouseJsDriver {
	static readonly [entityKind]: string = 'ClickHouseJsDriver';

	constructor(
		private client: ClickHouseClient,
		private dialect: ClickHouseDialect,
		private options: ClickHouseDriverOptions = {},
	) {}

	createSession(): ClickHouseJsSession<Record<string, unknown>, Record<string, never>> {
		return new ClickHouseJsSession(this.client, this.dialect, undefined, {
			logger: this.options.logger,
			cache: this.options.cache,
		});
	}
}

export { ClickHouseDatabase } from '~/clickhouse-core/db.ts';

export class ClickHouseJsDatabase<
	TSchema extends Record<string, unknown> = Record<string, never>,
> extends ClickHouseDatabaseBase<ClickHouseJsQueryResultHKT, ClickHouseJsPreparedQueryHKT> {
	static override readonly [entityKind]: string = 'ClickHouseJsDatabase';
}

export type ClickHouseJsDrizzleConfig<TSchema extends Record<string, unknown> = Record<string, never>> =
	& Omit<DrizzleConfig<TSchema>, 'schema' | 'cache'>
	& { cache?: Cache };

function construct<
	TSchema extends Record<string, unknown> = Record<string, never>,
>(
	client: ClickHouseClient,
	config: ClickHouseJsDrizzleConfig<TSchema> = {},
): ClickHouseJsDatabase<TSchema> & {
	$client: ClickHouseClient;
} {
	const dialect = new ClickHouseDialect({ casing: config.casing });
	let logger;
	if (config.logger === true) {
		logger = new DefaultLogger();
	} else if (config.logger !== false) {
		logger = config.logger;
	}

	const driver = new ClickHouseJsDriver(client, dialect, { logger, cache: config.cache });
	const session = driver.createSession();
	const db = new ClickHouseJsDatabase(dialect, session) as ClickHouseJsDatabase<TSchema>;
	(<any> db).$client = client;
	(<any> db).$cache = config.cache;
	if ((<any> db).$cache) {
		(<any> db).$cache['invalidate'] = config.cache?.onMutate;
	}

	return db as any;
}

export function drizzle<
	TSchema extends Record<string, unknown> = Record<string, never>,
>(
	...params:
		| [ClickHouseClient]
		| [ClickHouseClient, ClickHouseJsDrizzleConfig<TSchema>]
		| [
			ClickHouseJsDrizzleConfig<TSchema> & ({
				connection: string | ClickHouseClientConfigOptions;
			} | {
				client: ClickHouseClient;
			}),
		]
): ClickHouseJsDatabase<TSchema> & {
	$client: ClickHouseClient;
} {
	if (typeof params[0] === 'string') {
		const connectionString = params[0];
		const instance = createClient({ url: connectionString });
		return construct(instance, params[1] as ClickHouseJsDrizzleConfig<TSchema> | undefined) as any;
	}

	if (isConfig(params[0])) {
		const { connection, client, ...drizzleConfig } = params[0] as
			& {
				connection?: string | ClickHouseClientConfigOptions;
				client?: ClickHouseClient;
			}
			& ClickHouseJsDrizzleConfig<TSchema>;

		if (client) {
			return construct(client, drizzleConfig) as any;
		}

		const instance = typeof connection === 'string'
			? createClient({ url: connection })
			: createClient(connection!);

		return construct(instance, drizzleConfig) as any;
	}

	const [client, config] = params as [ClickHouseClient, ClickHouseJsDrizzleConfig<TSchema>?];

	return construct(client, config) as any;
}

export namespace drizzle {
	export function mock<
		TSchema extends Record<string, unknown> = Record<string, never>,
	>(config?: ClickHouseJsDrizzleConfig<TSchema>): ClickHouseJsDatabase<TSchema> & {
		$client: '$client is not available on drizzle.mock()';
	} {
		return construct({} as any, config) as any;
	}
}
