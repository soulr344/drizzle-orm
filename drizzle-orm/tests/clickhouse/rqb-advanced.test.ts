import { describe, expect, test } from 'vitest';
import {
	clickhouseTable,
	clickhouseView,
	customType,
	mergeTree,
	string,
	uint32,
} from '~/clickhouse-core/index.ts';
import { defineRelations } from '~/relations.ts';
import { drizzle } from '~/clickhouse/driver.ts';
import { sql } from '~/sql/sql.ts';

const url = process.env['CLICKHOUSE_URL'];
const describeDb = url ? describe : describe.skip;

const users = clickhouseTable('rqb2_users', {
	id: uint32().notNull(),
	name: string(),
}, (t) => ({ engine: mergeTree(), orderBy: [t.id] }));

const posts = clickhouseTable('rqb2_posts', {
	id: uint32().notNull(),
	userId: uint32().notNull(),
	title: string(),
}, (t) => ({ engine: mergeTree(), orderBy: [t.id] }));

const comments = clickhouseTable('rqb2_comments', {
	id: uint32().notNull(),
	postId: uint32().notNull(),
	content: string(),
}, (t) => ({ engine: mergeTree(), orderBy: [t.id] }));

const groups = clickhouseTable('rqb2_groups', {
	id: uint32().notNull(),
	name: string(),
}, (t) => ({ engine: mergeTree(), orderBy: [t.id] }));

const usersToGroups = clickhouseTable('rqb2_users_to_groups', {
	userId: uint32().notNull(),
	groupId: uint32().notNull(),
}, (t) => ({ engine: mergeTree(), orderBy: [t.userId] }));

const activeUsers = clickhouseView('rqb2_active_users').as((qb) =>
	qb.select({ id: users.id, name: users.name }).from(users)
);

const postTitles = clickhouseView('rqb2_post_titles').as((qb) =>
	qb.select({ id: posts.id, userId: posts.userId, title: posts.title }).from(posts)
);

const baseMock = drizzle.mock();
const userSubquery = baseMock
	.select({ id: users.id, name: users.name })
	.from(users)
	.as('rqb2_user_subquery');

const relations = defineRelations(
	{ users, posts, comments, groups, usersToGroups, activeUsers, postTitles, userSubquery },
	(r) => ({
		users: {
			posts: r.many.posts(),
			postsCount: r.aggs.count('posts'),
			publishedPosts: r.many.posts({ where: { title: { like: 'p%' } } }),
			namedPosts: r.many.posts({ alias: 'named' }),
			groups: r.many.groups({
				from: r.users.id.through(r.usersToGroups.userId),
				to: r.groups.id.through(r.usersToGroups.groupId),
			}),
		},
		posts: {
			author: r.one.users({ from: r.posts.userId, to: r.users.id }),
			authorNamed: r.one.users({
				from: r.posts.userId,
				to: r.users.id,
				where: { name: 'alice' },
				alias: 'named',
			}),
			comments: r.many.comments(),
			subAuthor: r.one.userSubquery({ from: r.posts.userId, to: r.userSubquery.id }),
		},
		comments: {
			post: r.one.posts({ from: r.comments.postId, to: r.posts.id }),
		},
		groups: {
			users: r.many.users({
				from: r.groups.id.through(r.usersToGroups.groupId),
				to: r.users.id.through(r.usersToGroups.userId),
			}),
			userCount: r.aggs.count(),
		},
		activeUsers: {
			posts: r.many.posts({ from: r.activeUsers.id, to: r.posts.userId }),
		},
		postTitles: {
			author: r.one.users({ from: r.postTitles.userId, to: r.users.id }),
		},
		userSubquery: {
			posts: r.many.posts({ from: r.userSubquery.id, to: r.posts.userId }),
		},
	})
);

const customCode = customType<{
	data: string;
	driverData: string;
	jsonData: string;
}>({
	dataType: () => 'String',
	toDriver: (value) => `to:${value}`,
	fromDriver: (value) => `drv:${value}`,
	fromJson: (value) => `json:${value}`,
	forJsonSelect: (identifier, s) => s`concat('j:', ${identifier})`,
});

const customUsers = clickhouseTable('rqb2_custom_users', {
	id: uint32().notNull(),
	code: customCode(),
}, (t) => ({ engine: mergeTree(), orderBy: [t.id] }));

