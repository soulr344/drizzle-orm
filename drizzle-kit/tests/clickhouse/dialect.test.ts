import { sql } from 'drizzle-orm';
import {
	aggregateFunction,
	array,
	clickhouseMaterializedView,
	clickhouseTable,
	clickhouseView,
	date,
	dateTime64,
	decimal,
	enum8,
	json,
	lowCardinality,
	map,
	mergeTree,
	nested,
	replacingMergeTree,
	string,
	tuple,
	uint32,
	uint64,
	variant,
} from 'drizzle-orm/clickhouse-core';
import { describe, expect, test } from 'vitest';
import { createDDL, interimToDDL } from 'src/dialects/clickhouse/ddl';
import { ddlDiff, ddlDiffDry } from 'src/dialects/clickhouse/diff';
import { defaultFromColumn, fromDrizzleSchema } from 'src/dialects/clickhouse/drizzle';
import { ddlToTypeScript } from 'src/dialects/clickhouse/typescript';
import { mockResolver } from 'src/utils/mocks';

const build = (tables: any[], views: any[] = []) => {
	const { schema, metadata } = fromDrizzleSchema(tables, views);
	const { ddl, errors } = interimToDDL(schema);
	return { schema, metadata, ddl, errors };
};

describe('clickhouse kit ddl', () => {
	const users = clickhouseTable('users', {
		id: uint32().notNull(),
		name: string(),
		createdAt: dateTime64().notNull(),
	}, (t) => ({
		engine: mergeTree(),
		orderBy: [t.id],
		partitionBy: [sql`toYYYYMM(${t.createdAt})`],
		sampleBy: [t.id],
		ttl: sql`${t.createdAt} + INTERVAL 1 DAY`,
		settings: { index_granularity: 8192, allow_nullable_key: 1 },
		comment: 'users table',
	}));

	test('creates tables with engine, keys, ttl, settings and comment', async () => {
		const { ddl, errors } = build([users]);
		expect(errors).toEqual([]);
		const { sqlStatements } = await ddlDiffDry(createDDL(), ddl);
		expect(sqlStatements).toEqual([
			'CREATE TABLE `users` (\n'
			+ '\t`id` UInt32,\n'
			+ '\t`name` Nullable(String),\n'
			+ '\t`createdAt` DateTime64(3)\n'
			+ ') ENGINE = MergeTree()\n'
			+ 'PARTITION BY (toYYYYMM(createdAt))\n'
			+ 'ORDER BY (id)\n'
			+ 'SAMPLE BY (id)\n'
			+ 'TTL createdAt + toIntervalDay(1)\n'
			+ 'SETTINGS allow_nullable_key = 1\n'
			+ "COMMENT 'users table';",
		]);
	});

	test('engine args and column options', async () => {
		const table = clickhouseTable('events', {
			id: uint32().notNull(),
			version: uint32().notNull(),
			name: string().default('x'),
			created: dateTime64().notNull().default(sql`now()`),
			codec: string().notNull().codec('ZSTD(1)'),
			mat: uint32().materialized(sql`id + 1`),
			ali: uint32().alias(sql`id`),
			eph: string().ephemeral(),
			ttl: date().notNull().ttl(sql`ttl + INTERVAL 1 DAY`),
		}, (t) => ({
			engine: replacingMergeTree(t.version),
			orderBy: [t.id, t.version],
			primaryKey: [t.id],
		}));

		const { ddl } = build([table]);
		const { sqlStatements } = await ddlDiffDry(createDDL(), ddl);
		expect(sqlStatements).toEqual([
			'CREATE TABLE `events` (\n'
			+ '\t`id` UInt32,\n'
			+ '\t`version` UInt32,\n'
			+ "\t`name` Nullable(String) DEFAULT 'x',\n"
			+ '\t`created` DateTime64(3) DEFAULT now(),\n'
			+ '\t`codec` String CODEC(ZSTD(1)),\n'
			+ '\t`mat` Nullable(UInt32) MATERIALIZED id + 1,\n'
			+ '\t`ali` Nullable(UInt32) ALIAS id,\n'
			+ '\t`eph` Nullable(String) EPHEMERAL,\n'
			+ '\t`ttl` Date TTL ttl + toIntervalDay(1)\n'
			+ ') ENGINE = ReplacingMergeTree(version)\n'
			+ 'PRIMARY KEY (id)\n'
			+ 'ORDER BY (id, version);',
		]);
	});

	test('column types and defaults', async () => {
		const table = clickhouseTable('types', {
			arr: array(string().notNull()).notNull(),
			arrN: array(string()),
			mp: map(string().notNull(), uint32().notNull()),
			tup: tuple(uint32().notNull(), string()),
			low: lowCardinality(string().notNull()),
			en: enum8({ a: 1, b: -2 }).notNull(),
			dec: decimal({ precision: 10, scale: 2 }).notNull(),
			js: json<{ a: number }>().notNull(),
			vr: variant(uint32().notNull(), string().notNull()),
			str: string().default('it\'s'),
			num: uint32().default(42),
			bool: string().default('x'),
			dt: dateTime64().default('2024-01-02 03:04:05'),
			arrDef: array(uint32().notNull()).default([1, 2]),
			sqlDef: string().default(sql`lower('A')`),
			agg: aggregateFunction('uniq', uint32().notNull()).notNull(),
		});

		const { ddl } = build([table]);
		const columns = ddl.columns.list();
		expect(columns.find((it) => it.name === 'str')?.default).toBe("'it\\'s'");
		expect(columns.find((it) => it.name === 'num')?.default).toBe('42');
		expect(columns.find((it) => it.name === 'dt')?.default).toBe("'2024-01-02 03:04:05'");		expect(columns.find((it) => it.name === 'sqlDef')?.default).toBe("lower('A')");
		expect(columns.find((it) => it.name === 'arr')?.type).toBe('Array(String)');
		expect(columns.find((it) => it.name === 'arrN')?.type).toBe('Array(Nullable(String))');
		expect(columns.find((it) => it.name === 'vr')?.type).toBe('Variant(String, UInt32)');

		const { sqlStatements } = await ddlDiffDry(createDDL(), ddl);
		expect(sqlStatements[0]).toContain('`vr` Variant(String, UInt32)');
		expect(sqlStatements[0]).toContain('`arrN` Array(Nullable(String))');
	});

	test('flattens nested columns', () => {
		const table = clickhouseTable('nested_table', {
			id: uint32().notNull(),
			n: nested({ a: uint32().notNull(), b: string() }),
		});
		const { ddl } = build([table]);
		expect(ddl.columns.list()).toEqual([
			expect.objectContaining({ name: 'id', type: 'UInt32' }),
			expect.objectContaining({ name: 'n.a', type: 'Array(UInt32)' }),
			expect.objectContaining({ name: 'n.b', type: 'Array(Nullable(String))' }),
		]);
	});

	test('defaultFromColumn converts literals and SQL', () => {
		const table = clickhouseTable('defaults', {
			sql: string().default(sql`upper('a')`),
			str: string().default('a'),
			arr: array(uint32().notNull()).default([1, 2]),
			obj: json().default({ a: 1 }),
		});
		expect(defaultFromColumn(table.sql)).toBe("upper('a')");
		expect(defaultFromColumn(table.str)).toBe("'a'");
		expect(defaultFromColumn(table.arr)).toBe('[1, 2]');
		expect(defaultFromColumn(table.obj)).toBe("map('a', 1)");
	});

	test('creates views and materialized views', async () => {
		const active = clickhouseView('active_users').as((qb) =>
			qb.select({ id: users.id }).from(users)
		);
		const target = clickhouseTable('mv_target', {
			id: uint32().notNull(),
		}, (t) => ({ engine: mergeTree(), orderBy: [t.id] }));
		const mvTo = clickhouseMaterializedView('mv_to')
			.to(target)
			.as((qb) => qb.select({ id: users.id }).from(users));
		const mvEngine = clickhouseMaterializedView('mv_engine')
			.engine(mergeTree())
			.orderBy(users.id)
			.partitionBy(sql`toYYYYMM(${users.createdAt})`)
			.ttl(sql`${users.createdAt} + INTERVAL 1 DAY`)
			.settings({ index_granularity: 8192, allow_nullable_key: 1 })
			.as((qb) => qb.select({ id: users.id, createdAt: users.createdAt }).from(users));

		const { ddl } = build([users, target], [active, mvTo, mvEngine]);
		expect(ddl.views.list()).toEqual(expect.arrayContaining([
			expect.objectContaining({ name: 'mv_to', materialized: true, to: 'mv_target', engine: null }),
			expect.objectContaining({ name: 'mv_engine', materialized: true, to: null, engine: 'MergeTree' }),
			expect.objectContaining({ name: 'active_users', materialized: false }),
		]));
		expect(ddl.views.list()).toHaveLength(3);
		const { sqlStatements } = await ddlDiffDry(createDDL(), ddl);
		expect(sqlStatements).toContain(
			'CREATE VIEW `active_users` AS select `id` from `users`;',
		);
		expect(sqlStatements).toContain(
			'CREATE MATERIALIZED VIEW `mv_to` TO `mv_target` AS select `id` from `users`;',
		);
		expect(sqlStatements).toContain(
			'CREATE MATERIALIZED VIEW `mv_engine` ENGINE = MergeTree() PARTITION BY (toYYYYMM(createdAt)) ORDER BY (id) TTL createdAt + toIntervalDay(1) SETTINGS allow_nullable_key = 1 AS select `id`, `createdAt` from `users`;',
		);
	});

	test('skips existing and schema-qualified objects', () => {
		const existing = clickhouseView('existing', { id: uint32() }).existing();
		const { ddl } = build([], [existing]);
		expect(ddl.views.list()).toEqual([]);
	});

	test('sorts created views by dependencies', async () => {
		const v1 = clickhouseView('v1').as((qb) => qb.select({ id: users.id }).from(users));
		const v2 = clickhouseView('v2').as((qb) =>
			qb.select({ id: v1.id }).from(v1).innerJoin(users, sql`v1.id = ${users.id}`)
		);
		const { ddl, metadata } = build([users], [v2, v1]);
		const { statements, sqlStatements } = await ddlDiffDry(createDDL(), ddl, 'default', metadata);
		expect(statements.filter((it) => it.type === 'create_view').map((it: any) => it.view.name)).toEqual([
			'v1',
			'v2',
		]);
		expect(sqlStatements.findIndex((it) => it.includes('CREATE VIEW `v1`')))
			.toBeLessThan(sqlStatements.findIndex((it) => it.includes('CREATE VIEW `v2`')));
	});

	test('drops and alters views', async () => {
		const v1 = clickhouseView('v1').as((qb) => qb.select({ id: users.id }).from(users));
		const v1Changed = clickhouseView('v1').as((qb) =>
			qb.select({ id: users.id }).from(users).where(sql`${users.id} = 1`)
		);
		const { ddl: ddl1, metadata: m1 } = build([users], [v1]);
		const { ddl: ddl2 } = build([users], [v1Changed]);
		const { sqlStatements } = await ddlDiffDry(ddl1, ddl2, 'default', m1);
		expect(sqlStatements).toEqual([
			'DROP VIEW IF EXISTS `v1`;',
			'CREATE VIEW `v1` AS select `id` from `users` where `users`.`id` = 1;',
		]);

		// definition-only changes are ignored by push (ClickHouse normalizes stored definitions)
		const pushDiff = await ddlDiffDry(ddl1, ddl2, 'push', m1);
		expect(pushDiff.sqlStatements).toEqual([]);
	});

	test('renames views and tables', async () => {
		const v1 = clickhouseView('v1').as((qb) => qb.select({ id: users.id }).from(users));
		const v1Renamed = clickhouseView('v1_new').as((qb) => qb.select({ id: users.id }).from(users));
		const usersRenamed = clickhouseTable('users_new', {
			id: uint32().notNull(),
			name: string(),
			createdAt: dateTime64().notNull(),
		}, (t) => ({
			engine: mergeTree(),
			orderBy: [t.id],
			partitionBy: [sql`toYYYYMM(${t.createdAt})`],
			sampleBy: [t.id],
			ttl: sql`${t.createdAt} + INTERVAL 1 DAY`,
			settings: { allow_nullable_key: 1 },
			comment: 'users table',
		}));
		const { ddl: ddl1, metadata: m1 } = build([users], [v1]);
		const { ddl: ddl2, metadata: m2 } = build([usersRenamed], [v1Renamed]);
		const renames = new Set(['users->users_new', 'v1->v1_new']);
		const { sqlStatements } = await ddlDiff(
			ddl1,
			ddl2,
			mockResolver(renames),
			mockResolver(renames),
			mockResolver(renames),
			'default',
			{ ...m2, viewDependencies: m1.viewDependencies },
		);
		expect(sqlStatements).toEqual([
			'RENAME TABLE `users` TO `users_new`;',
			'RENAME TABLE `v1` TO `v1_new`;',
		]);
	});

	test('modifies and renames columns and table metadata', async () => {
		const before = clickhouseTable('t', {
			id: uint32().notNull(),
			name: string(),
			oldCol: uint32(),
		}, (t) => ({
			engine: mergeTree(),
			orderBy: [t.id],
			ttl: sql`${t.id} + 1`,
			comment: 'old',
		}));
		const after = clickhouseTable('t', {
			id: uint32().notNull(),
			name: string().notNull(),
			newCol: uint64().notNull().default(1),
		}, (t) => ({
			engine: mergeTree(),
			orderBy: [t.id],
			ttl: sql`${t.id} + 2`,
			comment: 'new',
			settings: { allow_nullable_key: 1 },
		}));
		const { ddl: ddl1 } = build([before]);
		const { ddl: ddl2 } = build([after]);
		const { sqlStatements } = await ddlDiffDry(ddl1, ddl2, 'default');
		expect(sqlStatements).toEqual(expect.arrayContaining([
			'ALTER TABLE `t` MODIFY COLUMN `name` String;',
			'ALTER TABLE `t` ADD COLUMN `newCol` UInt64 DEFAULT 1;',
			'ALTER TABLE `t` DROP COLUMN `oldCol`;',
			'ALTER TABLE `t` MODIFY SETTING allow_nullable_key = 1;',
			'ALTER TABLE `t` MODIFY TTL id + 2;',
			"ALTER TABLE `t` MODIFY COMMENT 'new';",
		]));

		const renamed = clickhouseTable('t', {
			id: uint32().notNull(),
			renamed: string().notNull(),
			newCol: uint64().notNull().default(1),
		}, (t) => ({
			engine: mergeTree(),
			orderBy: [t.id],
			ttl: sql`${t.id} + 2`,
			comment: 'new',
			settings: { allow_nullable_key: 1 },
		}));
		const { ddl: ddl3 } = build([renamed]);
		const renames = new Set(['t.name->t.renamed']);
		const { sqlStatements: renameSql } = await ddlDiff(
			ddl2,
			ddl3,
			mockResolver(renames),
			mockResolver(renames),
			mockResolver(renames),
			'default',
		);
		expect(renameSql).toEqual(['ALTER TABLE `t` RENAME COLUMN `name` TO `renamed`;']);
	});

	test('warns for unsupported table changes', async () => {
		const before = clickhouseTable('t', {
			id: uint32().notNull(),
			a: uint32().notNull(),
			b: uint32().notNull(),
		}, (t) => ({ engine: mergeTree(), orderBy: [t.id] }));
		const after = clickhouseTable('t', {
			id: uint32().notNull(),
			a: uint32().notNull(),
			b: uint32().notNull(),
		}, (t) => ({
			engine: mergeTree(),
			orderBy: [t.id, t.a],
		}));
		const { ddl: ddl1 } = build([before]);
		const { ddl: ddl2 } = build([after]);
		const { sqlStatements } = await ddlDiffDry(ddl1, ddl2, 'default');
		expect(sqlStatements).toEqual([
			'-- [warning] ClickHouse cannot alter orderBy, primaryKey of table `t` in place (orderBy: ["id"] -> ["id","a"]; primaryKey: ["id"] -> ["id","a"]). Recreate the table manually if this change is required.',
		]);
	});

	test('generates TypeScript declarations', () => {
		const active = clickhouseView('active_users').as((qb) =>
			qb.select({ id: users.id }).from(users)
		);
		const { ddl } = build([users], [active]);
		const ts = ddlToTypeScript(ddl, [{ view: 'active_users', name: 'id', type: 'UInt32' }], 'camel', 'clickhouse');
		expect(ts.file).toContain('export const users = clickhouseTable("users", {');
		expect(ts.file).toContain('id: uint32().notNull(),');
		expect(ts.file).toContain('name: string(),');
		expect(ts.file).toContain('createdAt: dateTime64({ precision: 3 }).notNull(),');
		expect(ts.file).toContain('engine: mergeTree(),');
		expect(ts.file).toContain('orderBy: [t.id],');
		expect(ts.file).toContain('partitionBy: [sql`toYYYYMM(createdAt)`],');
		expect(ts.file).toContain('ttl: sql`createdAt + toIntervalDay(1)`,');
		expect(ts.file).toContain('settings: { allow_nullable_key: 1 },');
		expect(ts.file).toContain('comment: "users table",');
		expect(ts.file).toContain('export const activeUsers = clickhouseView("active_users", {');
		expect(ts.file).toContain('id: uint32().notNull(),');
		expect(ts.file).toContain('.as(sql`select \\`id\\` from \\`users\\``);');
	});
});
