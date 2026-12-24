import { sql } from 'drizzle-orm';
import {
	aggregateFunction,
	array,
	clickhouseIndex,
	clickhouseProjection,
	bFloat16,
	bool,
	clickhouseMaterializedView,
	clickhouseTable,
	clickhouseView,
	customType,
	date,
	date32,
	dateTime,
	dateTime64,
	decimal,
	dynamic,
	enum16,
	enum8,
	fixedString,
	float32,
	float64,
	int128,
	int16,
	int256,
	int32,
	int64,
	int8,
	ipv4,
	ipv6,
	json,
	lowCardinality,
	log,
	map,
	memory,
	mergeTree,
	multiPolygon,
	nested,
	nothing,
	point,
	polygon,
	replacingMergeTree,
	ring,
	simpleAggregateFunction,
	string,
	time,
	time64,
	tuple,
	uint128,
	uint16,
	uint256,
	uint32,
	uint64,
	uint8,
	uuid,
	variant,
} from 'drizzle-orm/clickhouse-core';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { fromDatabase } from 'src/dialects/clickhouse/introspect';
import { diff, diffIntrospect, prepareTestDatabase, push, TestDatabase } from './mocks';

// @vitest-environment-options {"max-concurrency":1}

let _: TestDatabase;
let db: TestDatabase['db'];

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

test('create tables, a view and a materialized view and read their data', async () => {
	const users = clickhouseTable('users', {
		id: uint32().notNull(),
		name: string(),
		createdAt: dateTime64().notNull().default(sql`now()`),
	}, (t) => ({
		engine: mergeTree(),
		orderBy: [t.id],
		comment: 'users table',
	}));
	const target = clickhouseTable('user_counts', {
		id: uint32().notNull(),
	}, (t) => ({
		engine: mergeTree(),
		orderBy: [t.id],
	}));
	const view = clickhouseView('active_users').as((qb) =>
		qb.select({ id: users.id, name: users.name }).from(users)
	);
	const mv = clickhouseMaterializedView('user_counts_mv')
		.to(target)
		.as((qb) => qb.select({ id: users.id }).from(users));

	const schema = { users, target, view, mv };
	const { sqlStatements } = await push({ db, to: schema });
	expect(sqlStatements.length).toBeGreaterThan(0);

	await db.query(`INSERT INTO users (id, name, createdAt) VALUES (1, 'a', now()), (2, 'b', now())`);
	expect(await db.query(`SELECT id, name FROM active_users ORDER BY id`)).toEqual([
		{ id: 1, name: 'a' },
		{ id: 2, name: 'b' },
	]);
	// Materialized view with TO target is filled on insert into the source table.
	expect(await db.query(`SELECT id FROM user_counts ORDER BY id`)).toEqual([{ id: 1 }, { id: 2 }]);
});

test('alter columns, table settings, ttl and comment', async () => {
	const before = clickhouseTable('evolve', {
		id: uint32().notNull(),
		name: string(),
		oldCol: uint32(),
		createdAt: dateTime64().notNull().default(sql`now()`),
		ttlCol: date().notNull().ttl(sql`ttlCol + INTERVAL 1 DAY`),
	}, (t) => ({
		engine: mergeTree(),
		orderBy: [t.id],
		ttl: sql`${t.createdAt} + INTERVAL 1 DAY`,
		settings: { allow_nullable_key: 1 },
		comment: 'old',
	}));
	await push({ db, to: { evolve: before } });

	const after = clickhouseTable('evolve', {
		id: uint32().notNull(),
		name: string().notNull().default('x'),
		newCol: uint64().notNull().default(7),
		createdAt: dateTime64().notNull().default(sql`now()`),
		ttlCol: date().notNull().ttl(sql`ttlCol + INTERVAL 2 DAY`),
		codecCol: string().notNull().codec('ZSTD(1)'),
	}, (t) => ({
		engine: mergeTree(),
		orderBy: [t.id],
		ttl: sql`${t.createdAt} + INTERVAL 2 DAY`,
		settings: { allow_nullable_key: 0 },
		comment: 'new',
	}));
	const { sqlStatements } = await push({ db, to: { evolve: after } });
	expect(sqlStatements.some((it) => it.includes('MODIFY COLUMN `name`'))).toBe(true);
	expect(sqlStatements.some((it) => it.includes('ADD COLUMN `newCol`'))).toBe(true);
	expect(sqlStatements.some((it) => it.includes('DROP COLUMN `oldCol`'))).toBe(true);
	expect(sqlStatements.some((it) => it.includes('MODIFY SETTING allow_nullable_key = 0'))).toBe(true);
	expect(sqlStatements.some((it) => it.includes('MODIFY TTL plus(createdAt, toIntervalDay(2))'))).toBe(true);
	expect(sqlStatements.some((it) => it.includes("MODIFY COMMENT 'new'"))).toBe(true);

	// Removing a setting uses RESET SETTING.
	const withoutSetting = clickhouseTable('evolve', {
		id: uint32().notNull(),
		name: string().notNull().default('x'),
		newCol: uint64().notNull().default(7),
		createdAt: dateTime64().notNull().default(sql`now()`),
		ttlCol: date().notNull().ttl(sql`ttlCol + INTERVAL 2 DAY`),
		codecCol: string().notNull().codec('ZSTD(1)'),
	}, (t) => ({
		engine: mergeTree(),
		orderBy: [t.id],
		ttl: sql`${t.createdAt} + INTERVAL 2 DAY`,
		comment: 'new',
	}));
	const { sqlStatements: resetSql } = await push({ db, to: { evolve: withoutSetting } });
	expect(resetSql).toContain('ALTER TABLE `evolve` RESET SETTING allow_nullable_key;');
});

