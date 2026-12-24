import { describe, expect, test } from 'vitest';
import {
	aggregateFunction,
	array,
	bFloat16,
	clickhouseIndex,
	clickhouseProjection,
	clickhouseSchema,
	clickhouseTable,
	clickhouseMaterializedView,
	clickhouseView,
	dateTime64,
	dynamic,
	float32,
	enum8,
	enum16,
	ipv4,
	json,
	lineString,
	lowCardinality,
	map,
	mergeTree,
	multiLineString,
	nested,
	nothing,
	point,
	qbit,
	simpleAggregateFunction,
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
import { alias } from '~/clickhouse-core/alias.ts';
import { ClickHouseDialect } from '~/clickhouse-core/dialect.ts';
import { getViewConfig } from '~/clickhouse-core/utils.ts';
import { union, unionAll, intersect, except } from '~/clickhouse-core/index.ts';
import { inArray } from '~/sql/expressions/index.ts';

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
		expect(typesTable.codec.codec).toBe('ZSTD(1)');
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

	test('aggregate columns are never wrapped in Nullable', () => {
		const t = clickhouseTable('agg', {
			agg: aggregateFunction('uniq', uint32().notNull()),
			simple: simpleAggregateFunction('sum', uint64().notNull()),
		});
		expect(t.agg.getSQLType()).toBe('AggregateFunction(uniq, UInt32)');
		expect(t.simple.getSQLType()).toBe('SimpleAggregateFunction(sum, UInt64)');
	});

	test('additional geo, qbit and engine helpers', () => {
		const t = clickhouseTable('extra_types', {
			ls: lineString(),
			mls: multiLineString(),
			qb: qbit(float32(), 128),
		});
		expect(t.ls.getSQLType()).toBe('LineString');
		expect(t.mls.getSQLType()).toBe('MultiLineString');
		expect(t.qb.getSQLType()).toBe('QBit(Float32, 128)');
	});

	test('schema helper, column comments, indexes and projections config', () => {
		const analytics = clickhouseSchema('analytics');
		const events = analytics.table('events', {
			id: uint32().notNull().comment('event id'),
			name: string(),
		}, (t) => ({
			engine: mergeTree(),
			orderBy: [t.id],
			indexes: [clickhouseIndex('idx_name', t.name, 'bloom_filter(0.01)', 4)],
			projections: [clickhouseProjection('p_by_name', sql`SELECT name, count() GROUP BY name`)],
		}));
		const config = getTableConfig(events);
		expect(config.schema).toBe('analytics');
		expect(config.indexes).toHaveLength(1);
		expect(config.projections).toHaveLength(1);
		expect(events.id.comment).toBe('event id');
		const view = analytics.view('active').as((qb) => qb.select({ id: events.id }).from(events));
		expect(getViewConfig(view).schema).toBe('analytics');
		const materialized = analytics.materializedView('active_mv', { id: uint32().notNull() })
			.engine(mergeTree())
			.as(sql`select id from analytics.events`);
		expect(getViewConfig(materialized)).toEqual(expect.objectContaining({
			schema: 'analytics',
			name: 'active_mv',
			materialized: true,
		}));
		const db = drizzle.mock();
		expect(db.select().from(events).toSQL().sql).toBe(
			'select `id`, `name` from `analytics`.`events`',
		);
		expect(db.select({ id: view.id }).from(view).toSQL().sql).toBe(
			'select `id` from `analytics`.`active`',
		);
	});

	test('cte, set operations, subquery alias and dynamic select sql', () => {
		const db = drizzle.mock();
		const sq = db.$with('sq').as(db.select({ id: users.id }).from(users).where(eq(users.id, 1)));
		const withQuery = db.with(sq).select().from(sq);
		expect(withQuery.toSQL().sql).toBe(
			'with `sq` as (select `id` from `users` where `users`.`id` = {p0:Int64}) select `id` from `sq`',
		);

		const cteFromQb = db.$with('sq2').as((qb) => qb.select({ id: users.id }).from(users));
		expect(db.with(cteFromQb).select().from(cteFromQb).toSQL().sql).toBe(
			'with `sq2` as (select `id` from `users`) select `id` from `sq2`',
		);

		const unionQuery = db.select({ id: users.id }).from(users).unionAll(
			db.select({ id: posts.id }).from(posts),
		).orderBy(users.id).limit(5);
		expect(unionQuery.toSQL().sql).toBe(
			'select * from (select `id` from `users` union all select `id` from `posts`) order by `id` limit 5',
		);

		const standalone = union(
			db.select({ id: users.id }).from(users),
			db.select({ id: posts.id }).from(posts),
		);
		expect(standalone.toSQL().sql).toBe(
			'select `id` from `users` union distinct select `id` from `posts`',
		);
		expect(intersect(
			db.select({ id: users.id }).from(users),
			db.select({ id: posts.id }).from(posts),
		).toSQL().sql).toContain('intersect distinct');
		expect(except(
			db.select({ id: users.id }).from(users),
			db.select({ id: posts.id }).from(posts),
		).toSQL().sql).toContain('except distinct');

		const sub = db.select({ id: users.id }).from(users).as('sub');
		expect(db.select({ id: sub.id }).from(sub).toSQL().sql).toBe(
			'select `id` from (select `id` from `users`) `sub`',
		);

		const aliased = alias(users, 'u');
		expect(db.select({ id: aliased.id }).from(aliased).toSQL().sql).toBe(
			'select `id` from `users` `u`',
		);

		const dynamic = db.select({ id: users.id }).from(users).where(eq(users.id, 1)).$dynamic();
		expect(dynamic.toSQL().sql).toBe('select `id` from `users` where `users`.`id` = {p0:Int64}');
		void unionAll;
	});

	test('nested columns flatten on insert and update', () => {
		const nestedTable = clickhouseTable('nested_table', {
			id: uint32().notNull(),
			items: nested({ a: uint32().notNull(), b: string().notNull() }),
		}, (t) => ({ engine: mergeTree(), orderBy: [t.id] }));
		const db = drizzle.mock();

		expect(db.select().from(nestedTable).toSQL().sql).toBe(
			'select `id`, `items` from `nested_table`',
		);

		const insert = db.insert(nestedTable).values({
			id: 1,
			items: [{ a: 1, b: 'x' }, { a: 2, b: 'y' }],
		}).toSQL();
		expect(insert.sql).toBe(
			'insert into `nested_table` (`id`, `items.a`, `items.b`) values ({p0:Int64}, {p1:Array(Int64)}, {p2:Array(String)})',
		);
		expect(insert.params).toEqual([1, [1, 2], ['x', 'y']]);

		const update = db.update(nestedTable).set({
			items: [{ a: 3, b: 'z' }],
		}).where(eq(nestedTable.id, 1)).toSQL();
		expect(update.sql).toBe(
			'alter table `nested_table` update `items.a` = {p0:Array(Int64)}, `items.b` = {p1:Array(String)} where `nested_table`.`id` = {p2:Int64} settings mutations_sync = 1',
		);
		expect(update.params).toEqual([[3], ['z'], 1]);
	});

	test('with() does not expose UPDATE or DELETE', () => {
		const db = drizzle.mock();
		const sq = db.$with('sq').as(db.select({ id: users.id }).from(users));
		const withDb = db.with(sq);
		expect(Object.keys(withDb).sort()).toEqual(['insert', 'select', 'selectDistinct']);
		expect('update' in withDb).toBe(false);
		expect('delete' in withDb).toBe(false);
	});

	test('parameter type inference for complex values', () => {
		const dialect = new ClickHouseDialect();
		expect(dialect.sqlToQuery(sql`select ${sql.param([1, 2])}`).sql).toBe('select {p0:Array(Int64)}');
		expect(dialect.sqlToQuery(sql`select ${sql.param([1, null])}`).sql).toBe('select {p0:Array(Nullable(Int64))}');
		expect(dialect.sqlToQuery(sql`select ${true}`).sql).toBe('select {p0:Bool}');
		expect(dialect.sqlToQuery(sql`select ${new Date(0)}`).sql).toBe('select {p0:DateTime64(3)}');
		expect(
			dialect.sqlToQuery(sql`select ${new Map([['a', 1]])}`).sql,
		).toBe('select {p0:Map(String, Int64)}');
		const query = drizzle.mock().select().from(users).where(inArray(users.id, [1, 2])).toSQL();
		expect(query.sql).toBe('select `id`, `name`, `nickname`, `tags`, `visits`, `createdAt` from `users` where `users`.`id` in ({p0:Int64}, {p1:Int64})');
		expect(query.params).toEqual([1, 2]);
	});
});
