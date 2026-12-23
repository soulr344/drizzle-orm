import { boolean, coerce, object, string, TypeOf, union } from 'zod';
import { error } from '../views';
import { wrapParam } from './common';

export const clickhouseCredentials = union([
	object({
		host: string().min(1),
		port: coerce.number().min(1).optional(),
		user: string().min(1).optional(),
		password: string().min(1).optional(),
		database: string().min(1).optional(),
		ssl: boolean().optional(),
	}),
	object({
		url: string().min(1),
	}),
]);

export type ClickHouseCredentials = TypeOf<typeof clickhouseCredentials>;

export const printIssuesClickHouse = (options: Record<string, unknown>) => {
	if ('url' in options) {
		console.log(error(`Please provide required params for ClickHouse driver:\n`));
		console.log(wrapParam('url', options.url, false, 'url'));
		process.exit(1);
	}

	console.log(error(`Please provide required params for ClickHouse driver:\n`));
	console.log(wrapParam('host', options.host));
	console.log(wrapParam('port', options.port, true));
	console.log(wrapParam('user', options.user, true));
	console.log(wrapParam('password', options.password, true, 'secret'));
	console.log(wrapParam('database', options.database, true));
	process.exit(1);
};