test('rename table, column and view', async () => {
	const initialTable = clickhouseTable('people', {
		id: uint32().notNull(),
		oldName: string(),
	}, (t) => ({ engine: mergeTree(), orderBy: [t.id] }));
	const initialView = clickhouseView('people_view')
		.as((qb) => qb.select({ id: initialTable.id }).from(initialTable));
	await push({ db, to: { initialTable, initialView } });

	const renamedTable = clickhouseTable('users2', {
		id: uint32().notNull(),
		oldName: string(),
	}, (t) => ({ engine: mergeTree(), orderBy: [t.id] }));
	const renamedView = clickhouseView('users2_view')
		.as((qb) => qb.select({ id: renamedTable.id }).from(renamedTable));
	const { sqlStatements: tableRenameSql } = await push({
		db,
		to: { renamedTable, renamedView },
		renames: ['people->users2', 'people_view->users2_view'],
	});
	expect(tableRenameSql).toEqual([
		'RENAME TABLE `people` TO `users2`;',
		'RENAME TABLE `people_view` TO `users2_view`;',
	]);
	expect(await db.query(`SELECT 1 FROM system.tables WHERE database = 'default' AND name = 'users2'`)).toHaveLength(1);
	expect(await db.query(`SELECT 1 FROM system.tables WHERE database = 'default' AND name = 'users2_view'`)).toHaveLength(1);

	const columnRenamed = clickhouseTable('users2', {
		id: uint32().notNull(),
		newName: string(),
	}, (t) => ({ engine: mergeTree(), orderBy: [t.id] }));
	const renamedColumnView = clickhouseView('users2_view')
		.as((qb) => qb.select({ id: columnRenamed.id }).from(columnRenamed));
	const { sqlStatements: columnRenameSql } = await push({
		db,
		to: { columnRenamed, renamedColumnView },
		renames: ['users2.oldName->users2.newName'],
	});
	expect(columnRenameSql).toEqual(['ALTER TABLE `users2` RENAME COLUMN `oldName` TO `newName`;']);
	expect(
		await db.query(
			`SELECT name FROM system.columns WHERE database = 'default' AND table = 'users2' ORDER BY position`,
		),
	).toEqual([{ name: 'id' }, { name: 'newName' }]);
});

