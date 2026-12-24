import { type ClickHouseClient, createClient } from '@clickhouse/client';
import { is } from 'drizzle-orm';
import type { AnyClickHouseTable, AnyClickHouseView } from 'drizzle-orm/clickhouse-core';
import { ClickHouseTable, ClickHouseView } from 'drizzle-orm/clickhouse-core';

import { mkdirSync, writeFileSync } from 'fs';
import path from 'path';
import { introspect } from '../../src/cli/commands/pull-clickhouse';
import { suggestions } from '../../src/cli/commands/push-clickhouse';
import { runWithCliContext } from '../../src/cli/context';
import { HintsHandler } from '../../src/cli/hints';
import { configMigrations } from '../../src/cli/validations/common';
import { EmptyProgressView } from '../../src/cli/views';
import { createDDL, interimToDDL } from '../../src/dialects/clickhouse/ddl';
import type { ClickhouseDDL, ClickhouseEntity } from '../../src/dialects/clickhouse/ddl';
import { ddlDiff, ddlDiffDry } from '../../src/dialects/clickhouse/diff';
import { normalizeDdlExpressions } from '../../src/dialects/clickhouse/expr-normalize';
import { fromDrizzleSchema, prepareFromSchemaFiles } from '../../src/dialects/clickhouse/drizzle';
import { fromDatabaseForDrizzle } from '../../src/dialects/clickhouse/introspect';
import { ddlToTypeScript } from '../../src/dialects/clickhouse/typescript';
import { DB } from '../../src/utils';
import { mockResolver } from '../../src/utils/mocks';
import { loadModule } from '../../src/utils/utils-node';
import { tsc } from '../utils';
import { relationsToTypeScript } from '../../src/cli/commands/pull-common';

mkdirSync('tests/clickhouse/tmp', { recursive: true });

export type TestDatabase = {
	db: DB;
	client: ClickHouseClient;
	close: () => Promise<void>;
	clear: () => Promise<void>;
};

export const prepareTestDatabase = async (): Promise<TestDatabase> => {
	const url = process.env['CLICKHOUSE_URL'];
	const password = process.env['CLICKHOUSE_PASSWORD'];
	if (!url || !password) {
		throw new Error(
			'CLICKHOUSE_URL or CLICKHOUSE_PASSWORD is not set. Bring DBs up with `bash compose/dockers.sh up clickhouse` and export the connection string before running tests.',
		);
	}

	const sleep = 1000;
	let timeLeft = 20000;
	do {
		try {
			const client: ClickHouseClient = createClient({ url, password });

			const db = {
				query: async (sql: string, params?: any[]) => {
					const resultSet = await client.query({
						query: sql,
						format: 'JSONEachRow',
					}).catch((e: Error) => {
						const error = new Error(`query error: ${sql}\n\n${e.message}`);
						throw error;
					});
					const rows = await resultSet.json();
					return rows as any[];
				},
			};
			const close = async () => {
				await client?.close().catch(console.error);
			};
			const clear = async () => {
				// `command` reads its response: a `query` left unread keeps its socket, and the pool runs out
				await client.command({ query: `DROP DATABASE IF EXISTS default` });
				await client.command({ query: `CREATE DATABASE default` });
			};
			return { db, client, close, clear };
		} catch (e) {
			console.error(e);
			await new Promise((resolve) => setTimeout(resolve, sleep));
			timeLeft -= sleep;
		}
	} while (timeLeft > 0);

	throw new Error();
};

export type ClickhouseSchema = Record<string, AnyClickHouseTable | AnyClickHouseView>;

export const fromEntities = (entities: ClickhouseEntity[]) => {
	const ddl = createDDL();
	for (const it of entities) {
		ddl.entities.push(it);
	}
	return ddl;
};

export const drizzleToDDL = (sch: ClickhouseSchema) => {
	const tables = Object.values(sch).filter((it) => is(it, ClickHouseTable)) as AnyClickHouseTable[];
	const views = Object.values(sch).filter((it) => is(it, ClickHouseView)) as AnyClickHouseView[];
	const { schema, metadata } = fromDrizzleSchema(tables, views);
	return { ...interimToDDL(schema), metadata };
};

export const diff = async (
	left: ClickhouseSchema | ClickhouseDDL,
	right: ClickhouseSchema | ClickhouseDDL,
	renamesArr: string[],
) => {
	const { ddl: ddl1, errors: err1 } = 'entities' in left && '_' in left
		? { ddl: left as ClickhouseDDL, errors: [] }
		: drizzleToDDL(left);
	const { ddl: ddl2, errors: err2, metadata } = 'entities' in right && '_' in right
		? { ddl: right as ClickhouseDDL, errors: [], metadata: undefined }
		: drizzleToDDL(right);

	const renames = new Set(renamesArr);
	const { sqlStatements, statements } = await ddlDiff(
		ddl1,
		ddl2,
		mockResolver(renames),
		mockResolver(renames),
		mockResolver(renames),
		'default',
		metadata,
	);

	return {
		sqlStatements,
		statements,
		next: ddl2,
		ddl1Err: err1,
		ddl2Err: err2,
	};
};

