import chalk from 'chalk';
import { writeFileSync } from 'fs';
import type { TaskView } from 'hanji';
import { renderWithTask } from 'hanji';
import { render } from 'hanji';
import { join } from 'path';
import { createDDL, interimToDDL } from '../../dialects/clickhouse/ddl';
import { ddlDiff } from '../../dialects/clickhouse/diff';
import { fromDatabaseForDrizzle } from '../../dialects/clickhouse/introspect';
import { toJsonSnapshot } from '../../dialects/clickhouse/snapshot';
import { ddlToTypeScript } from '../../dialects/clickhouse/typescript';
import type { EntityFilter } from '../../dialects/pull-utils';
import { prepareEntityFilter } from '../../dialects/pull-utils';
import type { DB } from '../../utils';
import { mockResolver } from '../../utils/mocks';
import { prepareOutFolder } from '../../utils/utils-node';
import type { connectToClickHouse } from '../connections';
import { outputFormat } from '../context';
import { CommandOutputCliError } from '../errors';
import type { Casing, EntitiesFilterConfig } from '../validations/common';
import type { ClickHouseCredentials } from '../validations/clickhouse';
import type { IntrospectStage, IntrospectStatus } from '../views';
import { humanLog, IntrospectProgress } from '../views';
import { writeResult } from './generate-common';
import { relationsToTypeScript, summarizeSchemaMappingErrors } from './pull-common';

export const handle = async (
	casing: Casing,
	out: string,
	breakpoints: boolean,
	credentials: ClickHouseCredentials,
	filters: EntitiesFilterConfig,
	migrations: {
		schema: string;
		table: string;
	},
	init: boolean,
	db?: Awaited<ReturnType<typeof connectToClickHouse>>,
) => {
	if (!db) {
		const { connectToClickHouse } = await import('../connections');
		db = await connectToClickHouse(credentials);
	}

	const text = outputFormat() === 'text';
	const filter = prepareEntityFilter('clickhouse', filters, []);
	let schema: Awaited<ReturnType<typeof fromDatabaseForDrizzle>>;
	if (text) {
		const progress = new IntrospectProgress();
		({ schema } = await introspect({
			db: db.db,
			database: db.database,
			progress,
			progressCallback: (stage, count, status) => {
				progress.update(stage, count, status);
			},
			filter,
			migrations,
		}));
	} else {
		schema = await fromDatabaseForDrizzle(db.db, db.database, filter, () => {}, () => {}, migrations);
	}
	const { ddl, errors } = interimToDDL(schema, 'pull');

	if (errors.length > 0) {
		throw new CommandOutputCliError('pull', 'Failed to map the introspected schema', {
			errors: summarizeSchemaMappingErrors(errors),
		});
	}

	const ts = ddlToTypeScript(ddl, schema.viewColumns, casing, 'clickhouse');
	const relations = relationsToTypeScript([], casing);

	const schemaFile = join(out, 'schema.ts');
	writeFileSync(schemaFile, ts.file);

	const relationsFile = join(out, 'relations.ts');
	writeFileSync(relationsFile, relations.file);
	humanLog();

	let snapshotPath: string;
	let migrationPath: string | undefined;
	const { snapshots } = prepareOutFolder(out);

	if (snapshots.length === 0) {
		const { sqlStatements } = await ddlDiff(
			createDDL(),
			ddl,
			mockResolver(new Set()),
			mockResolver(new Set()),
			mockResolver(new Set()),
			'push',
		);

		({ snapshotPath, migrationPath } = writeResult({
			snapshot: toJsonSnapshot(ddl, [], []),
			sqlStatements,
			renames: [],
			init,
			outFolder: out,
			breakpoints,
			type: 'introspect',
			snapshots,
		}));
	} else {
		snapshotPath = snapshots[snapshots.length - 1];
		if (text) {
			render(
				`[${
					chalk.blue(
						'i',
					)
				}] No SQL generated, you already have migrations in project`,
			);
		}
	}

	if (text) {
		render(
			`[${
				chalk.green(
					'✓',
				)
			}] Your schema file is ready ➜ ${chalk.bold.underline.blue(schemaFile)} 🚀`,
		);
		render(
			`[${
				chalk.green(
					'✓',
				)
			}] Your relations file is ready ➜ ${
				chalk.bold.underline.blue(
					relationsFile,
				)
			} 🚀`,
		);
	}

	return {
		schemaPath: schemaFile,
		relationsPath: relationsFile,
		snapshotPath,
		...(migrationPath ? { migrationPath } : {}),
	};
};

export const introspect = async (props: {
	db: DB;
	database: string;
	filter: EntityFilter;
	progress: TaskView;
	progressCallback?: (
		stage: IntrospectStage,
		count: number,
		status: IntrospectStatus,
	) => void;
	migrations: {
		table: string;
		schema: string;
	};
}) => {
	const { db, database, progress, filter, migrations } = props;
	const pcb = props.progressCallback ?? (() => {});

	const res = await renderWithTask(
		progress,
		fromDatabaseForDrizzle(db, database, filter, pcb, undefined, migrations),
	);
	return { schema: res };
};
