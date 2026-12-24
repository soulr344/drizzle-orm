import { sql } from '~/sql/sql.ts';
import { defineRelations } from '~/relations.ts';
import {
	clickhouseTable,
	mergeTree,
	string,
	uint32,
} from '~/clickhouse-core/index.ts';
import { drizzle } from '~/clickhouse/driver.ts';
import { describe, expect, test } from 'vitest';

const url = process.env['CLICKHOUSE_URL'];
const describeDb = url ? describe : describe.skip;

const users = clickhouseTable('rqb_users', {
	id: uint32().notNull(),
	name: string(),
}, (t) => ({ engine: mergeTree(), orderBy: [t.id] }));
const posts = clickhouseTable('rqb_posts', {
	id: uint32().notNull(),
	userId: uint32().notNull(),
	title: string(),
}, (t) => ({ engine: mergeTree(), orderBy: [t.id] }));
const comments = clickhouseTable('rqb_comments', {
	id: uint32().notNull(),
	postId: uint32().notNull(),
	content: string(),
}, (t) => ({ engine: mergeTree(), orderBy: [t.id] }));
const groups = clickhouseTable('rqb_groups', {
	id: uint32().notNull(),
	name: string(),
}, (t) => ({ engine: mergeTree(), orderBy: [t.id] }));
const usersToGroups = clickhouseTable('rqb_users_to_groups', {
	userId: uint32().notNull(),
	groupId: uint32().notNull(),
}, (t) => ({ engine: mergeTree(), orderBy: [t.userId] }));

const relations = defineRelations(
	{ users, posts, comments, groups, usersToGroups },
	(r) => ({
		users: {
			posts: r.many.posts(),
			postsFiltered: r.many.posts({
				from: r.users.id,
				to: r.posts.userId,
				where: { title: { like: 'p%' } },
				alias: 'filtered',
			}),
			groups: r.many.groups({
				from: r.users.id.through(r.usersToGroups.userId),
				to: r.groups.id.through(r.usersToGroups.groupId),
			}),
			inviter: r.one.users({
				from: r.users.id,
				to: r.users.id,
			}),
			noMatch: r.one.users({
				from: r.users.id,
				to: r.users.id,
				where: { id: 999 },
				alias: 'missing',
			}),
		},
		posts: {
			author: r.one.users({ from: r.posts.userId, to: r.users.id, optional: false }),
			comments: r.many.comments(),
		},
		comments: {
			post: r.one.posts({ from: r.comments.postId, to: r.posts.id }),
		},
		groups: {
			users: r.many.users({
				from: r.groups.id.through(r.usersToGroups.groupId),
				to: r.users.id.through(r.usersToGroups.userId),
				alias: 'group-users',
			}),
		},
		usersToGroups: {},
	}),
);

describeDb('clickhouse relational queries', () => {
	test('filters columns extras with order limit through', async () => {
		const db = drizzle(url!, { relations });
		await db.execute(sql`drop table if exists rqb_comments`);
		await db.execute(sql`drop table if exists rqb_posts`);
		await db.execute(sql`drop table if exists rqb_users_to_groups`);
		await db.execute(sql`drop table if exists rqb_groups`);
		await db.execute(sql`drop table if exists rqb_users`);
		await db.execute(sql`create table rqb_users (id UInt32, name Nullable(String)) engine=MergeTree order by id`);
		await db.execute(sql`create table rqb_posts (id UInt32, userId UInt32, title Nullable(String)) engine=MergeTree order by id`);
		await db.execute(sql`create table rqb_comments (id UInt32, postId UInt32, content Nullable(String)) engine=MergeTree order by id`);
		await db.execute(sql`create table rqb_groups (id UInt32, name Nullable(String)) engine=MergeTree order by id`);
		await db.execute(sql`create table rqb_users_to_groups (userId UInt32, groupId UInt32) engine=MergeTree order by userId`);
		await db.insert(users).values([{ id: 1, name: 'alice' }, { id: 2, name: 'bob' }, { id: 3, name: 'carol' }]);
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
		await db.insert(usersToGroups).values([{ userId: 1, groupId: 1 }, { userId: 2, groupId: 1 }, { userId: 2, groupId: 2 }]);

		const filtered = await db.query.users.findMany({
			where: { name: { like: 'a%' } },
			columns: { id: true, name: true },
			extras: {
				upperName: (t, { sql }) => sql<string>`upper(${t.name})`,
			},
			with: {
				posts: {
					columns: { id: true, title: true },
					with: { comments: true },
					orderBy: { id: 'desc' },
					limit: 2,
					offset: 0,
				},
			},
			orderBy: { id: 'asc' },
		});
		expect(filtered).toEqual([{
			id: 1,
			name: 'alice',
			upperName: 'ALICE',
			posts: [
				{ id: 12, title: 'other', comments: [] },
				{ id: 11, title: 'p2', comments: [] },
			],
		}]);

		const withRelationFilter = await db.query.users.findMany({
			where: { posts: { title: 'p3' } },
			with: { posts: true },
			orderBy: { id: 'asc' },
		});
		expect(withRelationFilter.map((it: any) => it.id)).toEqual([2]);

		const relationDefFilter = await db.query.users.findMany({
			columns: { id: true },
			with: {
				postsFiltered: { columns: { id: true } },
				inviter: true,
				noMatch: true,
				groups: { orderBy: { name: 'desc' } },
			},
			orderBy: { id: 'asc' },
		});
		expect(relationDefFilter).toEqual([
			{
				id: 1,
				postsFiltered: [{ id: 10 }, { id: 11 }],
				inviter: { id: 1, name: 'alice' },
				noMatch: null,
				groups: [{ id: 1, name: 'g1' }],
			},
			{
				id: 2,
				postsFiltered: [{ id: 13 }],
				inviter: { id: 2, name: 'bob' },
				noMatch: null,
				groups: [{ id: 2, name: 'g2' }, { id: 1, name: 'g1' }],
			},
			{
				id: 3,
				postsFiltered: [],
				inviter: { id: 3, name: 'carol' },
				noMatch: null,
				groups: [],
			},
		]);

		const first = await db.query.posts.findFirst({
			where: { id: 10 },
			with: { author: true, comments: { orderBy: { id: 'asc' } } },
		});
		expect(first?.author?.id).toBe(1);

		const groupList = await db.query.groups.findMany({
			with: { users: { columns: { id: true, name: true }, orderBy: { id: 'asc' } } },
			orderBy: { id: 'asc' },
		});
		expect(groupList).toEqual([
			{ id: 1, name: 'g1', users: [{ id: 1, name: 'alice' }, { id: 2, name: 'bob' }] },
			{ id: 2, name: 'g2', users: [{ id: 2, name: 'bob' }] },
		]);

		const filteredRelConfig = await db.query.posts.findMany({
			where: { comments: { content: 'c1' } },
			with: { comments: true },
		});
		expect(filteredRelConfig).toEqual([{
			id: 10,
			userId: 1,
			title: 'p1',
			comments: [
				{ id: 100, postId: 10, content: 'c1' },
				{ id: 101, postId: 10, content: 'c2' },
			],
		}]);
	});
});
