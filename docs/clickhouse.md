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

The third argument can return `engine`, `orderBy`, `partitionBy`, `primaryKey`, `sampleBy`, `ttl`, `settings` and `comment`. Engine helpers live in `clickhouse-core`: `mergeTree()`, `replacingMergeTree()`, `summingMergeTree()`, `aggregatingMergeTree()`, `collapsingMergeTree()`, `memory()`, `log()`, or a generic `engine('Distributed', ...args)`.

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
| Composite | `array(inner)` `map(key, value)` `tuple(...)` `nested({ field: type })` `variant(...)` `dynamic` `nothing` `json()` |
| Aggregate | `simpleAggregateFunction(name, inner)` `aggregateFunction(name, ...inners)` |
| Geo | `point` `ring` `polygon` `multiPolygon` |
| Escape hatch | `customType({ dataType, toDriver, fromDriver })` |

Column modifiers: `.notNull()`, `.default(value)`, `.$defaultFn(fn)`, `.codec('ZSTD(1)')`, `.ttl(expr)`, `.materialized(expr)`, `.alias(expr)`, `.ephemeral()`.

### Nullability

Like other Drizzle dialects, columns are **nullable by default** and `.notNull()` removes that. ClickHouse expresses it as `Nullable(...)`:

```typescript
string();            // Nullable(String)
string().notNull();  // String
```

Composite types (`Array`, `Map`, `Tuple`) cannot themselves be `Nullable` in ClickHouse, so nullability is applied to their elements:

```typescript
array(string());             // Array(Nullable(String))
array(string().notNull());   // Array(String)
```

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

`selectDistinct`, `innerJoin`, `rightJoin`, `fullJoin` and `crossJoin` are also available. ClickHouse functions are used through the `sql` template:

```typescript
const perMonth = await db
  .select({ month: sql`toStartOfMonth(${users.createdAt})`, count: sql<number>`count(*)` })
  .from(users)
  .groupBy(sql`toStartOfMonth(${users.createdAt})`);
```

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

`drizzle-kit` support for ClickHouse is still in progress in v1 - only parts of it (introspection and studio groundwork) exist so far, so `drizzle-kit generate`, `push`, `pull` and `migrate` are not available for ClickHouse yet.

## Limitations

- **No transactions.** `db.transaction()` throws; `drizzle-kit migrate` applies statements sequentially.
- **No foreign keys, unique constraints or enforced primary keys.** In ClickHouse the `PRIMARY KEY` clause only affects the sorting index.
- **No `RETURNING`.** Insert/update/delete do not return rows (`INSERT ... RETURNING` only exists in very recent ClickHouse versions and is not exposed).
- **No `ON CONFLICT` / `ON DUPLICATE KEY`.** Deduplication is handled by table engines such as `ReplacingMergeTree`.
- **No relational queries (`db.query.*`) yet.**
- **No `LATERAL` joins, index hints or `FOR UPDATE`.**
- **No CTEs (`$with`/`with`) yet.**
- `drizzle-kit` ClickHouse support is still in progress in v1: `generate`, `push`, `pull`, `migrate` and `export` are not available yet.
