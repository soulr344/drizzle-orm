import { defineRelations } from '~/relations.ts';
import {
	clickhouseTable,
	lineString,
	mergeTree,
	multiLineString,
	qbit,
	string,
	uint32,
	float32,
} from '~/clickhouse-core/index.ts';

export const users = clickhouseTable('users', {
	id: uint32().notNull(),
	name: string(),
}, (t) => ({ engine: mergeTree(), orderBy: [t.id] }));

export const posts = clickhouseTable('posts', {
	id: uint32().notNull(),
	userId: uint32().notNull(),
	title: string().notNull(),
}, (t) => ({ engine: mergeTree(), orderBy: [t.id] }));

export const comments = clickhouseTable('comments', {
	id: uint32().notNull(),
	postId: uint32().notNull(),
	content: string(),
}, (t) => ({ engine: mergeTree(), orderBy: [t.id] }));

export const geo = clickhouseTable('geo', {
	id: uint32().notNull(),
	line: lineString(),
	multiLine: multiLineString(),
	vector: qbit(float32(), 8).notNull(),
});

export const relations = defineRelations({ users, posts, comments }, (r) => ({
	users: {
		posts: r.many.posts(),
	},
	posts: {
		author: r.one.users({ from: r.posts.userId, to: r.users.id }),
		comments: r.many.comments(),
	},
	comments: {
		post: r.one.posts({ from: r.comments.postId, to: r.posts.id }),
	},
}));
