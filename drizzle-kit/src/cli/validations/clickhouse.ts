import type { TypeOf } from 'zod';
import { boolean, coerce, object, string, union } from 'zod';
import { ConfigConnectionCliError } from '../errors';
import { error, humanLog } from '../views';
import { warnOnUrlConflict, wrapParam } from './common';

export const clickhouseCredentials = union([
	// "url" goes first: when it's provided along with individual params, it wins
	object({
		url: string().min(1),
	}),
	object({
		host: string().min(1),
		port: coerce.number().min(1).optional(),
		user: string().min(1).optional(),
		password: string().min(1).optional(),
		database: string().min(1).optional(),
		ssl: boolean().optional(),
	}),
]);

export type ClickHouseCredentials = TypeOf<typeof clickhouseCredentials>;

export const warnOnConflictingCredentials = (options: Record<string, unknown>) =>
	warnOnUrlConflict(options, ['host', 'port', 'user', 'password', 'database', 'ssl']);

export const printCliConnectionIssues = (options: Record<string, unknown>) => {
	const { host } = options || {};
	if (!host) {
		humanLog(
			`Either "url" or "host" is required for ClickHouse database connection`,
		);
	}
};

export const printConfigConnectionIssues = (
	options: Record<string, unknown>,
): never => {
	if ('url' in options) {
		const text = `Please provide required params for ClickHouse driver:\n`;
		throw new ConfigConnectionCliError(
			'clickhouse',
			['url'],
			[error(text), wrapParam('url', options.url, false, 'url')].join('\n'),
		);
	}

	const text = `Please provide required params for ClickHouse driver:\n`;
	throw new ConfigConnectionCliError(
		'clickhouse',
		['host'],
		[
			error(text),
			wrapParam('host', options.host),
			wrapParam('port', options.port, true),
			wrapParam('user', options.user, true),
			wrapParam('password', options.password, true, 'secret'),
			wrapParam('database', options.database, true),
			wrapParam('ssl', options.ssl, true),
		].join('\n'),
	);
};
