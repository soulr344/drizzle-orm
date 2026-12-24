import { mockResolver } from '../../utils/mocks';
import type { Resolver } from '../common';
import { diff } from '../dialect';
import { groupDiffs, sortCreateViews } from '../utils';
import type { SchemaMetadata } from '../utils';
import { fromJson } from './convertor';
import type { ClickhouseDDL, Column, Table, View } from './ddl';
import { fullTableFromDDL } from './ddl';
import { prepareStatement } from './statements';
import type { JsonStatement } from './statements';

export const ddlDiffDry = async (
	from: ClickhouseDDL,
	to: ClickhouseDDL,
	mode: 'default' | 'push' = 'default',
	$metadata?: SchemaMetadata,
) => {
	const s = new Set<string>();
	return ddlDiff(from, to, mockResolver(s), mockResolver(s), mockResolver(s), mode, $metadata);
};

export const ddlDiff = async (
	ddl1: ClickhouseDDL,
	ddl2: ClickhouseDDL,
	tablesResolver: Resolver<Table>,
	columnsResolver: Resolver<Column>,
	viewsResolver: Resolver<View>,
	mode: 'default' | 'push',
	$metadata?: SchemaMetadata,
): Promise<{
	statements: JsonStatement[];
	sqlStatements: string[];
	groupedStatements: { jsonStatement: JsonStatement; sqlStatements: string[] }[];
	renames: string[];
}> => {
	const tablesDiff = diff(ddl1, ddl2, 'tables');

	const { created: createdTables, deleted: deletedTables, renamedOrMoved: renamedTables } = await tablesResolver({
		created: tablesDiff.filter((it) => it.$diffType === 'create'),
		deleted: tablesDiff.filter((it) => it.$diffType === 'drop'),
	});

	for (const renamed of renamedTables) {
		ddl1.tables.update({
			set: { name: renamed.to.name },
			where: { name: renamed.from.name },
		});
		ddl1.columns.update({
			where: { table: renamed.from.name },
			set: { table: renamed.to.name },
		});
	}

	const columnsDiff = diff(ddl1, ddl2, 'columns').filter((it) =>
		!createdTables.some((table) => table.name === it.table)
	);
	const groupedByTable = groupDiffs(columnsDiff);

	const columnRenames: { from: Column; to: Column }[] = [];
	const columnCreates: Column[] = [];
	const columnDeletes: Column[] = [];

	for (const it of groupedByTable) {
		const { renamedOrMoved: renamed, created, deleted } = await columnsResolver({
			deleted: it.deleted,
			created: it.inserted,
		});

		columnCreates.push(...created);
		columnDeletes.push(...deleted);
		columnRenames.push(...renamed);
	}

	for (const rename of columnRenames) {
		ddl1.columns.update({
			set: { name: rename.to.name },
			where: { table: rename.from.table, name: rename.from.name },
		});
	}

	const viewsDiff = diff(ddl1, ddl2, 'views');
	const { created: createdViews, deleted: deletedViews, renamedOrMoved: renamedViews } = await viewsResolver({
		created: viewsDiff.filter((it) => it.$diffType === 'create'),
		deleted: viewsDiff.filter((it) => it.$diffType === 'drop'),
	});

	for (const rename of renamedViews) {
		ddl1.views.update({
			set: { name: rename.to.name },
			where: { name: rename.from.name },
		});
	}

	const alters = diff.alters(ddl1, ddl2);

	const createTableStatements = createdTables.map((it) => {
		const full = fullTableFromDDL(it, ddl2);
		return prepareStatement('create_table', { table: full });
	});

	const dropTableStatements = deletedTables.map((it) => {
		return prepareStatement('drop_table', { table: it.name });
	});

	const renameTableStatements = renamedTables.map((it) => {
		return prepareStatement('rename_table', { from: it.from.name, to: it.to.name });
	});

	const renameColumnStatements = columnRenames.map((it) => {
		return prepareStatement('rename_column', {
			table: it.to.table,
			from: it.from.name,
			to: it.to.name,
		});
	});

	const createViewStatements = createdViews.map((it) => {
		return prepareStatement('create_view', { view: it });
	});

	const dropViewStatements = deletedViews.map((it) => {
		return prepareStatement('drop_view', { view: it });
	});

	const renameViewStatements = renamedViews.map((it) => {
		return prepareStatement('rename_view', {
			from: it.from.name,
			to: it.to.name,
		});
	});

	const alterViewStatements = alters.filter((it) => it.entityType === 'views')
		.map((it) => {
			// ClickHouse rewrites view definitions on storage (qualified table names, upper-cased keywords),
			// so push cannot compare them reliably. Definition changes are still detected by `generate`.
			if (mode === 'push' && it.definition) delete it.definition;
			return it;
		})
		.filter((it) => ddl2.views.hasDiff(it))
		.map((it) => {
			return prepareStatement('alter_view', { diff: it, view: it.$right as View });
		});

	const alterColumnStatements = alters.filter((it) => it.entityType === 'columns').map((it) => {
		const right = it.$right as Column;
		const potentialTableRename = renamedTables.find((x) => x.to.name === right.table);
		const originTableName = potentialTableRename?.from.name ?? right.table;
		const potentialRename = columnRenames.find((x) => x.to.table === right.table && x.to.name === right.name);
		const originColumnName = potentialRename?.from.name ?? right.name;

		return prepareStatement('alter_column', {
			diff: it,
			column: right,
			origin: {
				table: originTableName,
				column: originColumnName,
			},
		});
	});

	const addColumnStatements = columnCreates.map((it) => {
		return prepareStatement('add_column', { column: it });
	});

	const dropColumnStatements = columnDeletes
		.filter((it) => !deletedTables.some((x) => x.name === it.table))
		.map((it) => {
			return prepareStatement('drop_column', { column: it });
		});

	const alterTableStatements = alters.filter((it) => it.entityType === 'tables').map((it) => {
		return prepareStatement('alter_table', { diff: it, table: it.$right as Table });
	});

	const statements = [
		...new Set([
			...createTableStatements,
			...dropViewStatements,
			...dropTableStatements,
			...renameTableStatements,
			...renameColumnStatements,
			...alterColumnStatements,
			...addColumnStatements,
			...dropColumnStatements,
			...alterTableStatements,
			...renameViewStatements,
			...alterViewStatements,
			...sortCreateViews(createViewStatements, $metadata?.viewDependencies),
		]),
	];

	const res = fromJson(statements);

	return {
		statements,
		sqlStatements: res.sqlStatements,
		groupedStatements: res.groupedStatements,
		renames: [],
	};
};
