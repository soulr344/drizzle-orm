import type { Alter } from '../dialect';
import { create } from '../dialect';

export const createDDL = () =>
	create({
		tables: {
			name: 'string',
			engine: 'string?',
			engineArgs: 'string[]',
			orderBy: 'string[]',
			partitionBy: 'string[]',
			primaryKey: 'string[]',
			sampleBy: 'string[]',
			ttl: 'string?',
			settings: 'string[]',
			comment: 'string?',
		},
		columns: {
			table: 'string',
			name: 'string',
			type: 'string',
			default: 'string?',
			defaultKind: ['materialized', 'alias', 'ephemeral', null],
			codec: 'string[]',
			ttl: 'string?',
			comment: 'string?',
		},
		indexes: {
			table: 'string',
			name: 'string',
			expression: 'string',
			type: 'string',
			granularity: 'number',
		},
		projections: {
			table: 'string',
			name: 'string',
			definition: 'string',
		},
		views: {
			name: 'string',
			materialized: 'boolean',
			definition: 'string',
			engine: 'string?',
			engineArgs: 'string[]',
			to: 'string?',
			orderBy: 'string[]',
			partitionBy: 'string[]',
			primaryKey: 'string[]',
			sampleBy: 'string[]',
			ttl: 'string?',
			settings: 'string[]',
		},
	}, {
		identity: {
			tables: (r) => JSON.stringify([r.name]),
			columns: (r) => JSON.stringify([r.table, r.name]),
			indexes: (r) => JSON.stringify([r.table, r.name]),
			projections: (r) => JSON.stringify([r.table, r.name]),
			views: (r) => JSON.stringify([r.name]),
		},
		edges: {
			columns: [{ to: 'tables', map: { name: 'table' } }],
			indexes: [{ to: 'tables', map: { name: 'table' } }],
			projections: [{ to: 'tables', map: { name: 'table' } }],
		},
	});

export type ClickhouseDDL = ReturnType<typeof createDDL>;

export type ClickhouseEntities = NonNullable<ClickhouseDDL['$entities']>;
export type ClickhouseEntity = ClickhouseEntities[keyof ClickhouseEntities];
export type DiffEntities = { [K in keyof ClickhouseEntities]: Alter<ClickhouseEntities[K]> };

export type Table = ClickhouseEntities['tables'];
export type Column = ClickhouseEntities['columns'];
export type Index = ClickhouseEntities['indexes'];
export type Projection = ClickhouseEntities['projections'];
export type View = ClickhouseEntities['views'];

export type InterimColumn = Column;

export type ViewColumn = {
	view: string;
	name: string;
	type: string;
};

export type InterimSchema = {
	tables: Table[];
	columns: InterimColumn[];
	indexes: Index[];
	projections: Projection[];
	views: View[];
	viewColumns: ViewColumn[];
};

export type TableFull = Table & {
	columns: Column[];
	indexes: Index[];
	projections: Projection[];
};

export type SchemaError =
	| { type: 'table_name_conflict'; name: string }
	| { type: 'column_name_conflict'; table: string; name: string }
	| { type: 'index_name_conflict'; table: string; name: string }
	| { type: 'projection_name_conflict'; table: string; name: string }
	| { type: 'view_name_conflict'; name: string };

export const makeTable = (
	input: Pick<Table, 'name'> & Partial<Omit<Table, 'entityType' | 'name'>>,
): Table => ({
	entityType: 'tables',
	name: input.name,
	engine: input.engine ?? null,
	engineArgs: input.engineArgs ?? [],
	orderBy: input.orderBy ?? [],
	partitionBy: input.partitionBy ?? [],
	primaryKey: input.primaryKey ?? [],
	sampleBy: input.sampleBy ?? [],
	ttl: input.ttl ?? null,
	settings: input.settings ?? [],
	comment: input.comment ?? null,
});

export const makeColumn = (
	input: Pick<Column, 'table' | 'name' | 'type'> & Partial<Omit<Column, 'entityType' | 'table' | 'name' | 'type'>>,
): Column => ({
	entityType: 'columns',
	table: input.table,
	name: input.name,
	type: input.type,
	default: input.default ?? null,
	defaultKind: input.defaultKind ?? null,
	codec: input.codec ?? [],
	ttl: input.ttl ?? null,
	comment: input.comment ?? null,
});

export const makeIndex = (
	input: Pick<Index, 'table' | 'name' | 'expression' | 'type' | 'granularity'>,
): Index => ({
	entityType: 'indexes',
	table: input.table,
	name: input.name,
	expression: input.expression,
	type: input.type,
	granularity: input.granularity,
});

export const makeProjection = (
	input: Pick<Projection, 'table' | 'name' | 'definition'>,
): Projection => ({
	entityType: 'projections',
	table: input.table,
	name: input.name,
	definition: input.definition,
});

export const makeView = (
	input: Pick<View, 'name' | 'definition'> & Partial<Omit<View, 'entityType' | 'name' | 'definition'>>,
): View => ({
	entityType: 'views',
	name: input.name,
	materialized: input.materialized ?? false,
	definition: input.definition,
	engine: input.engine ?? null,
	engineArgs: input.engineArgs ?? [],
	to: input.to ?? null,
	orderBy: input.orderBy ?? [],
	partitionBy: input.partitionBy ?? [],
	primaryKey: input.primaryKey ?? [],
	sampleBy: input.sampleBy ?? [],
	ttl: input.ttl ?? null,
	settings: input.settings ?? [],
});

export const fullTableFromDDL = (table: Table, ddl: ClickhouseDDL): TableFull => {
	return {
		...table,
		columns: ddl.columns.list({ table: table.name }),
		indexes: ddl.indexes.list({ table: table.name }),
		projections: ddl.projections.list({ table: table.name }),
	};
};

export const tableFromDDL = (table: Table, ddl: ClickhouseDDL) => fullTableFromDDL(table, ddl);

export const interimToDDL = (
	interim: InterimSchema,
	_mode?: 'pull',
): { ddl: ClickhouseDDL; errors: SchemaError[] } => {
	const errors: SchemaError[] = [];
	const ddl = createDDL();

	for (const table of interim.tables) {
		const res = ddl.tables.push(table);
		if (res.status === 'CONFLICT') {
			errors.push({ type: 'table_name_conflict', name: table.name });
		}
	}

	for (const column of interim.columns) {
		const res = ddl.columns.push(column);
		if (res.status === 'CONFLICT') {
			errors.push({ type: 'column_name_conflict', table: column.table, name: column.name });
		}
	}

	for (const index of interim.indexes) {
		const res = ddl.indexes.push(index);
		if (res.status === 'CONFLICT') {
			errors.push({ type: 'index_name_conflict', table: index.table, name: index.name });
		}
	}

	for (const projection of interim.projections) {
		const res = ddl.projections.push(projection);
		if (res.status === 'CONFLICT') {
			errors.push({ type: 'projection_name_conflict', table: projection.table, name: projection.name });
		}
	}

	for (const view of interim.views) {
		const res = ddl.views.push(view);
		if (res.status === 'CONFLICT') {
			errors.push({ type: 'view_name_conflict', name: view.name });
		}
	}

	return { ddl, errors };
};
