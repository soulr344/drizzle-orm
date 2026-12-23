import { describe, expect, test } from 'vitest';
import {
	array,
	bFloat16,
	clickhouseTable,
	clickhouseMaterializedView,
	clickhouseView,
	dateTime64,
	dynamic,
	enum8,
	enum16,
	ipv4,
	json,
	lowCardinality,
	map,
	mergeTree,
	nested,
	nothing,
	point,
	string,
	time,
	time64,
	tuple,
	uint32,
	uint64,
	uint128,
	variant,
} from '~/clickhouse-core/index.ts';
import { getTableConfig } from '~/clickhouse-core/utils.ts';
import { getViewConfig } from '~/clickhouse-core/utils.ts';
import { getTableName } from '~/table.ts';
import { drizzle } from '~/clickhouse/driver.ts';
import { eq } from '~/sql/expressions/index.ts';
import { sql } from '~/sql/sql.ts';

const users = clickhouseTable('users', {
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

const posts = clickhouseTable('posts', {
	id: uint32().notNull(),
	userId: uint32().notNull(),
	title: string().notNull(),
}, (t) => ({
	engine: mergeTree(),
	orderBy: [t.id],
}));

describe('clickhouse core', () => {
	test('table config', () => {
		const config = getTableConfig(users);
		expect(config.name).toBe('users');
		expect(config.engine?.name).toBe('MergeTree');
		expect(config.orderBy?.length).toBe(1);
		expect(config.columns.length).toBe(6);
	});

	test('column sql types', () => {
		expect(users.id.getSQLType()).toBe('UInt32');
		expect(users.nickname.getSQLType()).toBe('Nullable(String)');
		expect(users.tags.getSQLType()).toBe('Array(String)');
		expect(users.createdAt.getSQLType()).toBe('Nullable(DateTime64(3))');
	});

	test('select sql', () => {
		const db = drizzle.mock();
		const query = db.select().from(users).where(eq(users.id, 1)).orderBy(users.id).limit(10);
		const { sql: querySql, params } = query.toSQL();
		expect(querySql).toBe(
			'select `id`, `name`, `nickname`, `tags`, `visits`, `createdAt` from `users` where `users`.`id` = {p0:Int64} order by `users`.`id` limit 10',
		);
		expect(params).toEqual([1]);
	});

	test('select with custom fields', () => {
		const db = drizzle.mock();
		const query = db.select({ id: users.id, upper: sql<string>`upper(${users.name})` }).from(users);
		expect(query.toSQL().sql).toBe('select `id`, upper(`name`) from `users`');
	});

	test('more column sql types', () => {
		const typesTable = clickhouseTable('types', {
			e8: enum8({ a: 1, b: 2 }).notNull(),
			e16: enum16({ x: 10 }).notNull(),
			m: map(string().notNull(), uint32().notNull()),
			tup: tuple(uint32().notNull(), string().notNull()),
			j: json<{ a: number }>(),
			ip: ipv4(),
			codec: string().notNull().codec('ZSTD(1)'),
			materialized: uint32().materialized(sql`1`),
		});
		expect(typesTable.e8.getSQLType()).toBe("Enum8('a' = 1, 'b' = 2)");
		expect(typesTable.e16.getSQLType()).toBe("Enum16('x' = 10)");
		expect(typesTable.m.getSQLType()).toBe('Map(String, UInt32)');
		expect(typesTable.tup.getSQLType()).toBe('Tuple(UInt32, String)');
		expect(typesTable.j.getSQLType()).toBe('Nullable(JSON)');
		expect(typesTable.ip.getSQLType()).toBe('Nullable(IPv4)');
		expect(typesTable.codec.codec).toEqual(['ZSTD(1)']);
		expect(typesTable.materialized.defaultKind).toBe('materialized');
	});

	test('complex column sql types', () => {
		const t = clickhouseTable('complex', {
			big: uint128().notNull(),
			v: variant(uint32().notNull(), string().notNull()),
			d: dynamic(),
			n: nothing(),
			nestedCol: nested({ a: uint32().notNull(), b: string().notNull() }),
			p: point(),
		});
		expect(t.big.getSQLType()).toBe('UInt128');
		expect(t.v.getSQLType()).toBe('Variant(UInt32, String)');
		expect(t.d.getSQLType()).toBe('Dynamic');
		expect(t.n.getSQLType()).toBe('Nullable(Nothing)');
		expect(t.nestedCol.getSQLType()).toBe('Nested(a UInt32, b String)');
		expect(t.p.getSQLType()).toBe('Point');
	});

	test('time and bfloat16 sql types', () => {
		const t = clickhouseTable('time_types', {
			t: time(),
			t64: time64({ precision: 6 }),
			bf: bFloat16(),
		});
		expect(t.t.getSQLType()).toBe('Nullable(Time)');
		expect(t.t64.getSQLType()).toBe('Nullable(Time64(6))');
		expect(t.bf.getSQLType()).toBe('Nullable(BFloat16)');
	});

	test('view sql', () => {
		const activeUsers = clickhouseView('active_users').as((qb) =>
			qb.select({ id: users.id, name: users.name }).from(users)
		);
		const db = drizzle.mock();
		const query = db.select({ id: activeUsers.id }).from(activeUsers).where(eq(activeUsers.id, 1));
		expect(query.toSQL().sql).toBe(
			'select `id` from `active_users` where `active_users`.`id` = {p0:Int64}',
		);

		const all = db.select().from(activeUsers);
		expect(all.toSQL().sql).toBe('select `id`, `name` from `active_users`');
	});

	test('materialized view config', () => {
		const mv = clickhouseMaterializedView('mv_daily')
			.engine(mergeTree())
			.orderBy(users.id)
			.partitionBy(users.createdAt)
			.to(users)
			.as((qb) => qb.select({ id: users.id }).from(users));
		const config = getViewConfig(mv);
		expect(config.materialized).toBe(true);
		expect(config.engine?.name).toBe('MergeTree');
		expect(config.orderBy?.length).toBe(1);
		expect(config.partitionBy?.length).toBe(1);
		expect(config.to && getTableName(config.to)).toBe('users');
	});

	test('join sql', () => {
		const db = drizzle.mock();
		const query = db
			.select({ userName: users.name, postTitle: posts.title })
			.from(users)
			.leftJoin(posts, eq(users.id, posts.userId))
			.where(eq(users.id, 1));
		expect(query.toSQL().sql).toBe(
			'select `users`.`name`, `posts`.`title` from `users` left join `posts` on `users`.`id` = `posts`.`userId` where `users`.`id` = {p0:Int64}',
		);
	});

	test('low cardinality sql type', () => {
		const lc = clickhouseTable('lc', { value: lowCardinality(string().notNull()) });
		expect(lc.value.getSQLType()).toBe('LowCardinality(String)');
	});

	test('insert sql', () => {
		const db = drizzle.mock();
		const query = db.insert(users).values({ id: 1, name: 'John', tags: ['a', 'b'] });
		expect(query.toSQL().sql).toBe(
			'insert into `users` (`id`, `name`, `nickname`, `tags`, `visits`, `createdAt`) values ({p0:Int64}, {p1:String}, default, {p2:Array(String)}, default, default)',
		);
	});

	test('update sql', () => {
		const db = drizzle.mock();
		const query = db.update(users).set({ name: 'Jane' }).where(eq(users.id, 1));
		expect(query.toSQL().sql).toBe(
			'alter table `users` update `name` = {p0:String} where `users`.`id` = {p1:Int64} settings mutations_sync = 1',
		);
	});

	test('delete sql', () => {
		const db = drizzle.mock();
		const query = db.delete(users).where(eq(users.id, 1));
		expect(query.toSQL().sql).toBe('delete from `users` where `users`.`id` = {p0:Int64}');
	});

	test('count sql', () => {
		const db = drizzle.mock();
		const query = db.$count(users, eq(users.id, 1));
		expect(db.dialect.sqlToQuery(query.getSQL()).sql).toBe(
			'(select count(*) from `users` where `users`.`id` = {p0:Int64})',
		);
	});
});
