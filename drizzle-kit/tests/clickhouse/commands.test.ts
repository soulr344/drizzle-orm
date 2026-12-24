import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { handle as generateHandle, handleExport } from 'src/cli/commands/generate-clickhouse';
import { checkHandler } from 'src/cli/commands/check';
import { handle as pullHandle } from 'src/cli/commands/pull-clickhouse';
import { handle as pushHandle } from 'src/cli/commands/push-clickhouse';
import { runWithCliContext } from 'src/cli/context';
import { HintsHandler } from 'src/cli/hints';
import type { ClickHouseCredentials } from 'src/cli/validations/clickhouse';
import { connectToClickHouse } from 'src/cli/connections';
import { snapshotValidator } from 'src/dialects/clickhouse/snapshot';
import { validatorForDialect } from 'src/utils/utils-node';
import { prepareTestDatabase, type TestDatabase } from './mocks';

// @vitest-environment-options {"max-concurrency":1}

let _: TestDatabase;
const credentials: ClickHouseCredentials = { url: process.env['CLICKHOUSE_URL']! };
const root = 'tests/clickhouse/tmp/commands';

beforeAll(async () => {
	_ = await prepareTestDatabase();
});

afterAll(async () => {
	await _.close();
	rmSync(root, { recursive: true, force: true });
});

beforeEach(async () => {
	await _.clear();
	rmSync(root, { recursive: true, force: true });
	mkdirSync(root, { recursive: true });
});

const writeSchema = (text: string) => {
	const path = join(root, 'schema.ts');
	writeFileSync(path, text);
	return path;
};

