# Drizzle ORM - ClickHouse

Drizzle supports ClickHouse through the `clickhouse-core` dialect and the `clickhouse` driver built on the official `@clickhouse/client`.

```bash
npm install drizzle-orm @clickhouse/client
```

ClickHouse is an OLAP database, so some Drizzle features have different semantics - see [Limitations](#limitations) at the end.

## Connecting

```typescript
import { drizzle } from 'drizzle-orm/clickhouse';

// connection string
const db = drizzle('http://localhost:8123');

// client config
const db = drizzle({
  connection: {
    url: 'http://localhost:8123',
    username: 'default',
    password: '',
    database: 'default',
  },
});

// or bring your own client
import { createClient } from '@clickhouse/client';
const client = createClient({ url: 'http://localhost:8123' });
const db = drizzle(client);
```

`drizzle.mock()` returns a database instance without a client, which is useful for building queries in tests.

## Schema definition

Tables are defined with `clickhouseTable`. ClickHouse tables require an engine, and MergeTree engines require an `ORDER BY` key:

```typescript
import {
  clickhouseTable,
  dateTime64,
  lowCardinality,
  mergeTree,
  string,
  uint32,
  uint64,
} from 'drizzle-orm/clickhouse-core';

export const users = clickhouseTable('users', {
  id: uint32().notNull(),
  name: string().notNull(),
  role: lowCardinality(string()).notNull(),
  visits: uint64().default(0).codec('ZSTD(1)'),
  createdAt: dateTime64({ precision: 3 }).notNull(),
}, (t) => ({
  engine: mergeTree(),
  orderBy: [t.id],
  partitionBy: [t.createdAt],
}));
```

The third argument can return `engine`, `orderBy`, `partitionBy`, `primaryKey`, `sampleBy`, `ttl`, `settings`, `comment`, `indexes` and `projections`. Engine helpers live in `clickhouse-core`: the MergeTree family (`mergeTree`, `replacingMergeTree`, `summingMergeTree`, `aggregatingMergeTree`, `collapsingMergeTree`, `versionedCollapsingMergeTree`, `graphiteMergeTree` and their `replicated*` variants), `memory`, `log`, `tinyLog`, `stripeLog`, `merge`, `distributed`, `buffer`, `nullEngine`, `set`, `join`, `file`, or a generic `engine('Distributed', ...args)`.

Data-skipping indexes, projections and column comments are part of the schema and are tracked by `drizzle-kit`:

```typescript
import { sql } from 'drizzle-orm';
import {
  clickhouseIndex,
  clickhouseProjection,
  clickhouseTable,
  mergeTree,
  string,
  uint32,
} from 'drizzle-orm/clickhouse-core';

export const events = clickhouseTable('events', {
  id: uint32().notNull(),
  name: string().comment('event name'),
  age: uint32(),
}, (t) => ({
  engine: mergeTree(),
  orderBy: [t.id],
  indexes: [
    clickhouseIndex('idx_name', t.name, 'bloom_filter(0.01)', 4),
    clickhouseIndex('idx_age', sql`${t.age} + 1`, 'minmax', 1),
  ],
  projections: [
    clickhouseProjection('p_by_name', sql`SELECT name, count() GROUP BY name`),
  ],
}));
```

To use an explicit ClickHouse database, create a schema helper:

```typescript
import { clickhouseSchema } from 'drizzle-orm/clickhouse-core';

const analytics = clickhouseSchema('analytics');
export const pageViews = analytics.table('page_views', { id: uint32().notNull() }, (t) => ({
  engine: mergeTree(),
  orderBy: [t.id],
}));
export const activeViews = analytics.view('active_views').as((qb) =>
  qb.select({ id: pageViews.id }).from(pageViews)
);
```

Use `clickhouseTableCreator` to customize table names, for example to add a database prefix:

```typescript
const clickhouseTable = clickhouseTableCreator((name) => `analytics.${name}`);
```

## Views

Views are defined with `clickhouseView` and can be selected from like tables:

```typescript
import { clickhouseView } from 'drizzle-orm/clickhouse-core';

export const activeUsers = clickhouseView('active_users').as((qb) =>
  qb.select({ id: users.id, name: users.name }).from(users).where(eq(users.visits, 1))
);

const rows = await db.select().from(activeUsers);
```

Materialized views use `clickhouseMaterializedView`, with optional engine and target table configuration:

```typescript
export const dailyStats = clickhouseMaterializedView('daily_stats')
  .engine(mergeTree())
  .orderBy(users.id)
  .partitionBy(users.createdAt)
  .as((qb) =>
    qb.select({ day: sql`toDate(${users.createdAt})`, total: sql<number>`count()` }).from(users)
  );
```

The view builder also supports `.to(table)`, `.primaryKey(...)`, `.sampleBy(...)`, `.ttl(expr)` and `.settings({ ... })`, all of which are serialized by `drizzle-kit`.

Existing views (for example, ones created outside Drizzle) can be described manually:

```typescript
export const legacyView = clickhouseView('legacy_view', {
  id: uint32(),
  name: string(),
}).existing();
```


## Column types

| Group | Builders |
| --- | --- |
| Integers | `uint8` `uint16` `uint32` `uint64` `uint128` `uint256` `int8` `int16` `int32` `int64` `int128` `int256` |
| Floats / decimals | `float32` `float64` `bFloat16` `decimal({ precision, scale })` |
| Strings | `string` `fixedString({ length })` `lowCardinality(inner)` `uuid` `ipv4` `ipv6` |
| Enums | `enum8({ name: value })` `enum16({ name: value })` |
| Dates and times | `date` `date32` `dateTime({ timezone })` `dateTime64({ precision, timezone })` `time` `time64({ precision })` |
| Composite | `array(inner)` `map(key, value)` `tuple(...)` `nested({ field: type })` `variant(...)` `dynamic` `nothing` `json()` `qbit(inner, dimensions)` |
| Aggregate | `simpleAggregateFunction(name, inner)` `aggregateFunction(name, ...inners)` |
| Geo | `point` `ring` `lineString` `multiLineString` `polygon` `multiPolygon` |
| Escape hatch | `customType({ dataType, toDriver, fromDriver, fromJson, forJsonSelect })` |

Column modifiers: `.notNull()`, `.default(value)`, `.$defaultFn(fn)`, `.codec('ZSTD(1)')`, `.ttl(expr)`, `.materialized(expr)`, `.alias(expr)`, `.ephemeral()`, `.comment('...')`.

### Nullability

Like other Drizzle dialects, columns are **nullable by default** and `.notNull()` removes that. ClickHouse expresses it as `Nullable(...)`:

```typescript
string();            // Nullable(String)
string().notNull();  // String
```

Composite types (`Array`, `Map`, `Tuple`, `Nested`) cannot themselves be `Nullable` in ClickHouse, so nullability is applied to their elements. Aggregate function types (`AggregateFunction`, `SimpleAggregateFunction`) are never wrapped in `Nullable`:

```typescript
array(string());             // Array(Nullable(String))
array(string().notNull());   // Array(String)
aggregateFunction('uniq', uint32().notNull()); // AggregateFunction(uniq, UInt32)
```

### Nested columns

`nested({ a: uint32(), b: string() })` stays a single composite ORM column, but its JS value follows ClickHouse's `Nested` shape: an array of row objects.

```typescript
const events = clickhouseTable('events', {
  id: uint32().notNull(),
  items: nested({ sku: string().notNull(), qty: uint32().notNull() }),
}, (t) => ({ engine: mergeTree(), orderBy: [t.id] }));

await db.insert(events).values({
  id: 1,
  items: [{ sku: 'a', qty: 2 }, { sku: 'b', qty: 1 }],
});

const rows = await db.select().from(events);
// rows[0].items === [{ sku: 'a', qty: 2 }, { sku: 'b', qty: 1 }]
```

Selecting the column uses ClickHouse's native `Nested` value. Inserts and updates transparently flatten the value into ClickHouse's stored subcolumns (`items.sku Array(String)`, `items.qty Array(UInt32)`). `INSERT ... SELECT` is not supported for tables containing `nested()` columns; insert values or select the flattened subcolumns manually. `drizzle-kit` always models the flattened storage in DDL, snapshots and introspection.

## Queries

```typescript
import { and, desc, eq, gt, sql } from 'drizzle-orm';

const rows = await db
  .select({ id: users.id, name: users.name })
  .from(users)
  .leftJoin(posts, eq(posts.userId, users.id))
  .where(and(eq(users.id, 1), gt(users.visits, 10)))
  .groupBy(users.id)
  .having(sql`count(*) > 1`)
  .orderBy(desc(users.id))
  .limit(10)
  .offset(5);

const total = await db.$count(users);
```

`selectDistinct`, `innerJoin`, `rightJoin`, `fullJoin` and `crossJoin` are also available, and outer-joined columns are typed nullable. `.as(alias)` creates a subquery and `$dynamic()` returns a dynamically typed builder. ClickHouse functions are used through the `sql` template:

```typescript
const perMonth = await db
  .select({ month: sql`toStartOfMonth(${users.createdAt})`, count: sql<number>`count(*)` })
  .from(users)
  .groupBy(sql`toStartOfMonth(${users.createdAt})`);
```

### CTEs, set operations and subqueries

```typescript
const cte = db.$with('active').as(
  db.select({ id: users.id }).from(users).where(eq(users.visits, 1))
);
const rows = await db.with(cte).select().from(cte);

const combined = await db
  .select({ id: users.id })
  .from(users)
  .unionAll(db.select({ id: posts.id }).from(posts))
  .orderBy(users.id)
  .limit(10);

const sub = db.select({ id: users.id }).from(users).as('sub');
const fromSub = await db.select({ id: sub.id }).from(sub).orderBy(sub.id);
```

`union`, `unionAll`, `intersect`, `intersectAll`, `except` and `exceptAll` are also exported as standalone functions from `clickhouse-core`. ClickHouse allows a leading `WITH` on `SELECT` and `INSERT ... SELECT`; mutations (`ALTER TABLE ... UPDATE` / `DELETE`) do not accept a leading `WITH` clause, so `db.with(...)` only exposes `select`, `selectDistinct` and `insert`. Use subqueries in mutation `where` conditions instead.

### Relational queries

`db.query.*` is available with relations created by `defineRelations`:

```typescript
import { defineRelations } from 'drizzle-orm';

export const relations = defineRelations({ users, posts }, (r) => ({
  users: {
    posts: r.many.posts(),
  },
  posts: {
    author: r.one.users({ from: r.posts.userId, to: r.users.id }),
  },
}));

const db = drizzle(url, { relations });

const usersWithPosts = await db.query.users.findMany({
  where: { name: { like: 'A%' } },
  columns: { id: true, name: true },
  with: {
    posts: {
      columns: { id: true, title: true },
      orderBy: { id: 'desc' },
      limit: 5,
    },
  },
  orderBy: { id: 'asc' },
});

const post = await db.query.posts.findFirst({
  where: { id: 1 },
  with: { author: true },
});
```

Relational queries support filters (including filters through relations), `columns`, `extras`, nested `with` selections, `orderBy`, `offset`, `limit`, junction/through relations, optional `one` relations, views and subqueries, reverse-derived relation filters, and streaming with `.iterator()`.

- `strategy: 'optimized'` (the default) pushes root filters and pagination into a subquery before relation joins; `strategy: 'basic'` keeps the flat query shape.
- Relation ordering supports single relation fields (`{ author: { name: 'asc' } }`), aggregates over `many` relations (`{ posts: { title: 'desc(max)' } }`, `{ posts: 'asc(count)' }`) and nested relation paths. ClickHouse does not allow correlated subqueries in `ORDER BY`, so relation ordering is compiled to grouped `left join` summaries.
- Aggregate relation fields are declared with `r.aggs.count(...)` and loaded through `with`:

```typescript
const relations = defineRelations({ users, posts }, (r) => ({
  users: {
    posts: r.many.posts(),
    postsCount: r.aggs.count('posts'),
  },
  posts: {
    author: r.one.users({ from: r.posts.userId, to: r.users.id }),
  },
}));

const rows = await db.query.users.findMany({
  columns: { id: true },
  with: { postsCount: true },
  orderBy: { id: 'asc' },
});
// [{ id: 1, postsCount: 2 }, ...]
```

`r.aggs.count()` without an argument infers the relation when the table has only one relation or when the field name matches `<relation>Count`; otherwise pass the relation name explicitly.

- `customType` supports the legacy relational-query JSON hooks `fromJson` and `forJsonSelect` in addition to `toDriver`/`fromDriver`. Root relational selections decode with `fromDriver`; values embedded in nested relation JSON use `forJsonSelect` in SQL and `fromJson` in JS.

Nested results are assembled by ClickHouse scalar/array JSON expressions and decoded by Drizzle's relational row mapper.

### Insert

```typescript
await db.insert(users).values({ id: 1, name: 'John', createdAt: '2026-01-01 00:00:00' });
await db.insert(users).values([{ id: 2, name: 'Jane', createdAt: '2026-01-01 00:00:00' }]);
```

Plain value inserts are sent through `client.insert` with `JSONEachRow`, which avoids per-value query parameters for large batches. Inserts with SQL expressions fall back to `INSERT ... VALUES`.

### Update and delete

ClickHouse does not have regular `UPDATE`/`DELETE` statements. Drizzle generates:

```typescript
await db.update(users).set({ name: 'Johnny' }).where(eq(users.id, 1));
// alter table `users` update `name` = ... where ... settings mutations_sync = 1

await db.delete(users).where(eq(users.id, 2));
// delete from `users` where ...
```

Updates are ClickHouse mutations - they rewrite data parts and are asynchronous by default, which is why drizzle waits for the mutation with `mutations_sync = 1`. Deletes use the lightweight `DELETE FROM` form.

## Migrations

Apply migrations from code with the ClickHouse migrator:

```typescript
import { migrate } from 'drizzle-orm/clickhouse/migrator';

await migrate(db, { migrationsFolder: './drizzle' });
```

Migration folders use the current layout: one folder per migration, each with a `migration.sql` file:

```
drizzle/
  20231114221320_init/
    migration.sql
```

The migrator keeps track of applied migrations in a `__drizzle_migrations` MergeTree table and upgrades tables created by older Drizzle ClickHouse versions automatically. ClickHouse has no transactions, so migration statements apply one by one.

### drizzle-kit

`drizzle-kit` supports ClickHouse for `generate`, `migrate`, `push`, `pull` (`introspect`), `check`, `export`, `up` and `studio`:

```typescript
// drizzle.config.ts
import { defineConfig } from 'drizzle-kit';

export default defineConfig({
  dialect: 'clickhouse',
  schema: './src/schema.ts',
  out: './drizzle',
  dbCredentials: {
    url: 'http://localhost:8123',
  },
});
```

`dbCredentials` accepts `{ url }` or `{ host, port?, user?, password?, database?, ssl? }`.

```bash
npx drizzle-kit generate   # write a migration and snapshot from the schema
npx drizzle-kit migrate    # apply pending migrations
npx drizzle-kit push       # sync the database directly with the schema
npx drizzle-kit pull       # introspect the database into schema.ts / relations.ts
npx drizzle-kit check      # validate the migrations folder
npx drizzle-kit up         # upgrade an older (0.x / v1 snapshot format) migration folder
npx drizzle-kit export     # print the schema DDL
```

`generate` and the snapshots cover tables, columns (including comments), defaults, codecs, TTLs, engines, keys, settings, comments, data-skipping indexes, projections, views and materialized views. `push` compares expressions through ClickHouse itself, so expression rewrites (for example `id+1` to `plus(id, 1)`) do not cause spurious changes.

ClickHouse cannot alter every table property in place. Changing a table's `engine`, `partitionBy`, `primaryKey`, `orderBy` or `sampleBy` in `push` produces a warning comment instead of an `ALTER` - recreate the table manually when that change is required. Settings, table TTL, table comment, column comments and columns (add, drop, rename, modify), data-skipping indexes and projections are altered in place. View definition changes are detected by `generate` but ignored by `push`, because ClickHouse normalizes stored view SQL.

Tables and views with an explicit ClickHouse database (`schema`) are skipped by `drizzle-kit`, which works against the database configured in `dbCredentials` (or in the connection URL).

## Limitations

- **No transactions.** `db.transaction()` throws; `drizzle-kit migrate` applies statements sequentially.
- **No foreign keys, unique constraints or enforced primary keys.** In ClickHouse the `PRIMARY KEY` clause only affects the sorting index.
- **No `RETURNING`.** Insert/update/delete do not return rows (`INSERT ... RETURNING` only exists in very recent ClickHouse versions and is not exposed).
- **No `ON CONFLICT` / `ON DUPLICATE KEY`.** Deduplication is handled by table engines such as `ReplacingMergeTree`.
- **No `LATERAL` joins, index hints or `FOR UPDATE`.**
- **No leading `WITH` on mutations.** ClickHouse supports CTEs on `SELECT` and `INSERT ... SELECT`, but not on `ALTER TABLE ... UPDATE` or `DELETE`; use subqueries there.
- **`nested()` stays a composite column** in the ORM (`Nested(a UInt32, b String)`) with array-of-row-object values. Inserts/updates flatten to ClickHouse's stored subcolumns (`n.a Array(UInt32)`, `n.b Array(String)`), which is also how `drizzle-kit` generates DDL and snapshots; `INSERT ... SELECT` is not supported for nested tables.
- `drizzle-kit` works with the connection's database (one ClickHouse database per config); schema-qualified tables and views are skipped.
- `drizzle-kit push` cannot alter table engines, partition/sort/primary/sample keys in place; see [drizzle-kit](#drizzle-kit).
