import type { CheckHandlerResult } from '../../cli/commands/check';
import { humanLog, clickhouseSchemaError } from '../../cli/views';
import { assertUnreachable } from '../../utils';
import { findLeafSnapshotIds } from '../../utils/utils-node';
import type { SchemaMetadata } from '../utils';
import type { ClickhouseDDL, SchemaError } from './ddl';
import { createDDL, interimToDDL } from './ddl';
import { fromDrizzleSchema, prepareFromSchemaFiles } from './drizzle';
import type { ClickhouseSnapshot } from './snapshot';
import { drySnapshot, snapshotValidator } from './snapshot';
import type { JsonStatement } from './statements';

export const prepareSnapshot = async (
	snapshots: string[],
	filenames: string[],
	checkResult?: CheckHandlerResult,
): Promise<{
	ddlPrev: ClickhouseDDL;
	ddlCur: ClickhouseDDL;
	metadata: SchemaMetadata;
	snapshot: ClickhouseSnapshot;
	snapshotPrev: ClickhouseSnapshot;
	custom: ClickhouseSnapshot;
	errors2: SchemaError[];
}> => {
	const { readFileSync } = await import('fs');
	const { randomUUID } = await import('crypto');
	const latestSnapshot = snapshots.length === 0
		? drySnapshot
		: snapshotValidator.strict(
			JSON.parse(readFileSync(snapshots[snapshots.length - 1]).toString()),
		);

	const branchParentSnapshot = checkResult?.parentSnapshot
		? snapshotValidator.strict(
			checkResult.parentSnapshot as Record<string, unknown>,
		)
		: null;
	const branchStatements = (checkResult?.statements ?? []) as JsonStatement[];
	const useBranchParent = branchParentSnapshot !== null && branchStatements.length > 0;
	const mergeLeafIds = (checkResult?.leafIds?.length ?? 0) > 1 ? checkResult?.leafIds : undefined;

	const prevSnapshot = useBranchParent
		? generateLatestSnapshot(branchParentSnapshot, branchStatements)
		: latestSnapshot;

	const ddlPrev = createDDL();
	for (const entry of prevSnapshot.ddl) {
		ddlPrev.entities.push(entry);
	}
	const res = await prepareFromSchemaFiles(filenames);

	const { schema: interim, metadata } = fromDrizzleSchema(res.tables, res.views);

	const { ddl: ddlCur, errors: errors2 } = interimToDDL(interim);

	if (errors2.length > 0) {
		humanLog(errors2.map((it) => clickhouseSchemaError(it)).join('\n'));
		process.exit(1);
	}

	const id = randomUUID();
	const prevIds = mergeLeafIds
		? mergeLeafIds
		: snapshots.length === 0
		? [prevSnapshot.id]
		: findLeafSnapshotIds(snapshots);

	const snapshot = {
		version: '2',
		dialect: 'clickhouse',
		id,
		prevIds,
		ddl: ddlCur.entities.list(),
		renames: [],
	} satisfies ClickhouseSnapshot;

	const {
		id: _ignoredId,
		prevIds: _ignoredPrevIds,
		...prevRest
	} = prevSnapshot;

	const custom: ClickhouseSnapshot = {
		id,
		prevIds,
		...prevRest,
	};

	return {
		ddlPrev,
		ddlCur,
		metadata,
		snapshot,
		snapshotPrev: prevSnapshot,
		custom,
		errors2,
	};
};

export function generateLatestSnapshot(
	snapshot: ClickhouseSnapshot,
	statements: JsonStatement[],
): ClickhouseSnapshot {
	const ddl = createDDL();
	for (const entry of snapshot.ddl) {
		ddl.entities.push(entry);
	}

	const clearMetaFields = <T>(value: T): T => {
		if (!value || typeof value !== 'object') {
			return value;
		}

		return Object.fromEntries(
			Object.entries(value as Record<string, unknown>).filter(
				([key]) => !key.startsWith('$'),
			),
		) as T;
	};

	const push = (entity: { push: (row: unknown) => unknown }, row: unknown) => {
		entity.push(clearMetaFields(row));
	};
	const del = (
		entity: { delete: (where?: unknown) => unknown },
		where: unknown,
	) => {
		entity.delete(clearMetaFields(where));
	};
	const replace = (
		entity: {
			delete: (where?: unknown) => unknown;
			push: (row: unknown) => unknown;
		},
		left: unknown,
		right: unknown,
	) => {
		del(entity, left);
		push(entity, right);
	};

	for (const statement of statements) {
		switch (statement.type) {
			case 'create_table': {
				const table = statement.table;
				push(ddl.tables, table);
				for (const column of table.columns) {
					push(ddl.columns, column);
				}
				for (const index of table.indexes ?? []) {
					push(ddl.indexes, index);
				}
				for (const projection of table.projections ?? []) {
					push(ddl.projections, projection);
				}
				break;
			}
			case 'drop_table':
				ddl.tables.delete({ name: statement.table });
				ddl.columns.delete({ table: statement.table });
				ddl.indexes.delete({ table: statement.table });
				ddl.projections.delete({ table: statement.table });
				break;
			case 'rename_table':
				ddl.tables.update({
					where: { name: statement.from },
					set: { name: statement.to },
				});
				ddl.columns.update({
					where: { table: statement.from },
					set: { table: statement.to },
				});
				ddl.indexes.update({
					where: { table: statement.from },
					set: { table: statement.to },
				});
				ddl.projections.update({
					where: { table: statement.from },
					set: { table: statement.to },
				});
				break;
			case 'add_column':
				push(ddl.columns, statement.column);
				break;
			case 'drop_column':
				del(ddl.columns, statement.column);
				break;
			case 'rename_column':
				ddl.columns.update({
					where: { table: statement.table, name: statement.from },
					set: { name: statement.to },
				});
				break;
			case 'alter_column':
				replace(ddl.columns, statement.diff.$left, statement.column);
				break;
			case 'alter_table':
				replace(ddl.tables, statement.diff.$left, statement.table);
				break;
			case 'add_index':
				push(ddl.indexes, statement.index);
				break;
			case 'drop_index':
				del(ddl.indexes, statement.index);
				break;
			case 'add_projection':
				push(ddl.projections, statement.projection);
				break;
			case 'drop_projection':
				del(ddl.projections, statement.projection);
				break;
			case 'create_view':
				push(ddl.views, statement.view);
				break;
			case 'drop_view':
				del(ddl.views, { name: statement.view.name });
				break;
			case 'rename_view':
				ddl.views.update({
					where: { name: statement.from },
					set: { name: statement.to },
				});
				break;
			case 'alter_view':
				replace(ddl.views, statement.diff.$left, statement.view);
				break;
			default:
				assertUnreachable(statement);
		}
	}

	return {
		...snapshot,
		ddl: ddl.entities.list(),
	};
}
