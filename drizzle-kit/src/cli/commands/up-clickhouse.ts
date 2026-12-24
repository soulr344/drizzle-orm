import chalk from 'chalk';
import { writeFileSync } from 'fs';
import { createDDL, makeColumn, makeTable, makeView } from '../../dialects/clickhouse/ddl';
import type { ClickhouseSnapshot } from '../../dialects/clickhouse/snapshot';
import { normalizeExpression, normalizeSettings, normalizeType } from '../../dialects/clickhouse/grammar';
import { prepareOutFolder, validateWithReport } from '../../utils/utils-node';
import { outputFormat } from '../context';
import { migrateToFoldersV3 } from './utils';

export const upClickhouseHandler = (out: string): string[] => {
	migrateToFoldersV3(out);

	const { snapshots } = prepareOutFolder(out);
	const report = validateWithReport(snapshots, 'clickhouse');

	const upgraded: string[] = [];
	for (const path of report.nonLatest) {
		const raw = report.rawMap[path] as Record<string, any>;
		const snapshot = upToV2(raw);
		if (outputFormat() === 'text') console.log(`[${chalk.green('✓')}] ${path}`);
		writeFileSync(path, JSON.stringify(snapshot, null, 2));
		upgraded.push(path);
	}

	if (outputFormat() === 'text') console.log("Everything's fine 🐶🔥");

	return upgraded;
};

const normalizeOptionalExpression = (value: unknown): string | null => {
	return typeof value === 'string' && value.length > 0 ? normalizeExpression(value) : null;
};

export const upToV2 = (it: Record<string, any>): ClickhouseSnapshot => {
	if (Array.isArray(it.ddl)) {
		return {
			version: '2',
			dialect: 'clickhouse',
			id: it.id,
			prevIds: Array.isArray(it.prevIds) ? it.prevIds : [],
			ddl: it.ddl,
			renames: Array.isArray(it.renames) ? it.renames : [],
		} as ClickhouseSnapshot;
	}

	const ddl = createDDL();

	for (const table of Object.values(it.tables ?? {}) as any[]) {
		ddl.tables.push(makeTable({
			name: table.name,
			engine: table.engine ?? null,
			engineArgs: table.engineArgs ?? [],
			orderBy: table.orderBy ?? [],
			partitionBy: table.partitionBy ?? [],
			primaryKey: table.primaryKey ?? [],
			sampleBy: table.sampleBy ?? [],
			ttl: normalizeOptionalExpression(table.ttl),
			settings: normalizeSettings(
				Object.entries(table.settings ?? {}).map(([key, value]) => `${key}=${value}`),
			),
			comment: table.comment ?? null,
		}));

		for (const column of Object.values(table.columns ?? {}) as any[]) {
			ddl.columns.push(makeColumn({
				table: table.name,
				name: column.name,
				type: normalizeType(column.type),
				default: column.default === undefined ? null : String(column.default),
				defaultKind: column.defaultKind ?? null,
				codec: Array.isArray(column.codec) ? column.codec.map(String) : [],
				ttl: normalizeOptionalExpression(column.ttl),
			}));
		}
	}

	for (const view of Object.values(it.views ?? {}) as any[]) {
		if (view.existing) continue;
		ddl.views.push(makeView({
			name: view.name,
			materialized: Boolean(view.materialized),
			definition: view.definition ?? '',
			engine: view.engine ?? null,
			engineArgs: view.engineArgs ?? [],
			to: view.to ?? null,
			orderBy: view.orderBy ?? [],
			partitionBy: view.partitionBy ?? [],
			primaryKey: view.primaryKey ?? [],
			sampleBy: view.sampleBy ?? [],
			ttl: normalizeOptionalExpression(view.ttl),
			settings: normalizeSettings(
				Object.entries(view.settings ?? {}).map(([key, value]) => `${key}=${value}`),
			),
		}));
	}

	return {
		version: '2',
		dialect: 'clickhouse',
		id: it.id,
		prevIds: it.prevId ? [it.prevId] : [],
		ddl: ddl.entities.list(),
		renames: [],
	};
};