export const push = async (config: {
	db: DB;
	to: ClickhouseSchema | ClickhouseDDL;
	renames?: string[];
	log?: 'statements';
	ignoreSubsequent?: boolean;
	expectError?: boolean;
	migrationsConfig?: {
		table?: string;
	};
}) => {
	const { db, to, log, expectError } = config;

	const migrations = configMigrations.parse(config.migrationsConfig);
	const schema = await fromDatabaseForDrizzle(db, 'default', () => true, () => {}, () => {}, migrations);
	const { ddl: ddl1, errors: err1 } = interimToDDL(schema);
	const { ddl: ddl2, errors: err2, metadata } = 'entities' in to && '_' in to
		? { ddl: to as ClickhouseDDL, errors: [], metadata: undefined }
		: drizzleToDDL(to);

	if (err2.length > 0) {
		for (const e of err2) console.error(`err2: ${JSON.stringify(e)}`);
		throw new Error('Schema2 Interim Error');
	}
	if (err1.length > 0) {
		for (const e of err1) console.error(`err: ${JSON.stringify(e)}`);
		throw new Error('Schema1 Interim Error');
	}

	const renames = new Set(config.renames ?? []);
	await normalizeDdlExpressions(db, ddl1);
	await normalizeDdlExpressions(db, ddl2);
	const { sqlStatements, statements } = await ddlDiff(
		ddl1,
		ddl2,
		mockResolver(renames),
		mockResolver(renames),
		mockResolver(renames),
		'push',
		metadata,
	);

	const res = await runWithCliContext(
		{ output: 'text', interactive: true },
		() => suggestions(db, statements, ddl2, new HintsHandler()),
	);

	for (const sql of sqlStatements) {
		if (sql.trim().startsWith('--')) continue;
		if (log === 'statements') console.log(sql);
		await db.query(sql).catch((err) => {
			if (!expectError) throw err;
		});
	}

	if (!config.ignoreSubsequent) {
		const schema = await fromDatabaseForDrizzle(db, 'default', () => true, () => {}, () => {}, migrations);
		const { ddl: ddlNext, errors: err3 } = interimToDDL(schema);
		await normalizeDdlExpressions(db, ddlNext);
		const { sqlStatements: subsequent, statements: subsequentStatements } = await ddlDiff(
			ddlNext,
			ddl2,
			mockResolver(renames),
			mockResolver(renames),
			mockResolver(renames),
			'push',
		);
		if (err3.length > 0) {
			throw new Error(`subsequent errors: ${JSON.stringify(err3)}`);
		}
		if (subsequent.length > 0) {
			console.error('---- subsequent push is not empty ----');
			console.error(subsequent.join('\n'));
			console.error(JSON.stringify(subsequentStatements, null, 2));
			throw new Error('subsequent push is not empty');
		}
	}

	return { sqlStatements, statements, hints: res };
};

export const diffIntrospect = async (
	db: DB,
	initSchema: ClickhouseSchema,
	testName: string,
) => {
	const { ddl: initDDL, metadata: initMetadata } = drizzleToDDL(initSchema);
	const { sqlStatements: init } = await ddlDiffDry(createDDL(), initDDL, 'default', initMetadata);
	for (const st of init) await db.query(st);

	const schema = await fromDatabaseForDrizzle(db, 'default', () => true, () => {}, () => {}, {
		table: '__drizzle_migrations',
		schema: 'drizzle',
	});
	const { ddl: ddl1, errors: e1 } = interimToDDL(schema);

	const filePath = `tests/clickhouse/tmp/${testName}.ts`;
	const file = ddlToTypeScript(ddl1, schema.viewColumns, 'camel', 'clickhouse');
	writeFileSync(filePath, file.file);
	await tsc(file.file).catch((e) => {
		throw new Error(`tsc error in file ${filePath}`, { cause: e });
	});

	const response = await prepareFromSchemaFiles([filePath]);
	const { schema: interim } = fromDrizzleSchema(response.tables, response.views);
	const { ddl: ddl2, errors: e3 } = interimToDDL(interim);

	const ddl1Copy = fromEntities(ddl1.entities.list());
	const ddl2Copy = fromEntities(ddl2.entities.list());

	const { sqlStatements: pushAfterFileSqlStatements } = await ddlDiffDry(ddl1, ddl2, 'push');
	const { sqlStatements: generateAfterFileSqlStatements } = await ddlDiffDry(ddl1Copy, ddl2Copy, 'default');

	if (pushAfterFileSqlStatements.length > 0) {
		console.error('After push:\n' + pushAfterFileSqlStatements.join('\n'));
	}
	if (generateAfterFileSqlStatements.length > 0) {
		console.error('After generate:\n' + generateAfterFileSqlStatements.join('\n'));
	}

	let relationsError: Error | null = null;
	const relationsPath = `tests/clickhouse/tmp/${testName}-relations.ts`;
	const relationsFile = relationsToTypeScript(
		[],
		'camel',
		path.resolve('tests/clickhouse/tmp', testName),
	);
	writeFileSync(relationsPath, relationsFile.file);
	await tsc(relationsFile.file, relationsPath).catch((e) => {
		relationsError = e as Error;
	});
	if (relationsError === null) {
		try {
			await loadModule(relationsPath);
		} catch (e) {
			relationsError = e as Error;
		}
	}

	return {
		pushSqlStatements: pushAfterFileSqlStatements,
		generateSqlStatements: generateAfterFileSqlStatements,
		initSqlStatements: init,
		ddlAfterPull: ddl1,
		ddlFromPulledTsSchema: ddl2,
		pullErrors: e1,
		regenerateErrors: e3,
		relationsError,
	};
};