const customPosts = clickhouseTable('rqb2_custom_posts', {
	id: uint32().notNull(),
	userId: uint32().notNull(),
	title: string(),
}, (t) => ({ engine: mergeTree(), orderBy: [t.id] }));

const customRelations = defineRelations({ customUsers, customPosts }, (r) => ({
	customUsers: { posts: r.many.customPosts() },
	customPosts: {
		author: r.one.customUsers({ from: r.customPosts.userId, to: r.customUsers.id }),
	},
}));

describe('clickhouse relational queries advanced', () => {
	test('optimized strategy wraps root rows before relation joins', () => {
		const db = drizzle.mock({ relations });
		const optimized = db.query.users.findMany({
			with: { posts: true },
			where: { name: 'alice' },
			limit: 1,
		}).toSQL().sql;
		expect(optimized).toContain('from (select * from `rqb2_users` as `d0` where');
		expect(optimized).toContain('left join');

		const basic = db.query.users.findMany({
			strategy: 'basic',
			with: { posts: true },
			where: { name: 'alice' },
			limit: 1,
		}).toSQL().sql;
		expect(basic).not.toContain('from (select * from `rqb2_users`');
		expect(basic).toContain('from `rqb2_users`');
	});

	test('aggregate relation ordering uses grouped joins instead of correlated ORDER BY subqueries', () => {
		const db = drizzle.mock({ relations });
		const countSql = db.query.users.findMany({
			orderBy: { posts: 'desc(count)' },
		}).toSQL().sql;
		expect(countSql).toContain('left join (select `o0`.`userId` as `__k0`, count(*) as `__o0`');
		expect(countSql).toContain('order by ifNull(');
		expect(countSql).not.toContain('order by (select');

		const fieldSql = db.query.users.findMany({
			orderBy: { posts: { title: 'desc(max)' } },
		}).toSQL().sql;
		expect(fieldSql).toContain('max(`o0`.`title`)');
		expect(fieldSql).toContain('order by `ord1`.`__o0` desc');

		const countFieldSql = db.query.users.findMany({
			with: { postsCount: true },
		}).toSQL().sql;
		expect(countFieldSql).toContain('ifNull((select count(*) from `rqb2_posts`');
	});

	test('subquery relations are collected into WITH', () => {
		const db = drizzle.mock({ relations });
		const rootSql = db.query.userSubquery.findMany({ with: { posts: true } }).toSQL().sql;
		expect(rootSql).toContain('with `rqb2_user_subquery` as');
		expect(rootSql).toContain('from `rqb2_user_subquery`');

		const targetSql = db.query.posts.findMany({ with: { subAuthor: true } }).toSQL().sql;
		expect(targetSql).toContain('with `rqb2_user_subquery` as');
		expect(targetSql).toContain('from `rqb2_user_subquery`');
	});
});