test('view diff, drop, and materialized view config changes', async () => {
	const table = clickhouseTable('vt', {
		id: uint32().notNull(),
	}, (t) => ({ engine: mergeTree(), orderBy: [t.id] }));
	const view = clickhouseView('vv').as((qb) => qb.select({ id: table.id }).from(table));
	const changedView = clickhouseView('vv')
		.as((qb) => qb.select({ id: table.id }).from(table).where(sql`${table.id} = 1`));

	const { sqlStatements: definitionSql } = await diff(
		{ table, view },
		{ table, changedView: changedView },
		[],
	);
	// different key: view added, previous view dropped
	expect(definitionSql).toContain('DROP VIEW IF EXISTS `vv`;');

	const { sqlStatements: alterDefSql } = await diff(
		{ table, view },
		{ table, view: changedView },
		[],
	);
	expect(alterDefSql).toEqual([
		'DROP VIEW IF EXISTS `vv`;',
		'CREATE VIEW `vv` AS select `id` from `vt` where `vt`.`id` = 1;',
	]);

	await push({ db, to: { table, view } });
	// push ignores a definition-only change, as ClickHouse rewrites view definitions on storage.
	expect(await push({ db, to: { table, view: changedView } })).toEqual(expect.objectContaining({ sqlStatements: [] }));

	const mv = clickhouseMaterializedView('vv_mv')
		.engine(replacingMergeTree())
		.orderBy(table.id)
		.as((qb) => qb.select({ id: table.id }).from(table));
	const { sqlStatements: createMv } = await push({ db, to: { table, view, vvMv: mv } });
	expect(createMv).toEqual([
		'CREATE MATERIALIZED VIEW `vv_mv` ENGINE = ReplacingMergeTree() ORDER BY (id) AS select `id` from `vt`;',
	]);

	// Dropping a view and a materialized view.
	const { sqlStatements: dropViews } = await push({ db, to: { table } });
	expect(dropViews).toEqual([
		'DROP VIEW IF EXISTS `vv`;',
		'DROP VIEW IF EXISTS `vv_mv`;',
	]);
});

test('all column types roundtrip through pull', async () => {
	const custom = customType<{ data: string; driverData: string }>({
		dataType: () => 'Decimal(18, 4)',
	});
	const allTypes = clickhouseTable('all_types', {
		u8: uint8().notNull(),
		u16: uint16().notNull(),
		u32: uint32().notNull(),
		u64: uint64().notNull(),
		i8: int8().notNull(),
		i16: int16().notNull(),
		i32: int32().notNull(),
		i64: int64().notNull(),
		u128: uint128().notNull(),
		u256: uint256().notNull(),
		i128: int128().notNull(),
		i256: int256().notNull(),
		f32: float32().notNull(),
		f64: float64().notNull(),
		bf: bFloat16().notNull(),
		dec: decimal({ precision: 10, scale: 2 }).notNull(),
		s: string().notNull(),
		fs: fixedString({ length: 5 }).notNull(),
		lc: lowCardinality(string().notNull()).notNull(),
		e8: enum8({ a: 1, b: 2 }).notNull(),
		e16: enum16({ x: 100 }).notNull(),
		d: date().notNull(),
		d32: date32().notNull(),
		dt: dateTime().notNull(),
		dtTz: dateTime({ timezone: 'UTC' }).notNull(),
		dt64: dateTime64().notNull(),
		dt64p: dateTime64({ precision: 6, timezone: 'Europe/Berlin' }).notNull(),
		tm: time().notNull(),
		tm64: time64({ precision: 6 }).notNull(),
		u: uuid().notNull(),
		bl: bool().notNull(),
		i4: ipv4().notNull(),
		i6: ipv6().notNull(),
		j: json().notNull(),
		arr: array(string().notNull()).notNull(),
		arrN: array(string()).notNull(),
		mp: map(string().notNull(), uint32().notNull()).notNull(),
		tup: tuple(uint32().notNull(), string()).notNull(),
		nst: nested({ a: uint32().notNull(), b: string() }),
		vr: variant(uint32().notNull(), string().notNull()).notNull(),
		dyn: dynamic().notNull(),
		pt: point().notNull(),
		rg: ring().notNull(),
		pg: polygon().notNull(),
		mpg: multiPolygon().notNull(),
		agg: aggregateFunction('uniq', uint32().notNull()).notNull(),
		sagg: simpleAggregateFunction('sum', uint64().notNull()).notNull(),
		cust: custom('cust').notNull(),
	}, (t) => ({ engine: mergeTree(), orderBy: [t.u32] }));

	// `nothing()` cannot be a table column, but is a valid type inside expressions; skip it here.
	void nothing;

	const view = clickhouseView('all_types_view')
		.as((qb) => qb.select({ u32: allTypes.u32, s: allTypes.s }).from(allTypes));
	const mv = clickhouseMaterializedView('all_types_mv')
		.engine(mergeTree())
		.orderBy(allTypes.u32)
		.as((qb) => qb.select({ u32: allTypes.u32 }).from(allTypes));

	const res = await diffIntrospect(db, { allTypes, view, mv }, 'all-types');
	expect(res.pullErrors).toEqual([]);
	expect(res.regenerateErrors).toEqual([]);
	expect(res.initSqlStatements.length).toBeGreaterThan(0);
	expect(res.pushSqlStatements).toEqual([]);
	expect(res.generateSqlStatements).toEqual([]);
	expect(res.relationsError).toBeNull();
});

