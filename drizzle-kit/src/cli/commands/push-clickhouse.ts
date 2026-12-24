import chalk from 'chalk';
import { render } from 'hanji';
import { extractClickhouseExisting } from '../../dialects/drizzle';
import type { Column, ClickhouseDDL, Table, View } from '../../dialects/clickhouse/ddl';
import { interimToDDL } from '../../dialects/clickhouse/ddl';
import { ddlDiff } from '../../dialects/clickhouse/diff';
import { normalizeDdlExpressions } from '../../dialects/clickhouse/expr-normalize';
import type { JsonStatement } from '../../dialects/clickhouse/statements';
import { prepareEntityFilter } from '../../dialects/pull-utils';
import type { DB } from '../../utils';
import { quoteName } from '../../dialects/clickhouse/grammar';
import { connectToClickHouse } from '../connections';
import { isInteractive, outputFormat } from '../context';
import { CommandOutputCliError } from '../errors';
import type { HintsHandler } from '../hints';
import { highlightSQL } from '../highlighter';
import { resolver } from '../prompts';
import { Select } from '../selector-ui';
import type { EntitiesFilterConfig } from '../validations/common';
import type { ClickHouseCredentials } from '../validations/clickhouse';
import {
	EmptyProgressView,
	explain,
	explainJsonOutput,
	humanLog,
	clickhouseSchemaError,
	ProgressView,
} from '../views';
import { introspect } from './pull-clickhouse';
import {
	changeColumnTypeWarning,
	dropColumnWarning,
	dropTableWarning,
	nameWithRename,
} from './warnings';

export const handle = async (
	filenames: string[],
	credentials: ClickHouseCredentials,
	verbose: boolean,
	force: boolean,
	filters: EntitiesFilterConfig,
	explainFlag: boolean,
	migrations: {
		table: string;
		schema: string;
	},
	hints: HintsHandler,
) => {
	const json = outputFormat() === 'json';

	const { prepareFromSchemaFiles, fromDrizzleSchema } = await import('../../dialects/clickhouse/drizzle');
	const res = await prepareFromSchemaFiles(filenames);

	const existing = extractClickhouseExisting(res.views);
	const filter = prepareEntityFilter('clickhouse', filters, existing);

	const db = await connectToClickHouse(credentials);
	const progress = json
		? new EmptyProgressView()
		: new ProgressView(
			'Pulling schema from database...',
			'Pulling schema from database...',
		);

	const { schema: interimFromDB } = await introspect({
		db: db.db,
		database: db.database,
		progress,
		filter,
		migrations,
	});

	const { schema: interimFromFiles, metadata } = fromDrizzleSchema(res.tables, res.views);

	const { ddl: ddl1 } = interimToDDL(interimFromDB, 'pull');
	const { ddl: ddl2, errors: errors1 } = interimToDDL(interimFromFiles);

	if (errors1.length > 0) {
		throw new CommandOutputCliError('push', errors1.map((it) => clickhouseSchemaError(it)).join('\n'), {
			stage: 'ddl',
			dialect: 'clickhouse',
		});
	}

	await normalizeDdlExpressions(db.db, ddl1);
	await normalizeDdlExpressions(db.db, ddl2);

	const { sqlStatements, statements, groupedStatements } = await ddlDiff(
		ddl1,
		ddl2,
		resolver<Table>('table', hints),
		resolver<Column>('column', hints),
		resolver<View>('view', hints),
		'push',
		metadata,
	);

	if (hints.hasMissingHints()) {
		return hints.toResponse();
	}

	if (sqlStatements.length === 0) {
		if (!json) {
			render(`[${chalk.blue('i')}] No changes detected`);
		}
		return { status: 'no_changes' as const, dialect: 'clickhouse' };
	}

	const suggestionHints = await suggestions(db.db, statements, ddl2, hints);

	if (hints.hasMissingHints()) {
		return hints.toResponse();
	}

	if (explainFlag) {
		if (json) {
			return explainJsonOutput('clickhouse', statements, suggestionHints);
		}
		const explainMessage = explain('clickhouse', groupedStatements, suggestionHints);
		if (explainMessage) {
			humanLog(explainMessage);
		}
		return { status: 'ok' as const, dialect: 'clickhouse' };
	}

	if (!force && !json && isInteractive() && suggestionHints.length > 0) {
		const { data } = await render(new Select(['No, abort', 'Yes, I want to execute all statements']));

		if (data?.index === 0) {
			render(`[${chalk.red('x')}] All changes were aborted`);
			process.exit(0);
		}
	}

	const lossStatements = suggestionHints.map((x) => x.statement).filter((x) => typeof x !== 'undefined');

	for (const statement of [...lossStatements, ...sqlStatements]) {
		if (statement.trim().startsWith('--')) continue;
		if (verbose) humanLog(highlightSQL(statement));

		await db.db.query(statement);
	}

	if (!json) {
		render(`[${chalk.green('\u2713')}] Changes applied`);
	}
	return { status: 'ok' as const, dialect: 'clickhouse' };
};

export const suggestions = async (
	db: DB,
	jsonStatements: JsonStatement[],
	ddl2: ClickhouseDDL,
	hints: HintsHandler,
) => {
	const json = outputFormat() === 'json';
	const useHints = json || !isInteractive();
	const grouped: { hint: string; statement?: string }[] = [];

	for (const statement of jsonStatements) {
		if (statement.type === 'drop_table') {
			const entity = ['public', statement.table] as const;
			if (hints.matchConfirm('table', entity)) continue;
			const res = await db.query(`select 1 from ${quoteName(statement.table)} limit 1`);

			if (res.length > 0) {
				if (useHints) {
					hints.pushMissingHint({ type: 'confirm_data_loss', kind: 'table', entity, reason: 'non_empty' });
				} else {
					grouped.push({ hint: dropTableWarning(quoteName(statement.table)) });
				}
			}
			continue;
		}

		if (statement.type === 'drop_column') {
			const column = statement.column;
			const entity = ['public', column.table, column.name] as const;
			if (hints.matchConfirm('column', entity)) continue;
			const res = await db.query(
				`select 1 from ${quoteName(column.table)} where ${quoteName(column.name)} is not null limit 1`,
			);
			if (res.length === 0) continue;

			if (useHints) {
				hints.pushMissingHint({ type: 'confirm_data_loss', kind: 'column', entity, reason: 'non_empty' });
			} else {
				grouped.push({
					hint: dropColumnWarning(quoteName(column.name), quoteName(column.table)),
				});
			}
			continue;
		}

		if (statement.type === 'alter_column') {
			const { diff, column } = statement;
			if (diff.type) {
				const entity = ['public', column.table, column.name] as const;
				if (!hints.matchConfirm('column', entity)) {
					if (useHints) {
						hints.pushMissingHint({
							type: 'confirm_data_loss',
							kind: 'column',
							entity,
							reason: 'type_change',
							reason_details: { from: diff.type.from, to: diff.type.to },
						});
					} else {
						grouped.push({
							hint: changeColumnTypeWarning(
								nameWithRename(quoteName(statement.origin.column), quoteName(column.name)),
								quoteName(column.table),
								diff.type.from,
								diff.type.to,
							),
						});
					}
				}
			}
			continue;
		}
	}

	// Keep `ddl2` referenced for parity with the other dialect suggestion helpers.
	void ddl2;

	return grouped;
};
