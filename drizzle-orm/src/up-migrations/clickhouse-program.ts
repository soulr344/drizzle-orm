import type { MigrationConfig, MigratorInitFailResponse } from '~/migrator.ts';
import { getMigrationsToRun, type MigrationMeta } from '~/migrator.utils.ts';
import { perform, type QueryProgram } from '~/runtime/core.ts';
import { type SQL, sql } from '~/sql/sql.ts';
import { GET_VERSION_FOR, matchMigrationRows, type MigrationRunner, type UpgradeResult } from './utils.ts';

interface MigrationRow {
	id: number;
	hash: string;
	created_at: string;
	name: string | null;
	applied_statements?: string[] | null;
}

/**
 * Upgrade from version 0 to version 1:
 * 1. Read all existing DB migrations
 * 2. Match each DB row to a local migration with `matchMigrationRows`
 * 3. Create the extra columns and backfill names for matched migrations
 */
function* upToV1(
	migrationsTable: string,
	runner: MigrationRunner,
	localMigrations: MigrationMeta[],
): QueryProgram<void> {
	const table = sql`${sql.identifier(migrationsTable)}`;

	// 1. Read all existing DB migrations.
	// The 0.x ClickHouse schema had no `id`: the row's time identifies it
	const dbRows = yield* perform<{ id: unknown; hash: string; created_at: string }[]>(
		runner.objects(
			sql`SELECT created_at AS id, hash, toString(created_at) AS created_at FROM ${table} ORDER BY created_at ASC`,
			['id', 'hash', 'created_at'],
		),
	);

	const toApply = matchMigrationRows(dbRows, localMigrations);

	// 3. Create the extra columns and backfill names for matched migrations
	const statements: SQL[] = [
		sql`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS ${sql.identifier('id')} UInt64 DEFAULT created_at`,
		sql`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS ${sql.identifier('name')} String`,
		sql`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS ${sql.identifier('applied_at')} DateTime DEFAULT now()`,
	];
	for (const { row, name } of toApply) {
		statements.push(
			sql`ALTER TABLE ${table} UPDATE ${sql.identifier('name')} = ${name} WHERE ${
				sql.identifier('created_at')
			} = ${row.created_at} SETTINGS mutations_sync = 1`,
		);
	}

	yield* perform(runner.atomically(statements));
}

/**
 * Detects the current version of the migrations table schema and upgrades it if needed.
 *
 * Version 0: Original schema (hash, created_at)
 * Version 1: Extended schema (id, hash, created_at, name, applied_at)
 */
export function* upgradeIfNeeded(
	migrationsTable: string,
	runner: MigrationRunner,
	localMigrations: MigrationMeta[],
): QueryProgram<UpgradeResult> {
	// Check if the table exists at all
	const result = yield* perform<unknown[]>(
		runner.objects(
			sql`SELECT 1 FROM system.tables WHERE database = currentDatabase() AND name = ${migrationsTable}`,
			['1'],
		),
	);

	if (result.length === 0) {
		return { newDb: true };
	}

	// Table exists, check table shape
	const rows = yield* perform<{ name: string }[]>(
		runner.objects(
			sql`SELECT name FROM system.columns WHERE database = currentDatabase() AND table = ${migrationsTable} ORDER BY position`,
			['name'],
		),
	);

	const version = GET_VERSION_FOR.clickhouse(rows.map((r) => r.name));

	if (version < 1) yield* upToV1(migrationsTable, runner, localMigrations);

	return { newDb: false };
}

/**
 * Applies the migrations that the database doesn't have yet. ClickHouse has no transactions, so statements run one
 * by one. With `init`, records the single local migration as applied, or gives the reason it can't
 */
export function* migrate(
	migrations: MigrationMeta[],
	runner: MigrationRunner,
	config: Omit<MigrationConfig, 'migrationsSchema'>,
): QueryProgram<void | MigratorInitFailResponse> {
	const migrationsTable = config.migrationsTable ?? '__drizzle_migrations';
	const table = sql.identifier(migrationsTable);
	const record = (migration: MigrationMeta) =>
		sql`insert into ${table} (${sql.identifier('id')}, ${sql.identifier('hash')}, ${
			sql.identifier('created_at')
		}, ${sql.identifier('name')}) values(${migration.folderMillis}, ${migration.hash}, ${migration.folderMillis}, ${migration.name})`;

	// Detect DB version and upgrade table schema if needed
	const { newDb } = yield* upgradeIfNeeded(migrationsTable, runner, migrations);

	if (newDb) {
		yield* perform(
			runner.execute(sql`
				CREATE TABLE IF NOT EXISTS ${table} (
					id UInt64,
					hash String,
					created_at Int64,
					name String,
					applied_at DateTime DEFAULT now()
				) ENGINE = MergeTree ORDER BY id
			`),
		);
	}

	const dbMigrations = yield* perform<MigrationRow[]>(
		runner.objects(
			sql`select id, hash, toString(created_at) as created_at, name from ${table}`,
			['id', 'hash', 'created_at', 'name'],
		),
	);

	if (config.init) {
		if (dbMigrations.length) return { exitCode: 'databaseMigrations' as const };
		if (migrations.length > 1) return { exitCode: 'localMigrations' as const };

		const [migration] = migrations;
		if (!migration) return;

		yield* perform(runner.atomically([record(migration)]));
		return;
	}

	const statements: SQL[] = [];
	for (const migration of getMigrationsToRun({ localMigrations: migrations, dbMigrations })) {
		for (const statement of migration.sql) statements.push(sql.raw(statement));
		statements.push(record(migration));
	}

	if (statements.length) yield* perform(runner.atomically(statements));
}
