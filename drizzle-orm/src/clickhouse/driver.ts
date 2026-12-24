import { type ClickHouseClient, type ClickHouseClientConfigOptions, createClient } from '@clickhouse/client';
import { entityKind } from '~/entity.ts';
import type { Logger } from '~/logger.ts';
import { DefaultLogger } from '~/logger.ts';
import { ClickHouseDatabase as ClickHouseDatabaseBase } from '~/clickhouse-core/db.ts';
import { ClickHouseDialect } from '~/clickhouse-core/dialect.ts';
import type { AnyRelations, EmptyRelations } from '~/relations.ts';
import { type DrizzleConfig, isConfig } from '~/utils.ts';
import { ClickHouseJsSession, type ClickHouseJsQueryResultHKT } from './session.ts';

export interface ClickHouseDriverOptions {
	logger?: Logger;
}

export class ClickHouseJsDriver {
	static readonly [entityKind]: string = 'ClickHouseJsDriver';

	constructor(
		private client: ClickHouseClient,
		private dialect: ClickHouseDialect,
		private options: ClickHouseDriverOptions = {},
	) {}

	createSession(): ClickHouseJsSession {
		return new ClickHouseJsSession(this.client, this.dialect, {
			logger: this.options.logger,
		});
	}
}

export { ClickHouseDatabase } from '~/clickhouse-core/db.ts';

export class ClickHouseJsDatabase<
	TRelations extends AnyRelations = EmptyRelations,
> extends ClickHouseDatabaseBase<ClickHouseJsQueryResultHKT, TRelations> {
	static override readonly [entityKind]: string = 'ClickHouseJsDatabase';

	declare readonly _: {
		readonly relations: TRelations;
		readonly session: ClickHouseJsSession;
	};
}

export type ClickHouseJsDrizzleConfig<TRelations extends AnyRelations = EmptyRelations> = DrizzleConfig<TRelations>;

function construct<
	TRelations extends AnyRelations = EmptyRelations,
>(
	client: ClickHouseClient,
	config: ClickHouseJsDrizzleConfig<TRelations> = {},
): ClickHouseJsDatabase<TRelations> & {
	$client: ClickHouseClient;
} {
	const dialect = new ClickHouseDialect();
	let logger;
	if (config.logger === true) {
		logger = new DefaultLogger();
	} else if (config.logger !== false) {
		logger = config.logger;
	}

	const driver = new ClickHouseJsDriver(client, dialect, { logger });
	const session = driver.createSession();
	const relations = config.relations ?? {} as TRelations;
	const db = new ClickHouseJsDatabase<TRelations>(dialect, session, relations);
	(<any> db).$client = client;

	return db as any;
}

export function drizzle<
	TRelations extends AnyRelations = EmptyRelations,
>(
	...params:
		| [string]
		| [string, ClickHouseJsDrizzleConfig<TRelations>]
		| [ClickHouseClient]
		| [ClickHouseClient, ClickHouseJsDrizzleConfig<TRelations>]
		| [
			ClickHouseJsDrizzleConfig<TRelations> & ({
				connection: string | ClickHouseClientConfigOptions;
			} | {
				client: ClickHouseClient;
			}),
		]
): ClickHouseJsDatabase<TRelations> & {
	$client: ClickHouseClient;
} {
	if (typeof params[0] === 'string') {
		const connectionString = params[0];
		const instance = createClient({ url: connectionString });
		return construct(instance, params[1] as ClickHouseJsDrizzleConfig<TRelations> | undefined) as any;
	}

	if (isConfig(params[0])) {
		const { connection, client, ...drizzleConfig } = params[0] as
			& {
				connection?: string | ClickHouseClientConfigOptions;
				client?: ClickHouseClient;
			}
			& ClickHouseJsDrizzleConfig<TRelations>;

		if (client) {
			return construct(client, drizzleConfig) as any;
		}

		const instance = typeof connection === 'string'
			? createClient({ url: connection })
			: createClient(connection!);

		return construct(instance, drizzleConfig) as any;
	}

	const [client, config] = params as [ClickHouseClient, ClickHouseJsDrizzleConfig<TRelations>?];

	return construct(client, config) as any;
}

export namespace drizzle {
	export function mock<
		TRelations extends AnyRelations = EmptyRelations,
	>(
		config?: ClickHouseJsDrizzleConfig<TRelations>,
	): ClickHouseJsDatabase<TRelations> & {
		$client: '$client is not available on drizzle.mock()';
	} {
		return construct({} as any, config) as any;
	}
}