describe('clickhouse kit commands', () => {
	test('generate, migrate and check roundtrip', async () => {
		const schemaPath = writeSchema(`
import { clickhouseTable, mergeTree, uint32, string } from 'drizzle-orm/clickhouse-core';

export const users = clickhouseTable('users', {
	id: uint32().notNull(),
	name: string(),
}, (t) => ({ engine: mergeTree(), orderBy: [t.id] }));
`);
		const out = join(root, 'migrations');

		const env = await runWithCliContext({ output: 'text', interactive: false }, () =>
			generateHandle({
				dialect: 'clickhouse',
				filenames: [schemaPath],
				schemaSource: undefined as never,
				out,
				breakpoints: true,
				custom: false,
				bundle: false,
				explain: false,
				hints: new HintsHandler(),
			}));
		expect(env.status).toBe('ok');
		const migrationPath = (env as { migration_path: string }).migration_path;
		expect(readFileSync(migrationPath, 'utf8')).toBe(
			'CREATE TABLE `users` (\n\t`id` UInt32,\n\t`name` Nullable(String)\n) ENGINE = MergeTree()\nORDER BY (id);',
		);

		const snapshotPath = join(migrationPath, '..', 'snapshot.json');
		const snapshot = JSON.parse(readFileSync(snapshotPath, 'utf8'));
		expect(snapshotValidator.parse(snapshot).success).toBe(true);
		expect(snapshot.version).toBe('2');

		const db = await connectToClickHouse(credentials);
		await db.migrate({
			migrationsFolder: out,
			migrationsTable: '__drizzle_migrations',
		});
		expect(await db.db.query(`SELECT name FROM system.tables WHERE database = 'default' AND name = 'users'`)).toEqual(
			[{ name: 'users' }],
		);
		// Migrating again applies nothing.
		await db.migrate({ migrationsFolder: out, migrationsTable: '__drizzle_migrations' });
		expect(
			await db.db.query(`SELECT name FROM system.tables WHERE database = 'default' AND name = 'users'`),
		).toEqual([{ name: 'users' }]);
		expect(await db.db.query(`SELECT count() AS c FROM __drizzle_migrations`)).toEqual([{ c: 1 }]);

		const check = await runWithCliContext({ output: 'text', interactive: false }, () =>
			checkHandler(out, 'clickhouse'));
		expect(check.statements).toEqual([]);

		const checked = validatorForDialect('clickhouse')(snapshot);
		expect(checked).toEqual({ status: 'valid' });

		const exportRes = await runWithCliContext({ output: 'text', interactive: false }, () =>
			handleExport({ dialect: 'clickhouse', sql: true, filenames: [schemaPath], output: 'text' }));
		expect(exportRes.statements).toEqual([
			'CREATE TABLE `users` (\n\t`id` UInt32,\n\t`name` Nullable(String)\n) ENGINE = MergeTree()\nORDER BY (id);',
		]);

		// Generate a second migration after changing the schema and migrate it.
		const changedPath = writeSchema(`
import { clickhouseTable, mergeTree, uint32, string } from 'drizzle-orm/clickhouse-core';

export const users = clickhouseTable('users', {
	id: uint32().notNull(),
	name: string().notNull().default('x'),
	age: uint32(),
}, (t) => ({ engine: mergeTree(), orderBy: [t.id] }));
`);
		const env2 = await runWithCliContext({ output: 'text', interactive: false }, () =>
			generateHandle({
				dialect: 'clickhouse',
				filenames: [changedPath],
				schemaSource: undefined as never,
				out,
				breakpoints: true,
				custom: false,
				bundle: false,
				explain: false,
				hints: new HintsHandler(),
			}));
		expect(env2.status).toBe('ok');
		const migration2 = (env2 as { migration_path: string }).migration_path;
		expect(readFileSync(migration2, 'utf8')).toContain('ALTER TABLE `users` MODIFY COLUMN `name` String DEFAULT \'x\';');
		await db.migrate({ migrationsFolder: out, migrationsTable: '__drizzle_migrations' });
		expect(
			await db.db.query(
				`SELECT name FROM system.columns WHERE database = 'default' AND table = 'users' ORDER BY position`,
			),
		).toEqual([{ name: 'id' }, { name: 'name' }, { name: 'age' }]);
		expect(await db.db.query(`SELECT count() AS c FROM __drizzle_migrations`)).toEqual([{ c: 2 }]);
	});

	test('pull creates schema, relations, snapshot and introspect migration', async () => {
		const db = await connectToClickHouse(credentials);
		await db.db.query(`CREATE TABLE pull_t (id UInt32, name Nullable(String)) ENGINE = MergeTree ORDER BY id`);
		await db.db.query(`CREATE VIEW pull_v AS SELECT id FROM pull_t`);

		const out = join(root, 'pulled');
		mkdirSync(out, { recursive: true });
		const res = await runWithCliContext({ output: 'text', interactive: false }, () =>
			pullHandle(
				'camel',
				out,
				true,
				credentials,
				{ tables: undefined, schemas: undefined, entities: undefined, extensions: undefined },
				{ table: '__drizzle_migrations', schema: 'drizzle' },
				false,
				db,
			));
		const schema = readFileSync(res.schemaPath, 'utf8');
		expect(schema).toContain('export const pullT = clickhouseTable("pull_t", {');
		expect(schema).toContain('export const pullV = clickhouseView("pull_v", {');
		expect(readFileSync(res.relationsPath, 'utf8')).toContain('defineRelations');
		expect(readFileSync(res.migrationPath!, 'utf8')).toContain(
			'-- Current sql file was generated after introspecting the database',
		);
		const snapshot = JSON.parse(readFileSync(res.snapshotPath, 'utf8'));
		expect(snapshotValidator.parse(snapshot).success).toBe(true);

		// `pull --init` records the pulled migration without running its SQL.
		const initConfig = { migrationsFolder: out, migrationsTable: '__drizzle_migrations', init: true };
		await db.migrate(initConfig);
		expect(await db.db.query(`SELECT count() AS c FROM __drizzle_migrations`)).toEqual([{ c: 1 }]);
	});

	test('push applies schema changes, drops extra tables and reports data loss hints', async () => {
		const schemaPath = writeSchema(`
import { clickhouseTable, mergeTree, uint32, string } from 'drizzle-orm/clickhouse-core';

export const t = clickhouseTable('push_t', {
	id: uint32().notNull(),
	name: string(),
}, (x) => ({ engine: mergeTree(), orderBy: [x.id] }));
`);
		const filters = { tables: undefined, schemas: undefined, entities: undefined, extensions: undefined };
		const migrations = { table: '__drizzle_migrations', schema: 'drizzle' } as const;
		const db = await connectToClickHouse(credentials);

		await db.db.query(`CREATE TABLE extra_empty (id UInt32) ENGINE = Memory`);
		const first = await runWithCliContext({ output: 'text', interactive: false }, () =>
			pushHandle(
				[schemaPath],
				credentials,
				false,
				true,
				filters,
				false,
				migrations,
				new HintsHandler([{
					type: 'create',
					kind: 'table',
					entity: ['public', 'push_t'],
				}]),
			));
		expect(first).toEqual({ status: 'ok', dialect: 'clickhouse' });
		expect(
			await db.db.query(`SELECT name FROM system.tables WHERE database = 'default' AND name = 'push_t'`),
		).toEqual([{ name: 'push_t' }]);
		expect(
			await db.db.query(`SELECT name FROM system.tables WHERE database = 'default' AND name = 'extra_empty'`),
		).toEqual([]);

		const unchanged = await runWithCliContext({ output: 'text', interactive: false }, () =>
			pushHandle([schemaPath], credentials, false, true, filters, false, migrations, new HintsHandler()));
		expect(unchanged).toEqual({ status: 'no_changes', dialect: 'clickhouse' });

		// A non-empty table marked for drop requires a confirmation hint.
		await db.db.query(`CREATE TABLE extra_full (id UInt32) ENGINE = Memory`);
		await db.db.query(`INSERT INTO extra_full VALUES (1)`);
		const missing = await runWithCliContext({ output: 'text', interactive: false }, () =>
			pushHandle([schemaPath], credentials, false, true, filters, false, migrations, new HintsHandler()));
		expect(missing.status).toBe('missing_hints');
		expect((missing as any).unresolved).toEqual([
			expect.objectContaining({ type: 'confirm_data_loss', kind: 'table', entity: ['public', 'extra_full'] }),
		]);

		const withHint = await runWithCliContext({ output: 'text', interactive: false }, () =>
			pushHandle(
				[schemaPath],
				credentials,
				false,
				true,
				filters,
				false,
				migrations,
				new HintsHandler([
					{
						type: 'confirm_data_loss',
						kind: 'table',
						entity: ['public', 'extra_full'],
					},
				]),
			));
		expect(withHint).toEqual({ status: 'ok', dialect: 'clickhouse' });
		expect(
			await db.db.query(`SELECT name FROM system.tables WHERE database = 'default' AND name = 'extra_full'`),
		).toEqual([]);
	});

	test('generate supports custom and explain migrations', async () => {
		const schemaPath = writeSchema(`
import { clickhouseTable, mergeTree, uint32 } from 'drizzle-orm/clickhouse-core';

export const t = clickhouseTable('explain_t', { id: uint32().notNull() }, (x) => ({
	engine: mergeTree(),
	orderBy: [x.id],
}));
`);
		const out = join(root, 'explain-out');
		const explain = await runWithCliContext({ output: 'text', interactive: false }, () =>
			generateHandle({
				dialect: 'clickhouse',
				filenames: [schemaPath],
				schemaSource: undefined as never,
				out,
				breakpoints: true,
				custom: false,
				bundle: false,
				explain: true,
				hints: new HintsHandler(),
			}));
		expect(explain.status).toBe('ok');

		const custom = await runWithCliContext({ output: 'text', interactive: false }, () =>
			generateHandle({
				dialect: 'clickhouse',
				filenames: [schemaPath],
				schemaSource: undefined as never,
				out,
				breakpoints: true,
				custom: true,
				bundle: false,
				explain: false,
				name: 'custom_migration',
				hints: new HintsHandler(),
			}));
		expect(custom.status).toBe('ok');
		const path = (custom as { migration_path: string }).migration_path;
		expect(path).toContain('custom_migration');
		expect(readFileSync(path, 'utf8')).toContain('-- Custom SQL migration file');
	});

	test('generate with changed view definition and renames', async () => {
		const path1 = writeSchema(`
import { clickhouseTable, mergeTree, clickhouseView, uint32, sql } from 'drizzle-orm/clickhouse-core';
export const rUsers = clickhouseTable('r_users', { id: uint32().notNull() }, (t) => ({ engine: mergeTree(), orderBy: [t.id] }));
export const rView = clickhouseView('r_view').as((qb) => qb.select({ id: rUsers.id }).from(rUsers));
`);
		const out = join(root, 'views-out');
		const h1 = new HintsHandler();
		await runWithCliContext({ output: 'text', interactive: false }, () =>
			generateHandle({
				dialect: 'clickhouse',
				filenames: [path1],
				schemaSource: undefined as never,
				out,
				breakpoints: true,
				custom: false,
				bundle: false,
				explain: false,
				hints: h1,
			}));
		const path2 = writeSchema(`
import { clickhouseTable, mergeTree, clickhouseView, uint32, sql } from 'drizzle-orm/clickhouse-core';
export const usersRenamed = clickhouseTable('r_users_new', { id: uint32().notNull() }, (t) => ({ engine: mergeTree(), orderBy: [t.id] }));
export const viewRenamed = clickhouseView('r_view_new').as((qb) => qb.select({ id: usersRenamed.id }).from(usersRenamed));
`);
		const env = await runWithCliContext({ output: 'text', interactive: false }, () =>
			generateHandle({
				dialect: 'clickhouse',
				filenames: [path2],
				schemaSource: undefined as never,
				out,
				breakpoints: true,
				custom: false,
				bundle: false,
				explain: false,
				hints: new HintsHandler([
					{ type: 'rename', kind: 'table', from: ['public', 'r_users'], to: ['public', 'r_users_new'] },
					{ type: 'rename', kind: 'view', from: ['public', 'r_view'], to: ['public', 'r_view_new'] },
				]),
			}));
		expect(env.status).toBe('ok');
		const sqlText = readFileSync((env as { migration_path: string }).migration_path, 'utf8');
		expect(sqlText).toContain('RENAME TABLE `r_users` TO `r_users_new`;');
		expect(sqlText).toContain('RENAME TABLE `r_view` TO `r_view_new`;');
	});

	test('studio init supports clickhouse', async () => {
		const schemaPath = writeSchema(`
import { clickhouseTable, mergeTree, uint32 } from 'drizzle-orm/clickhouse-core';

export const studioUsers = clickhouseTable('studio_users', {
	id: uint32().notNull(),
}, (t) => ({ engine: mergeTree(), orderBy: [t.id] }));
`);
		const { prepareClickHouseSchema, drizzleForClickHouse, prepareServer } = await import('src/cli/commands/studio');
		const { schema, relations, files } = await prepareClickHouseSchema([schemaPath]);
		const setup = await drizzleForClickHouse(credentials, schema, relations, files);
		expect(setup.dialect).toBe('clickhouse');
		expect(setup.packageName).toBe('@clickhouse/client');
		expect(setup.schema.public.studioUsers).toBeDefined();

		const { Hono } = await import('hono');
		const app = new Hono();
		await prepareServer(setup, app);
		const response = await app.request('/', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ type: 'init' }),
		});
		const json = await response.json();
		expect(json).toMatchObject({
			dialect: 'clickhouse',
			packageName: '@clickhouse/client',
			version: '6.3',
		});
	});

	test('defaults from clickhouse config file validation', async () => {
		const { clickhouseCredentials } = await import('src/cli/validations/clickhouse');
		expect(clickhouseCredentials.safeParse({ url: 'http://localhost:8123' }).success).toBe(true);
		expect(clickhouseCredentials.safeParse({ host: 'localhost', port: 8123, user: 'u', password: 'p', database: 'db' }).success).toBe(true);
		expect(clickhouseCredentials.safeParse({}).success).toBe(false);
	});
});
