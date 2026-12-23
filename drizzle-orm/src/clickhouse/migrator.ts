import type { MigrationConfig } from '~/migrator.ts';
import { readMigrationFiles } from '~/migrator.ts';
import type { MigrationRunner } from '~/up-migrations/utils.ts';
import { runAsyncProgram } from '~/runtime/async.ts';
import { migrate as migrateProgram } from '~/up-migrations/clickhouse-program.ts';
import type { AnyRelations } from '~/relations.ts';
import type { ClickHouseJsDatabase } from './driver.ts';

export async function migrate<TRelations extends AnyRelations>(
	db: ClickHouseJsDatabase<TRelations>,
	config: MigrationConfig,
) {
	const migrations = readMigrationFiles(config);

	const runner: MigrationRunner = {
		execute: (query) => db.session.execute(query),
		objects: (query) => db.session.objects(query),
		// ClickHouse has no transactions: statements apply one by one
		atomically: async (statements) => {
			for (const statement of statements) {
				await db.session.execute(statement);
			}
		},
	};

	return runAsyncProgram(() => migrateProgram(migrations, runner, config));
}
