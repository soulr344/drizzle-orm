import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import {
	array,
	bool,
	clickhouseSchema,
	clickhouseTable,
	dateTime64,
	int64,
	mergeTree,
	nested,
	string,
	uint32,
	uint64,
} from '~/clickhouse-core/index.ts';
import { inArray } from '~/sql/expressions/index.ts';
import { drizzle } from '~/clickhouse/driver.ts';
import { migrate } from '~/clickhouse/migrator.ts';
import { eq } from '~/sql/expressions/index.ts';
import { sql } from '~/sql/sql.ts';

const url = process.env['CLICKHOUSE_URL'];
const describeDb = url ? describe : describe.skip;

const users = clickhouseTable('m0_users', {
	id: uint32().notNull(),
	name: string().notNull(),
	nickname: string(),
	tags: array(string().notNull()),
	visits: uint64(),
	createdAt: dateTime64(),
}, (t) => ({
	engine: mergeTree(),
	orderBy: [t.id],
}));

const posts = clickhouseTable('m0_posts', {
	id: uint32().notNull(),
	userId: uint32().notNull(),
	title: string().notNull(),
}, (t) => ({
	engine: mergeTree(),
	orderBy: [t.id],
}));

describeDb('clickhouse integration', () => {
	const db = drizzle(url ?? 'http://localhost:18123');

	test('ddl, insert and select', async () => {
		await db.execute(sql`drop table if exists m0_users`);
		await db.execute(sql`
			create table m0_users (
				id UInt32,
				name String,
				nickname Nullable(String),
				tags Array(String),
				visits Nullable(UInt64),
				createdAt Nullable(DateTime64(3))
			) engine = MergeTree order by id
		`);

		await db.insert(users).values([
			{ id: 1, name: 'John', tags: ['a', 'b'], visits: 10 },
			{ id: 2, name: 'Jane', nickname: 'J', tags: [], visits: 20 },
		]);

		const rows = await db.select().from(users).orderBy(users.id);
		expect(rows).toHaveLength(2);
		expect(rows[0]!.id).toBe(1);
		expect(rows[0]!.name).toBe('John');
		expect(rows[0]!.tags).toEqual(['a', 'b']);
		expect(rows[0]!.nickname).toBeNull();
		expect(rows[1]!.nickname).toBe('J');

		const filtered = await db.select({ id: users.id, name: users.name }).from(users).where(eq(users.id, 2));
		expect(filtered).toEqual([{ id: 2, name: 'Jane' }]);

		const count = await db.$count(users);
		expect(count).toBe(2);
	});

	test('update and delete mutations', async () => {
		await db.update(users).set({ name: 'Johnny' }).where(eq(users.id, 1));
		const updated = await db.select({ name: users.name }).from(users).where(eq(users.id, 1));
		expect(updated).toEqual([{ name: 'Johnny' }]);

		await db.delete(users).where(eq(users.id, 2));
		const remaining = await db.select({ id: users.id }).from(users);
		expect(remaining).toEqual([{ id: 1 }]);
	});

	test('joins', async () => {
		await db.execute(sql`drop table if exists m0_posts`);
		await db.execute(sql`create table m0_posts (id UInt32, userId UInt32, title String) engine = MergeTree order by id`);
		await db.insert(users).values({ id: 100, name: 'JoinUser', tags: [] });
		await db.insert(posts).values([
			{ id: 1, userId: 100, title: 'Hello' },
			{ id: 2, userId: 100, title: 'World' },
		]);

		const rows = await db
			.select({ userName: users.name, postTitle: posts.title })
			.from(users)
			.innerJoin(posts, eq(users.id, posts.userId))
			.orderBy(posts.id);

		expect(rows).toEqual([
			{ userName: 'JoinUser', postTitle: 'Hello' },
			{ userName: 'JoinUser', postTitle: 'World' },
		]);

		await db.delete(users).where(eq(users.id, 100));
	});

	test('migrations', async () => {
		const folder = mkdtempSync(join(tmpdir(), 'drizzle-clickhouse-'));
		mkdirSync(join(folder, '20231114221320_m0'));
		writeFileSync(
			join(folder, '20231114221320_m0', 'migration.sql'),
			'CREATE TABLE IF NOT EXISTS m0_migration_test (id UInt32) ENGINE = MergeTree ORDER BY id;\n',
		);

		await db.execute(sql`drop table if exists __drizzle_migrations`);
		await db.execute(sql`drop table if exists m0_migration_test`);

		await migrate(db, { migrationsFolder: folder });

		const tables = await db.execute<{ name: string }>(
			sql`select name from system.tables where database = currentDatabase() and name = 'm0_migration_test'`,
		);
		expect(tables).toHaveLength(1);

		// running again is a no-op
		await migrate(db, { migrationsFolder: folder });
	});

	test('cte, set operators and subqueries', async () => {
		await db.execute(sql`drop table if exists m0_set`);
		await db.execute(sql`create table m0_set (id UInt32) engine = MergeTree order by id`);
		const nums = clickhouseTable('m0_set', { id: uint32().notNull() }, (t) => ({
			engine: mergeTree(),
			orderBy: [t.id],
		}));
		await db.insert(nums).values([{ id: 1 }, { id: 2 }, { id: 2 }]);

		const sq = db.$with('m0_sq').as(
			db.select({ id: nums.id }).from(nums).where(eq(nums.id, 1)),
		);
		expect(await db.with(sq).select().from(sq)).toEqual([{ id: 1 }]);

		const unionAllRows = await db
			.select({ id: nums.id })
			.from(nums)
			.where(eq(nums.id, 1))
			.unionAll(db.select({ id: nums.id }).from(nums).where(eq(nums.id, 2)))
			.orderBy(nums.id)
			.limit(10);
		expect(unionAllRows).toEqual([{ id: 1 }, { id: 2 }, { id: 2 }]);

		const unionRows = await db
			.select({ id: nums.id })
			.from(nums)
			.union(db.select({ id: nums.id }).from(nums))
			.orderBy(nums.id);
		expect(unionRows).toEqual([{ id: 1 }, { id: 2 }]);

		const intersectRows = await db
			.select({ id: nums.id })
			.from(nums)
			.where(eq(nums.id, 1))
			.intersect(db.select({ id: nums.id }).from(nums).where(eq(nums.id, 1)));
		expect(intersectRows).toEqual([{ id: 1 }]);

		const exceptRows = await db
			.select({ id: nums.id })
			.from(nums)
			.except(db.select({ id: nums.id }).from(nums).where(eq(nums.id, 1)));
		expect(exceptRows).toEqual([{ id: 2 }]);

		const sq2 = db.select({ id: nums.id }).from(nums).where(eq(nums.id, 2)).as('m0_sq2');
		const subRows = await db.select({ id: sq2.id }).from(sq2).orderBy(sq2.id).limit(1);
		expect(subRows).toEqual([{ id: 2 }]);
	});

	test('nested columns roundtrip', async () => {
		await db.execute(sql`drop table if exists m0_nested`);
		await db.execute(sql`
			create table m0_nested (
				id UInt32,
				items Nested(a UInt32, b String)
			) engine = MergeTree order by id
		`);
		const nestedTable = clickhouseTable('m0_nested', {
			id: uint32().notNull(),
			items: nested({ a: uint32().notNull(), b: string().notNull() }),
		}, (t) => ({ engine: mergeTree(), orderBy: [t.id] }));

		await db.insert(nestedTable).values([
			{ id: 1, items: [{ a: 1, b: 'x' }, { a: 2, b: 'y' }] },
			{ id: 2, items: [] },
		]);

		expect(await db.select().from(nestedTable).orderBy(nestedTable.id)).toEqual([
			{ id: 1, items: [{ a: 1, b: 'x' }, { a: 2, b: 'y' }] },
			{ id: 2, items: [] },
		]);
		expect(await db.select({ items: nestedTable.items }).from(nestedTable).orderBy(nestedTable.id)).toEqual([
			{ items: [{ a: 1, b: 'x' }, { a: 2, b: 'y' }] },
			{ items: [] },
		]);

		await db.update(nestedTable).set({ items: [{ a: 9, b: 'z' }] }).where(eq(nestedTable.id, 1));
		expect(await db.select().from(nestedTable).orderBy(nestedTable.id)).toEqual([
			{ id: 1, items: [{ a: 9, b: 'z' }] },
			{ id: 2, items: [] },
		]);
	});

	test('schema helper and parameter inference', async () => {
		await db.execute(sql`drop database if exists m0_analytics`);
		await db.execute(sql`create database m0_analytics`);
		const analytics = clickhouseSchema('m0_analytics');
		const events = analytics.table('events', {
			id: uint32().notNull(),
			active: bool().notNull(),
			values: array(int64().notNull()),
			createdAt: dateTime64().notNull(),
		}, (t) => ({
			engine: mergeTree(),
			orderBy: [t.id],
		}));
		await db.execute(sql`create table m0_analytics.events (id UInt32, active Bool, values Array(Int64), createdAt DateTime64(3)) engine = MergeTree order by id`);
		await db.insert(events).values({
			id: 1,
			active: true,
			values: [10, 20],
			createdAt: '2024-01-02 03:04:05',
		});
		await db.insert(events).values({
			id: 2,
			active: false,
			values: [30],
			createdAt: '2024-01-03 03:04:05',
		});
		const rows = await db
			.select({ id: events.id })
			.from(events)
			.where(eq(events.active, true))
			.orderBy(events.id);
		expect(rows).toEqual([{ id: 1 }]);
		const byIds = await db
			.select({ id: events.id })
			.from(events)
			.where(inArray(events.id, [1, 2]))
			.orderBy(events.id);
		expect(byIds).toEqual([{ id: 1 }, { id: 2 }]);
		await db.execute(sql`drop database m0_analytics`);
	});

});
