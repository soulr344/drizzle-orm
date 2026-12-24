import type { Equal } from 'type-tests/utils.ts';
import { Expect } from 'type-tests/utils.ts';
import { alias } from '~/clickhouse-core/alias.ts';
import { clickhouseTable, clickhouseSchema, mergeTree, nested, string, uint32, union, unionAll, intersect, except } from '~/clickhouse-core/index.ts';
import { eq, inArray } from '~/sql/expressions/index.ts';
import { sql } from '~/sql/sql.ts';
import { db } from './db.ts';
import { comments, posts, users } from './tables.ts';

const joined = await db
	.select({
		userName: users.name,
		postTitle: posts.title,
		comment: comments.content,
	})
	.from(users)
	.leftJoin(posts, eq(users.id, posts.userId))
	.innerJoin(comments, eq(posts.id, comments.postId));

Expect<Equal<{ userName: string | null; postTitle: string | null; comment: string | null }[], typeof joined>>;

const fullJoined = await db
	.select({ userId: users.id, postId: posts.id })
	.from(users)
	.fullJoin(posts, eq(users.id, posts.userId));

Expect<Equal<{ userId: number | null; postId: number | null }[], typeof fullJoined>>;

const onlyUsers = await db.select().from(users);
Expect<Equal<{ id: number; name: string | null }[], typeof onlyUsers>>;

const sq = db.$with('sq').as(db.select({ id: users.id }).from(users).where(eq(users.id, 1)));
const withResult = await db.with(sq).select().from(sq);
Expect<Equal<{ id: number }[], typeof withResult>>;
// @ts-expect-error - ClickHouse does not support leading WITH on UPDATE
db.with(sq).update(users);
// @ts-expect-error - ClickHouse does not support leading WITH on DELETE
db.with(sq).delete(users);

const sub = db.select({ id: users.id }).from(users).as('sub');
const fromSub = await db.select({ id: sub.id }).from(sub);
Expect<Equal<{ id: number }[], typeof fromSub>>;

const unionResult = await db
	.select({ id: users.id })
	.from(users)
	.union(db.select({ id: posts.id }).from(posts));
Expect<Equal<{ id: number }[], typeof unionResult>>;

const standaloneUnion = await union(
	db.select({ id: users.id }).from(users),
	db.select({ id: posts.id }).from(posts),
);
Expect<Equal<{ id: number }[], typeof standaloneUnion>>;
void unionAll;
void intersect;
void except;

const dynamicSelect = db.select({ id: users.id }).from(users).$dynamic();
const dynamicResult = await dynamicSelect.where(eq(users.id, 1)).orderBy(users.id);
Expect<Equal<{ id: number }[], typeof dynamicResult>>;

const dynamicUpdate = db.update(users).set({ name: 'x' }).$dynamic();
const dynamicDelete = db.delete(users).$dynamic();
void dynamicUpdate.where(eq(users.id, 1));
void dynamicDelete.where(eq(users.id, 1));

const aliased = alias(users, 'u');
const aliasResult = await db.select({ id: aliased.id, name: aliased.name }).from(aliased);
Expect<Equal<{ id: number; name: string | null }[], typeof aliasResult>>;

const inArrayQuery = db.select({ id: users.id }).from(users).where(inArray(users.id, [1, 2]));
void inArrayQuery.toSQL();

const schema = clickhouseSchema('analytics');
const events = schema.table('events', { id: uint32().notNull() }, (t) => ({
	engine: mergeTree(),
	orderBy: [t.id],
}));
const schemaQuery = await db.select({ id: events.id }).from(events);
Expect<Equal<{ id: number }[], typeof schemaQuery>>;

const scalar = await db.select({ value: sql<number>`1`.mapWith(Number) }).from(users);
Expect<Equal<{ value: number }[], typeof scalar>>;

const nestedTable = clickhouseTable('nested_items', {
	id: uint32().notNull(),
	items: nested({ a: uint32().notNull(), b: string().notNull() }),
}, (t) => ({ engine: mergeTree(), orderBy: [t.id] }));
const nestedRows = await db.select({ items: nestedTable.items }).from(nestedTable);
Expect<Equal<{ items: { a: number; b: string }[] }[], typeof nestedRows>>;
void db.insert(nestedTable).values({ id: 1, items: [{ a: 1, b: 'x' }] });
void db.update(nestedTable).set({ items: [{ a: 2, b: 'y' }] });