describeDb('clickhouse relational queries advanced live', () => {
	test('aggregate counts, relation ordering, reverse filters, views, subqueries, iterator and legacy JSON mapping', async () => {
		const db = drizzle(url!, { relations });
		await db.execute(sql`drop view if exists rqb2_active_users`);
		await db.execute(sql`drop view if exists rqb2_post_titles`);
		for (
			const table of [
				'rqb2_comments',
				'rqb2_posts',
				'rqb2_users_to_groups',
				'rqb2_groups',
				'rqb2_users',
				'rqb2_custom_posts',
				'rqb2_custom_users',
			]
		) {
			await db.execute(sql.raw(`drop table if exists ${table}`));
		}

		await db.execute(
			sql`create table rqb2_users (id UInt32, name Nullable(String)) engine=MergeTree order by id`,
		);
		await db.execute(
			sql`create table rqb2_posts (id UInt32, userId UInt32, title Nullable(String)) engine=MergeTree order by id`,
		);
		await db.execute(
			sql`create table rqb2_comments (id UInt32, postId UInt32, content Nullable(String)) engine=MergeTree order by id`,
		);
		await db.execute(
			sql`create table rqb2_groups (id UInt32, name Nullable(String)) engine=MergeTree order by id`,
		);
		await db.execute(
			sql`create table rqb2_users_to_groups (userId UInt32, groupId UInt32) engine=MergeTree order by userId`,
		);
		await db.execute(sql`create view rqb2_active_users as select id, name from rqb2_users`);
		await db.execute(
			sql`create view rqb2_post_titles as select id, userId, title from rqb2_posts`,
		);
		await db.execute(
			sql`create table rqb2_custom_users (id UInt32, code Nullable(String)) engine=MergeTree order by id`,
		);
		await db.execute(
			sql`create table rqb2_custom_posts (id UInt32, userId UInt32, title Nullable(String)) engine=MergeTree order by id`,
		);

		await db.insert(users).values([
			{ id: 1, name: 'alice' },
			{ id: 2, name: 'bob' },
			{ id: 3, name: 'carol' },
		]);
		await db.insert(posts).values([
			{ id: 10, userId: 1, title: 'p1' },
			{ id: 11, userId: 1, title: 'p2' },
			{ id: 12, userId: 1, title: 'other' },
			{ id: 13, userId: 2, title: 'p3' },
		]);
		await db.insert(comments).values([
			{ id: 100, postId: 10, content: 'c1' },
			{ id: 101, postId: 10, content: 'c2' },
		]);
		await db.insert(groups).values([{ id: 1, name: 'g1' }, { id: 2, name: 'g2' }]);
		await db.insert(usersToGroups).values([
			{ userId: 1, groupId: 1 },
			{ userId: 2, groupId: 1 },
			{ userId: 2, groupId: 2 },
		]);

		// Aggregate relation fields, including no-argument inference when there is one relation
		expect(
			await db.query.users.findMany({
				columns: { id: true },
				with: { postsCount: true },
				orderBy: { id: 'asc' },
			})
		).toEqual([
			{ id: 1, postsCount: 3 },
			{ id: 2, postsCount: 1 },
			{ id: 3, postsCount: 0 },
		]);
		expect(
			await db.query.groups.findMany({
				columns: { id: true },
				with: { userCount: true },
				orderBy: { id: 'asc' },
			})
		).toEqual([
			{ id: 1, userCount: 2 },
			{ id: 2, userCount: 1 },
		]);

		// Relation ordering: count, field aggregates, through relations and nested paths
		expect(
			(await db.query.users.findMany({
				columns: { id: true },
				orderBy: { posts: 'desc(count)' },
			})).map((it: any) => it.id)
		).toEqual([1, 2, 3]);
		expect(
			(await db.query.users.findMany({
				columns: { id: true },
				orderBy: { posts: { id: 'asc(count)' } },
			})).map((it: any) => it.id)
		).toEqual([3, 2, 1]);
		expect(
			(await db.query.users.findMany({
				columns: { id: true },
				orderBy: { groups: 'desc(count)' },
			})).map((it: any) => it.id)
		).toEqual([2, 1, 3]);
		expect(
			(await db.query.users.findMany({
				columns: { id: true },
				orderBy: { posts: { title: 'desc(max)' } },
			})).map((it: any) => it.id)
		).toEqual([2, 1, 3]);

		// Optimized and basic strategies produce the same results
		const config = {
			where: { name: { like: '%' } },
			columns: { id: true, name: true },
			with: {
				postsCount: true,
				posts: {
					columns: { id: true },
					orderBy: { id: 'desc' as const },
					limit: 1,
				},
			},
			orderBy: { id: 'asc' as const },
			limit: 2,
		};
		const optimized = await db.query.users.findMany({ ...config, strategy: 'optimized' });
		const basic = await db.query.users.findMany({ ...config, strategy: 'basic' });
		expect(optimized).toEqual(basic);
		expect(optimized).toEqual([
			{ id: 1, name: 'alice', postsCount: 3, posts: [{ id: 12 }] },
			{ id: 2, name: 'bob', postsCount: 1, posts: [{ id: 13 }] },
		]);

		// Reverse-derived relation filters: own target filter and inherited source filter
		const published = await db.query.users.findMany({
			columns: { id: true },
			with: { publishedPosts: { columns: { id: true }, orderBy: { id: 'asc' } } },
			orderBy: { id: 'asc' },
		});
		expect(published).toEqual([
			{ id: 1, publishedPosts: [{ id: 10 }, { id: 11 }] },
			{ id: 2, publishedPosts: [{ id: 13 }] },
			{ id: 3, publishedPosts: [] },
		]);

		const named = await db.query.users.findMany({
			columns: { id: true },
			with: { namedPosts: { columns: { id: true }, orderBy: { id: 'asc' } } },
			orderBy: { id: 'asc' },
		});
		expect(named).toEqual([
			{ id: 1, namedPosts: [{ id: 10 }, { id: 11 }, { id: 12 }] },
			{ id: 2, namedPosts: [] },
			{ id: 3, namedPosts: [] },
		]);

		// Relations on views and subqueries, both as root and as relation targets
		const viewRows = await db.query.activeUsers.findMany({
			columns: { id: true },
			with: { posts: { columns: { id: true }, orderBy: { id: 'asc' } } },
			orderBy: { id: 'asc' },
		});
		expect(viewRows).toEqual([
			{ id: 1, posts: [{ id: 10 }, { id: 11 }, { id: 12 }] },
			{ id: 2, posts: [{ id: 13 }] },
			{ id: 3, posts: [] },
		]);

		const viewTargetRows = await db.query.postTitles.findMany({
			columns: { id: true },
			with: { author: { columns: { name: true } } },
			orderBy: { id: 'asc' },
		});
		expect(viewTargetRows).toEqual([
			{ id: 10, author: { name: 'alice' } },
			{ id: 11, author: { name: 'alice' } },
			{ id: 12, author: { name: 'alice' } },
			{ id: 13, author: { name: 'bob' } },
		]);

		const subqueryRootRows = await db.query.userSubquery.findMany({
			columns: { id: true },
			with: { posts: { columns: { id: true }, orderBy: { id: 'asc' } } },
			orderBy: { id: 'asc' },
		});
		expect(subqueryRootRows).toEqual([
			{ id: 1, posts: [{ id: 10 }, { id: 11 }, { id: 12 }] },
			{ id: 2, posts: [{ id: 13 }] },
			{ id: 3, posts: [] },
		]);

		const subqueryTargetRows = await db.query.posts.findMany({
			columns: { id: true },
			with: { subAuthor: { columns: { name: true } } },
			orderBy: { id: 'asc' },
		});
		expect(subqueryTargetRows).toEqual([
			{ id: 10, subAuthor: { name: 'alice' } },
			{ id: 11, subAuthor: { name: 'alice' } },
			{ id: 12, subAuthor: { name: 'alice' } },
			{ id: 13, subAuthor: { name: 'bob' } },
		]);

		// Streaming iterator
		const it = db.query.users.findMany({
			columns: { id: true },
			with: { postsCount: true },
			orderBy: { id: 'asc' },
		}).iterator();
		const streamed: unknown[] = [];
		for await (const row of it) streamed.push(row);
		expect(streamed).toEqual([
			{ id: 1, postsCount: 3 },
			{ id: 2, postsCount: 1 },
			{ id: 3, postsCount: 0 },
		]);

		// Legacy custom-column JSON mapping: root uses fromDriver, nested RQB uses forJsonSelect/fromJson
		const customDb = drizzle(url!, { relations: customRelations });
		await customDb.insert(customUsers).values([{ id: 1, code: 'x' }]);
		await customDb.insert(customPosts).values([{ id: 10, userId: 1, title: 'p' }]);
		expect(
			await customDb.query.customUsers.findMany({
				columns: { code: true },
				orderBy: { id: 'asc' },
			})
		).toEqual([{ code: 'drv:to:x' }]);
		expect(
			await customDb.query.customPosts.findMany({
				columns: { id: true },
				with: { author: { columns: { code: true } } },
				orderBy: { id: 'asc' },
			})
		).toEqual([{ id: 10, author: { code: 'json:j:to:x' } }]);

		// cleanup
		await db.execute(sql`drop view if exists rqb2_active_users`);
		await db.execute(sql`drop view if exists rqb2_post_titles`);
		for (
			const table of [
				'rqb2_comments',
				'rqb2_posts',
				'rqb2_users_to_groups',
				'rqb2_groups',
				'rqb2_users',
				'rqb2_custom_posts',
				'rqb2_custom_users',
			]
		) {
			await db.execute(sql.raw(`drop table if exists ${table}`));
		}
	});
});
