import {
	fromDatabase as fd,
	type IntrospectCatalog,
	introspectCatalog as ic,
	introspectDetails as id,
	type TableListItem,
} from '../dialects/clickhouse/introspect';

export const fromDatabase = fd;

// On-demand introspection. `fromDatabase` reads the whole database at once. Instead, studio can:
// 1. call `introspectCatalog` for the list of tables and views, without their columns;
// 2. call `introspectDetails` with the tables and views it opens, for their columns and view definitions.
// After a change of the schema, call `introspectCatalog` again.

export type StudioCatalog = IntrospectCatalog;
export type RelationRef = { name: string };

export const introspectCatalog = (
	db: Parameters<typeof ic>[0],
	database?: Parameters<typeof ic>[1],
	filter?: Parameters<typeof ic>[2],
	progressCallback?: Parameters<typeof ic>[3],
	queryCallback?: Parameters<typeof ic>[4],
) => ic(db, database, filter, progressCallback, queryCallback);

/**
 * Details of the given tables and views. `notFound` lists the refs that are not in the catalog: created after it
 * was fetched, or dropped by its filter; and the refs the catalog lists but the database no longer has, dropped
 * since.
 */
export const introspectDetails = async (
	db: Parameters<typeof id>[0],
	catalog: StudioCatalog,
	refs: RelationRef[],
	queryCallback?: Parameters<typeof id>[4],
) => {
	const byName = new Map(catalog.relations.map((it) => [it.name, it]));
	const found: TableListItem[] = [];
	const notFound: RelationRef[] = [];
	for (const ref of refs) {
		const relation = byName.get(ref.name);
		if (relation) found.push(relation);
		else notFound.push({ name: ref.name });
	}

	const { columns, views, viewColumns } = await id(db, catalog, found, undefined, queryCallback, {
		includeIndexes: false,
		includeProjections: false,
	});
	const tableNames = new Set(
		found.filter((it) => (it.kind ?? 'table') === 'table').map((it) => it.name),
	);
	const viewNames = new Set(found.filter((it) => it.kind === 'view').map((it) => it.name));
	const existingTables = new Set(columns.map((it) => it.table));
	const existingViews = new Set(views.map((it) => it.name));
	const gone = found.filter((it) =>
		it.kind === 'view' ? !existingViews.has(it.name) : !existingTables.has(it.name)
	);
	void tableNames;
	void viewNames;

	return {
		tables: catalog.tables.filter((it) => existingTables.has(it.name)),
		columns,
		views,
		viewColumns,
		notFound: [...notFound, ...gone.map(({ name }) => ({ name }))],
	};
};
