import type { Equal } from 'type-tests/utils.ts';
import { Expect } from 'type-tests/utils.ts';
import { defineRelations } from '~/relations.ts';
import { clickhouseTable, mergeTree, string, uint32 } from '~/clickhouse-core/index.ts';
import { drizzle } from '~/clickhouse/driver.ts';

const users = clickhouseTable('users', {
	id: uint32().notNull(),
	name: string(),
}, (t) => ({ engine: mergeTree(), orderBy: [t.id] }));

const posts = clickhouseTable('posts', {
	id: uint32().notNull(),
	userId: uint32().notNull(),
	title: string().notNull(),
}, (t) => ({ engine: mergeTree(), orderBy: [t.id] }));

const comments = clickhouseTable('comments', {
	id: uint32().notNull(),
	postId: uint32().notNull(),
	content: string(),
}, (t) => ({ engine: mergeTree(), orderBy: [t.id] }));

const relations = defineRelations({ users, posts, comments }, (r) => ({
	users: { posts: r.many.posts(), postsCount: r.aggs.count('posts') },
	posts: {
		author: r.one.users({ from: r.posts.userId, to: r.users.id }),
		comments: r.many.comments(),
	},
}));

const db = drizzle.mock({ relations });

const many = await db.query.users.findMany({
	where: { name: { like: 'a%' } },
	columns: { id: true, name: true },
	with: {
		posts: {
			columns: { id: true, title: true },
			orderBy: { id: 'desc' },
			limit: 2,
		},
	},
	orderBy: { id: 'asc' },
});

Expect<
	Equal<
		{
			id: number;
			name: string | null;
			posts: { id: number; title: string }[];
		}[],
		typeof many
	>
>;

const first = await db.query.posts.findFirst({
	where: { id: 1 },
	with: { author: true, comments: false },
});
Expect<
	Equal<
		{
			id: number;
			userId: number;
			title: string;
			author: { id: number; name: string | null } | null;
		} | undefined,
		typeof first
	>
>;

const counted = await db.query.users.findMany({
	columns: { id: true },
	with: { postsCount: true },
});
Expect<
	Equal<
		{
			id: number;
			postsCount: number;
		}[],
		typeof counted
	>
>;

const streamed = db.query.users.findMany({
	columns: { id: true },
	with: { postsCount: true },
}).iterator();
for await (const row of streamed) {
	Expect<
		Equal<
			{
				id: number;
				postsCount: number;
			},
			typeof row
		>
	>();
}

void db.query.users.findMany({ orderBy: { posts: 'desc(count)' } });
void db.query.users.findMany({ orderBy: { posts: { title: 'desc(max)' } } });
void db.query.users.findMany({ strategy: 'basic', with: { posts: true } });
void db.query.users.findMany({ strategy: 'optimized', with: { posts: true } });

// comments relation is not defined, but TS should report unknown keys
// @ts-expect-error
void db.query.posts.findMany({ with: { missing: true } });
