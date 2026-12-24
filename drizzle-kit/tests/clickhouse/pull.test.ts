import 'dotenv/config';
import { fromDatabase } from 'src/dialects/clickhouse/introspect';
import { DB } from 'src/utils';
import { prepareTestDatabase, TestDatabase } from 'tests/clickhouse/mocks';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';

// @vitest-environment-options {"max-concurrency":1}

let _: TestDatabase;
let db: DB;

beforeAll(async () => {
	_ = await prepareTestDatabase();
	db = _.db;
});

afterAll(async () => {
	await _.close();
});

beforeEach(async () => {
	await _.clear();
});

test('basic introspect test', async () => {
	await db.query(`create table test (id Int32, name String) engine=Memory;`);
	await db.query(`drop database if exists drizzle;`);
	await db.query(`create database drizzle;`);
	await db.query(`create table drizzle.test (id Int32, name String) engine=Memory;`);
	const introspected = await fromDatabase(db);
	expect(introspected.tables).toStrictEqual([
		{
			entityType: 'tables',
			name: 'test',
			engine: 'Memory',
			engineArgs: [],
			orderBy: [],
			partitionBy: [],
			primaryKey: [],
			sampleBy: [],
			ttl: null,
			settings: [],
			comment: null,
		},
	]);
	expect(introspected.columns).toStrictEqual([
		{
			entityType: 'columns',
			table: 'test',
			name: 'id',
			type: 'Int32',
			default: null,
			defaultKind: null,
			codec: [],
			ttl: null,
			comment: null,
		},
		{
			entityType: 'columns',
			table: 'test',
			name: 'name',
			type: 'String',
			default: null,
			defaultKind: null,
			codec: [],
			ttl: null,
			comment: null,
		},
	]);
});

test('introspects table metadata, defaults, codecs, ttl and comment', async () => {
	await db.query(`
		create table test (
			id UInt32,
			name Nullable(String) DEFAULT 'x',
			createdAt DateTime64(3) DEFAULT now(),
			codecCol String CODEC(ZSTD(1)),
			mat UInt32 MATERIALIZED id + 1,
			ttlCol Date TTL ttlCol + INTERVAL 1 DAY
		) engine = MergeTree
		partition by toYYYYMM(createdAt)
		order by (id)
		primary key id
		sample by id
		ttl createdAt + INTERVAL 1 DAY
		settings allow_nullable_key = 1
		comment 'test table'
	`);
	const introspected = await fromDatabase(db);
	expect(introspected.tables).toEqual([
		expect.objectContaining({
			name: 'test',
			engine: 'MergeTree',
			engineArgs: [],
			orderBy: ['id'],
			partitionBy: ['toYYYYMM(createdAt)'],
			primaryKey: ['id'],
			sampleBy: ['id'],
			ttl: 'createdAt + toIntervalDay(1)',
			settings: ['allow_nullable_key=1'],
			comment: 'test table',
		}),
	]);
	const byName = Object.fromEntries(introspected.columns.map((it) => [it.name, it]));
	expect(byName['name']).toEqual(expect.objectContaining({ type: 'Nullable(String)', default: "'x'" }));
	expect(byName['codecCol']).toEqual(expect.objectContaining({ type: 'String', codec: ['ZSTD(1)'] }));
	expect(byName['mat']).toEqual(expect.objectContaining({
		type: 'UInt32',
		default: 'id + 1',
		defaultKind: 'materialized',
	}));
	expect(byName['ttlCol']).toEqual(expect.objectContaining({ ttl: 'ttlCol + toIntervalDay(1)' }));
});

test('introspects views, materialized views and their columns', async () => {
	await db.query(`create table base (id UInt32, createdAt DateTime64(3)) engine = MergeTree order by id`);
	await db.query(`create table mv_target (id UInt32) engine = MergeTree order by id`);
	await db.query(`create view base_view as select id, createdAt from base`);
	await db.query(`create materialized view mv_to to mv_target as select id from base`);
	await db.query(
		`create materialized view mv_engine engine = MergeTree partition by toYYYYMM(createdAt) order by id as select id, createdAt, now() as d from base`,
	);
	const introspected = await fromDatabase(db);
	expect(introspected.tables.map((it) => it.name)).toEqual(['base', 'mv_target']);
	expect(introspected.views).toEqual([
		expect.objectContaining({
			name: 'base_view',
			materialized: false,
			definition: 'SELECT id, createdAt FROM default.base',
		}),
		expect.objectContaining({
			name: 'mv_engine',
			materialized: true,
			to: null,
			engine: 'MergeTree',
			orderBy: ['id'],
			partitionBy: ['toYYYYMM(createdAt)'],
			primaryKey: ['id'],
			definition: 'SELECT id, createdAt, now() AS d FROM default.base',
		}),
		expect.objectContaining({
			name: 'mv_to',
			materialized: true,
			to: 'mv_target',
			engine: null,
			orderBy: [],
			definition: 'SELECT id FROM default.base',
		}),
	]);
	expect(introspected.viewColumns).toEqual([
		{ view: 'base_view', name: 'id', type: 'UInt32' },
		{ view: 'base_view', name: 'createdAt', type: 'DateTime64(3)' },
		{ view: 'mv_engine', name: 'id', type: 'UInt32' },
		{ view: 'mv_engine', name: 'createdAt', type: 'DateTime64(3)' },
		{ view: 'mv_engine', name: 'd', type: 'DateTime' },
		{ view: 'mv_to', name: 'id', type: 'UInt32' },
	]);
});

test('fromDatabaseForDrizzle skips the migrations table', async () => {
	const { fromDatabaseForDrizzle } = await import('src/dialects/clickhouse/introspect');
	await db.query(`create table keep_me (id UInt32) engine = Memory`);
	await db.query(`create table __drizzle_migrations (id UInt64, hash String) engine = MergeTree order by id`);
	const introspected = await fromDatabaseForDrizzle(db, 'default', () => true, () => {}, () => {}, {
		table: '__drizzle_migrations',
		schema: 'drizzle',
	});
	expect(introspected.tables.map((it) => it.name)).toEqual(['keep_me']);
	expect(introspected.columns.map((it) => it.table)).toEqual(['keep_me']);
});

test('preserve casing roundtrip keeps original names', async () => {
	const { interimToDDL } = await import('src/dialects/clickhouse/ddl');
	const { ddlDiffDry } = await import('src/dialects/clickhouse/diff');
	const { ddlToTypeScript } = await import('src/dialects/clickhouse/typescript');
	const { fromDrizzleSchema, prepareFromSchemaFiles } = await import('src/dialects/clickhouse/drizzle');
	const { writeFileSync } = await import('node:fs');

	await db.query(
		`create table snake_case_table (snake_id UInt32, camelValue Nullable(String)) engine = MergeTree order by snake_id`,
	);
	const introspected = await fromDatabase(db);
	const { ddl: ddl1 } = interimToDDL(introspected);
	const ts = ddlToTypeScript(ddl1, introspected.viewColumns, 'preserve', 'clickhouse');
	const path = 'tests/clickhouse/tmp/preserve-schema.ts';
	writeFileSync(path, ts.file);
	const loaded = await prepareFromSchemaFiles([path]);
	const { schema, metadata } = fromDrizzleSchema(loaded.tables, loaded.views);
	const { ddl: ddl2 } = interimToDDL(schema);
	const { sqlStatements } = await ddlDiffDry(ddl1, ddl2, 'push', metadata);
	expect(sqlStatements).toEqual([]);
});
