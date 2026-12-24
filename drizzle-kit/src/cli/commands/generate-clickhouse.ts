import { type Column, createDDL, interimToDDL, type Table, type View } from '../../dialects/clickhouse/ddl';
import { ddlDiff, ddlDiffDry } from '../../dialects/clickhouse/diff';
import { fromDrizzleSchema, prepareFromSchemaFiles } from '../../dialects/clickhouse/drizzle';
import { prepareSnapshot } from '../../dialects/clickhouse/serializer';
import { prepareOutFolder } from '../../utils/utils-node';
import { outputFormat } from '../context';
import { CommandOutputCliError } from '../errors';
import { resolver } from '../prompts';
import { explain, explainJsonOutput, humanLog, clickhouseSchemaError } from '../views';
import type { CheckHandlerResult } from './check';
import { writeResult } from './generate-common';
import type { ExportConfig, GenerateConfig } from './utils';

export const handle = async (
	config: GenerateConfig,
	checkResult?: CheckHandlerResult,
) => {
	const { out: outFolder, filenames } = config;
	const json = outputFormat() === 'json';

	const { snapshots } = prepareOutFolder(outFolder);
	const { ddlCur, ddlPrev, metadata, snapshot, custom } = await prepareSnapshot(
		snapshots,
		filenames,
		checkResult,
	);

	if (config.custom) {
		return writeResult({
			snapshot: custom,
			sqlStatements: [],
			outFolder,
			name: config.name,
			breakpoints: config.breakpoints,
			dialect: 'clickhouse',
			type: 'custom',
			renames: [],
			snapshots,
		});
	}

	const { sqlStatements, renames, groupedStatements, statements } = await ddlDiff(
		ddlPrev,
		ddlCur,
		resolver<Table>('table', config.hints),
		resolver<Column>('column', config.hints),
		resolver<View>('view', config.hints),
		'default',
		metadata,
	);

	if (config.hints.hasMissingHints()) {
		return config.hints.toResponse();
	}

	if (config.explain) {
		if (json) {
			if (sqlStatements.length === 0) {
				return { status: 'no_changes' as const, dialect: 'clickhouse' };
			}
			return explainJsonOutput('clickhouse', statements, []);
		}
		const explainMessage = explain('clickhouse', groupedStatements, []);
		if (explainMessage) {
			humanLog(explainMessage);
		}
		return { status: 'ok' as const, dialect: 'clickhouse' };
	}

	return writeResult({
		snapshot,
		sqlStatements,
		outFolder,
		name: config.name,
		breakpoints: config.breakpoints,
		dialect: 'clickhouse',
		renames,
		snapshots,
	});
};

export const handleExport = async (config: ExportConfig) => {
	const res = await prepareFromSchemaFiles(config.filenames);
	const { schema, metadata } = fromDrizzleSchema(res.tables, res.views);
	const { ddl, errors } = interimToDDL(schema);

	if (errors.length > 0) {
		throw new CommandOutputCliError('export', errors.map((it) => clickhouseSchemaError(it)).join('\n'), {
			stage: 'ddl',
			dialect: 'clickhouse',
		});
	}

	const { sqlStatements } = await ddlDiffDry(createDDL(), ddl, 'default', metadata);
	return { statements: sqlStatements, warnings: [] };
};
