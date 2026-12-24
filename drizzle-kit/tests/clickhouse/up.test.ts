import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { runWithCliContext } from 'src/cli/context';
import { upClickhouseHandler, upToV2 } from 'src/cli/commands/up-clickhouse';
import { snapshotValidator } from 'src/dialects/clickhouse/snapshot';
import { validatorForDialect } from 'src/utils/utils-node';

const root = 'tests/clickhouse/tmp/up';

beforeEach(() => {
	rmSync(root, { recursive: true, force: true });
	mkdirSync(join(root, 'meta'), { recursive: true });
});

afterEach(() => {
	rmSync(root, { recursive: true, force: true });
});

const oldSnapshot = {
	version: '1',
	dialect: 'clickhouse',
	id: 'old-snapshot-id',
	prevId: 'prev-snapshot-id',
	tables: {
		'\u0000users': {
			name: 'users',
			engine: 'MergeTree',
			engineArgs: [],
			orderBy: ['id'],
			partitionBy: ['toYYYYMM(createdAt)'],
			primaryKey: ['id'],
			sampleBy: [],
			ttl: 'createdAt + INTERVAL 1 DAY',
			settings: { allow_nullable_key: '1', index_granularity: '8192' },
			comment: 'old comment',
			columns: {
				id: { name: 'id', type: 'UInt32', notNull: true },
				name: {
					name: 'name',
					type: 'Nullable(String)',
					notNull: false,
					default: "'x'",
					codec: ['ZSTD(1)'],
					ttl: 'ttlCol + INTERVAL 1 DAY',
				},
				createdAt: { name: 'createdAt', type: 'DateTime64(3)', notNull: true },
				mat: {
					name: 'mat',
					type: 'Nullable(UInt32)',
					notNull: false,
					default: 'id + 1',
					defaultKind: 'materialized',
				},
			},
			indexes: {},
			foreignKeys: {},
		},
	},
	views: {
		'\u0000users_view': {
			name: 'users_view',
			definition: 'SELECT id FROM users',
			materialized: false,
			existing: false,
		},
		'\u0000users_mv': {
			name: 'users_mv',
			definition: 'SELECT id FROM users',
			materialized: true,
			existing: false,
			engine: 'MergeTree',
			engineArgs: [],
			orderBy: ['id'],
			settings: { allow_nullable_key: '1' },
		},
		'\u0000existing_view': {
			name: 'existing_view',
			definition: undefined,
			materialized: false,
			existing: true,
		},
	},
	_meta: {
		tables: { '\u0000users': 'users' },
		columns: { '\u0000users.id': 'id' },
	},
};

test('upgrades old snapshot files and journal layout', async () => {
	writeFileSync(
		join(root, 'meta', '_journal.json'),
		JSON.stringify({
			version: '7',
			dialect: 'clickhouse',
			entries: [{ idx: 0, version: '7', when: 1700000000000, tag: '0000_init', breakpoints: true }],
		}),
	);
	writeFileSync(join(root, 'meta', '0000_snapshot.json'), JSON.stringify(oldSnapshot));
	writeFileSync(join(root, '0000_init.sql'), 'CREATE TABLE users (id UInt32) ENGINE = MergeTree ORDER BY id;\n');

	const upgraded = await runWithCliContext({ output: 'text', interactive: false }, () => upClickhouseHandler(root));
	expect(upgraded).toHaveLength(1);
	expect(existsSync(join(root, 'meta'))).toBe(false);
	const folder = join(root, '20231114221320_init');
	expect(existsSync(join(folder, 'migration.sql'))).toBe(true);
	expect(readFileSync(join(folder, 'migration.sql'), 'utf8')).toContain('CREATE TABLE users');

	const snapshot = JSON.parse(readFileSync(join(folder, 'snapshot.json'), 'utf8'));
	expect(snapshotValidator.parse(snapshot).success).toBe(true);
	expect(snapshot.version).toBe('2');
	expect(snapshot.id).toBe('old-snapshot-id');
	expect(snapshot.prevIds).toEqual(['prev-snapshot-id']);
	const table = snapshot.ddl.find((it: any) => it.entityType === 'tables');
	expect(table).toEqual({
		entityType: 'tables',
		name: 'users',
		engine: 'MergeTree',
		engineArgs: [],
		orderBy: ['id'],
		partitionBy: ['toYYYYMM(createdAt)'],
		primaryKey: ['id'],
		sampleBy: [],
		ttl: 'createdAt + toIntervalDay(1)',
		settings: ['allow_nullable_key=1'],
		comment: 'old comment',
	});
	const columns = snapshot.ddl.filter((it: any) => it.entityType === 'columns');
	expect(columns.find((it: any) => it.name === 'name')).toEqual({
		entityType: 'columns',
		table: 'users',
		name: 'name',
		type: 'Nullable(String)',
		default: "'x'",
		defaultKind: null,
		codec: ['ZSTD(1)'],
		ttl: 'ttlCol + toIntervalDay(1)',
		comment: null,
	});
	expect(columns.find((it: any) => it.name === 'mat')).toEqual(expect.objectContaining({
		default: 'id + 1',
		defaultKind: 'materialized',
	}));

	const views = snapshot.ddl.filter((it: any) => it.entityType === 'views');
	expect(views).toEqual([
		expect.objectContaining({
			name: 'users_view',
			materialized: false,
			definition: 'SELECT id FROM users',
			engine: null,
			to: null,
		}),
		expect.objectContaining({
			name: 'users_mv',
			materialized: true,
			definition: 'SELECT id FROM users',
			engine: 'MergeTree',
			orderBy: ['id'],
			settings: ['allow_nullable_key=1'],
		}),
	]);

	expect(validatorForDialect('clickhouse')(snapshot)).toEqual({ status: 'valid' });

	// Running up again does nothing.
	const second = await runWithCliContext({ output: 'text', interactive: false }, () => upClickhouseHandler(root));
	expect(second).toEqual([]);
});

test('upToV2 keeps snapshots that are already in the current format', () => {
	const current = upToV2(oldSnapshot);
	expect(upToV2(current)).toEqual(current);
});


test('accepts v2 snapshots written before column comments and indexes were tracked', () => {
	const snapshot = {
		version: '2',
		dialect: 'clickhouse',
		id: 'old-v2',
		prevIds: [],
		renames: [],
		ddl: [
			{
				entityType: 'tables',
				name: 'users',
				engine: 'MergeTree',
				engineArgs: [],
				orderBy: ['id'],
				partitionBy: [],
				primaryKey: ['id'],
				sampleBy: [],
				ttl: null,
				settings: [],
				comment: null,
			},
			{
				entityType: 'columns',
				table: 'users',
				name: 'id',
				type: 'UInt32',
				default: null,
				defaultKind: null,
				codec: [],
				ttl: null,
			},
		],
	};
	expect(snapshotValidator.parse(snapshot).success).toBe(true);
});