test('nested columns and views with existing schema roundtrip', async () => {
	const t = clickhouseTable('nested_type', {
		id: uint32().notNull(),
		items: nested({ sku: string().notNull(), qty: uint32().notNull() }),
	}, (x) => ({ engine: mergeTree(), orderBy: [x.id] }));
	const view = clickhouseView('nested_view')
		.as((qb) => qb.select({ id: t.id }).from(t));
	const res = await diffIntrospect(db, { t, view }, 'nested-type');
	expect(res.pushSqlStatements).toEqual([]);
	expect(res.generateSqlStatements).toEqual([]);
});

test('empty schema and push no-op', async () => {
	const res = await push({ db, to: {} });
	expect(res.sqlStatements).toEqual([]);
});

test('push normalizes expressions rewritten by ClickHouse', async () => {
	const t = clickhouseTable('expr_t', {
		id: uint32().notNull(),
		a: uint32().default(sql`id+1`),
		b: uint32().default(sql`case when id>0 then id*2 else -id end`),
		d: date().notNull().ttl(sql`d+INTERVAL 1 DAY`),
	}, (x) => ({
		engine: mergeTree(),
		orderBy: [x.id],
		ttl: sql`d+INTERVAL 1 DAY`,
		comment: 'expressions',
	}));
	const first = await push({ db, to: { exprT: t } });
	expect(first.sqlStatements).toHaveLength(1);
	// ClickHouse stores `a` as `plus(id, 1)` / `b` as `multiIf(...)`; push compares them through
	// EXPLAIN SYNTAX, so no subsequent change is reported.
	const second = await push({ db, to: { exprT: t } });
	expect(second.sqlStatements).toEqual([]);
});

test('engine arguments roundtrip through pull', async () => {
	const dedup = clickhouseTable('dedup', {
		id: uint32().notNull(),
		version: uint32().notNull(),
	}, (t) => ({
		engine: replacingMergeTree(t.version),
		orderBy: [t.id],
	}));
	const res = await diffIntrospect(db, { dedup }, 'engine-args');
	expect(res.pushSqlStatements).toEqual([]);
	expect(res.generateSqlStatements).toEqual([]);
});

test('multi-column partition, sort, primary and sample keys roundtrip', async () => {
	const t = clickhouseTable('keys_t', {
		a: uint32().notNull(),
		b: uint32().notNull(),
		c: string().notNull(),
	}, (x) => ({
		engine: mergeTree(),
		partitionBy: [x.a, x.b],
		orderBy: [x.a, x.b],
		primaryKey: [x.a],
		sampleBy: [x.a],
	}));
	const res = await push({ db, to: { keysT: t } });
	expect(res.sqlStatements).toHaveLength(1);
	expect(await db.query(
		`SELECT partition_key, sorting_key, primary_key, sampling_key FROM system.tables WHERE database = 'default' AND name = 'keys_t'`,
	)).toEqual([{
		partition_key: '(a, b)',
		sorting_key: 'a, b',
		primary_key: '(a)',
		sampling_key: '(a)',
	}]);
});

test('engines without key clauses omit ORDER BY', async () => {
	const mem = clickhouseTable('mem_t', { id: uint32().notNull() }, () => ({ engine: memory() }));
	const logTable = clickhouseTable('log_t', { id: uint32().notNull() }, () => ({ engine: log() }));
	const { sqlStatements } = await push({ db, to: { mem, logTable } });
	expect(sqlStatements).toEqual([
		'CREATE TABLE `mem_t` (\n\t`id` UInt32\n) ENGINE = Memory();',
		'CREATE TABLE `log_t` (\n\t`id` UInt32\n) ENGINE = Log();',
	]);
});

