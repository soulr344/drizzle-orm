import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import {
	array,
	clickhouseTable,
	dateTime64,
	mergeTree,
	string,
	uint32,
	uint64,
} from '~/clickhouse-core/index.ts';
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
		mkdirSync(join(folder, 'meta'));
		writeFileSync(
			join(folder, 'meta', '_journal.json'),
			JSON.stringify({
				version: '7',
				dialect: 'clickhouse',
				entries: [{ idx: 0, version: '7', when: 1700000000000, tag: '0000_m0', breakpoints: true }],
			}),
		);
		writeFileSync(
			join(folder, '0000_m0.sql'),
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
});