test('column comments, data skipping indexes and projections', async () => {
	const t = clickhouseTable('idx_t', {
		id: uint32().notNull(),
		name: string().comment('user name'),
		age: uint32(),
	}, (x) => ({
		engine: mergeTree(),
		orderBy: [x.id],
		indexes: [
			clickhouseIndex('idx_name', x.name, 'bloom_filter(0.01)', 4),
			clickhouseIndex('idx_age_expr', sql`${x.age} + 1`, 'minmax', 1),
		],
		projections: [
			clickhouseProjection('p_by_name', sql`select name, count() group by name`),
		],
	}));
	const { sqlStatements } = await push({ db, to: { t } });
	expect(sqlStatements).toEqual([
		'CREATE TABLE `idx_t` (\n'
		+ '\t`id` UInt32,\n'
		+ "\t`name` Nullable(String) COMMENT 'user name',\n"
		+ '\t`age` Nullable(UInt32),\n'
		+ '\tINDEX `idx_name` name TYPE bloom_filter(0.01) GRANULARITY 4,\n'
		+ '\tINDEX `idx_age_expr` plus(age, 1) TYPE minmax GRANULARITY 1,\n'
		+ '\tPROJECTION `p_by_name` (SELECT name, count() GROUP BY name)\n'
		+ ') ENGINE = MergeTree()\n'
		+ 'ORDER BY (id);',
	]);

	const introspected = await fromDatabase(db);
	expect(introspected.columns.find((it) => it.name === 'name')?.comment).toBe('user name');
	expect(introspected.indexes).toEqual([
		expect.objectContaining({ table: 'idx_t', name: 'idx_age_expr', expression: 'plus(age, 1)', type: 'minmax', granularity: 1 }),
		expect.objectContaining({ table: 'idx_t', name: 'idx_name', expression: 'name', type: 'bloom_filter(0.01)', granularity: 4 }),
	]);
	expect(introspected.projections).toEqual([
		{ entityType: 'projections', table: 'idx_t', name: 'p_by_name', definition: 'SELECT name, count() GROUP BY name' },
	]);

	const changed = clickhouseTable('idx_t', {
		id: uint32().notNull(),
		name: string().comment('new comment'),
		age: uint32(),
	}, (x) => ({
		engine: mergeTree(),
		orderBy: [x.id],
		indexes: [
			clickhouseIndex('idx_name', x.name, 'bloom_filter(0.02)', 4),
			clickhouseIndex('idx_age', x.age, 'minmax', 1),
		],
		projections: [
			clickhouseProjection('p_by_age', sql`select age, count() group by age`),
		],
	}));
	const { sqlStatements: altered } = await push({ db, to: { t: changed } });
	expect(altered).toEqual([
		"ALTER TABLE `idx_t` MODIFY COLUMN `name` Nullable(String) COMMENT 'new comment';",
		'ALTER TABLE `idx_t` DROP INDEX `idx_age_expr`;',
		'ALTER TABLE `idx_t` ADD INDEX `idx_age` age TYPE minmax GRANULARITY 1;',
		'ALTER TABLE `idx_t` DROP INDEX `idx_name`;',
		'ALTER TABLE `idx_t` ADD INDEX `idx_name` name TYPE bloom_filter(0.02) GRANULARITY 4;',
		'ALTER TABLE `idx_t` DROP PROJECTION `p_by_name`;',
		'ALTER TABLE `idx_t` ADD PROJECTION `p_by_age` (SELECT age, count() GROUP BY age);',
	]);
	expect(await db.query(`SELECT name FROM system.data_skipping_indices WHERE table = 'idx_t' ORDER BY name`)).toEqual([
		{ name: 'idx_age' },
		{ name: 'idx_name' },
	]);
	expect(await db.query(`SELECT name FROM system.projections WHERE table = 'idx_t'`)).toEqual([{ name: 'p_by_age' }]);
});

test('indexes, projections and column comments pull roundtrip', async () => {
	const t = clickhouseTable('idx_roundtrip', {
		id: uint32().notNull(),
		name: string().comment('user name'),
		age: uint32(),
	}, (x) => ({
		engine: mergeTree(),
		orderBy: [x.id],
		indexes: [
			clickhouseIndex('idx_name', x.name, 'bloom_filter(0.01)', 4),
			clickhouseIndex('idx_age_expr', sql`${x.age} + 1`, 'minmax', 1),
		],
		projections: [
			clickhouseProjection('p_by_name', sql`select name, count() group by name`),
		],
	}));
	await diffIntrospect(db, { t }, 'index_roundtrip');
});
