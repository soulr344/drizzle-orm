import { toCamelCase } from 'drizzle-orm/casing';
import type { Casing } from '../../cli/validations/common';
import type { ClickhouseDDL, Column, Index, Projection, Table, View, ViewColumn } from './ddl';
import {
	escapeForSqlTemplate,
	escapeForTsString,
	parseClickHouseType,
} from './grammar';
import type { ClickHouseTypeNode } from './grammar';

const tsIdentifier = (name: string, casing: Casing): string => {
	const cased = casing === 'camel' ? toCamelCase(name) : name;
	if (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(cased)) return cased;
	const sanitized = cased.replace(/[^A-Za-z0-9_$]/g, '_');
	return /^[0-9]/.test(sanitized) ? `_${sanitized}` : sanitized;
};

const propertyKey = (name: string, casing: Casing): string => {
	return casing === 'camel' ? toCamelCase(name) : name;
};

const renderPropertyKey = (key: string): string => {
	return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key) ? key : JSON.stringify(key);
};

const accessor = (key: string): string => {
	return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key) ? `.${key}` : `[${JSON.stringify(key)}]`;
};

const simpleBuilders: Record<string, string> = {
	UInt8: 'uint8',
	UInt16: 'uint16',
	UInt32: 'uint32',
	UInt64: 'uint64',
	Int8: 'int8',
	Int16: 'int16',
	Int32: 'int32',
	Int64: 'int64',
	UInt128: 'uint128',
	UInt256: 'uint256',
	Int128: 'int128',
	Int256: 'int256',
	Float32: 'float32',
	Float64: 'float64',
	BFloat16: 'bFloat16',
	String: 'string',
	Bool: 'bool',
	UUID: 'uuid',
	IPv4: 'ipv4',
	IPv6: 'ipv6',
	JSON: 'json',
	Date: 'date',
	Date32: 'date32',
	Time: 'time',
	DateTime: 'dateTime',
	Dynamic: 'dynamic',
	Nothing: 'nothing',
	Point: 'point',
	Ring: 'ring',
	Polygon: 'polygon',
	MultiPolygon: 'multiPolygon',
};

const noNameArgBuilders = new Set(['Point', 'Ring', 'Polygon', 'MultiPolygon']);

const engineHelpers: Record<string, string> = {
	MergeTree: 'mergeTree',
	ReplacingMergeTree: 'replacingMergeTree',
	SummingMergeTree: 'summingMergeTree',
	AggregatingMergeTree: 'aggregatingMergeTree',
	CollapsingMergeTree: 'collapsingMergeTree',
	Memory: 'memory',
	Log: 'log',
};

interface TypeContext {
	imports: Set<string>;
	columnName?: string;
}

const builderCall = (fn: string, args: string[], nameArg?: string | null): string => {
	const all = nameArg ? [escapeForTsString(nameArg), ...args] : args;
	return `${fn}(${all.join(', ')})`;
};

const buildTypeExpr = (node: ClickHouseTypeNode, ctx: TypeContext, nameArg?: string | null): string => {
	if (node.kind === 'nullable') {
		return buildTypeBase(node.inner, ctx, nameArg);
	}
	return `${buildTypeBase(node, ctx, nameArg)}.notNull()`;
};

const buildTypeBase = (node: ClickHouseTypeNode, ctx: TypeContext, nameArg?: string | null): string => {
	const named = nameArg ?? undefined;
	const sub = (child: ClickHouseTypeNode): string => buildTypeExpr(child, { imports: ctx.imports });
	switch (node.kind) {
		case 'simple': {
			const fn = simpleBuilders[node.name];
			if (fn) {
				ctx.imports.add(fn);
				if (noNameArgBuilders.has(node.name) && named) {
					ctx.imports.add('customType');
					return `customType({ dataType: () => ${JSON.stringify(node.name)} })(${escapeForTsString(named)})`;
				}
				return builderCall(fn, [], named);
			}
			ctx.imports.add('customType');
			const raw = renderSimple(node.name);
			return `customType({ dataType: () => ${JSON.stringify(raw)} })(${
				named ? escapeForTsString(named) : ''
			})`;
		}
		case 'array': {
			ctx.imports.add('array');
			const inner = buildTypeExpr(node.inner, ctx);
			return named ? `array(${escapeForTsString(named)}, ${inner})` : `array(${inner})`;
		}
		case 'lowCardinality': {
			ctx.imports.add('lowCardinality');
			const inner = buildTypeExpr(node.inner, ctx);
			return named ? `lowCardinality(${escapeForTsString(named)}, ${inner})` : `lowCardinality(${inner})`;
		}
		case 'map': {
			ctx.imports.add('map');
			const key = buildTypeExpr(node.key, ctx);
			const value = buildTypeExpr(node.value, ctx);
			return named ? `map(${escapeForTsString(named)}, ${key}, ${value})` : `map(${key}, ${value})`;
		}
		case 'tuple': {
			ctx.imports.add('tuple');
			const items = node.items.map((it) => buildTypeExpr(it, ctx));
			return named ? `tuple(${escapeForTsString(named)}, ${items.join(', ')})` : `tuple(${items.join(', ')})`;
		}
		case 'variant': {
			ctx.imports.add('variant');
			const items = node.items.map((it) => buildTypeExpr(it, ctx));
			return named
				? `variant(${escapeForTsString(named)}, ${items.join(', ')})`
				: `variant(${items.join(', ')})`;
		}
		case 'nested': {
			ctx.imports.add('nested');
			const fields = node.fields.map((it) =>
				`${renderPropertyKey(it.name)}: ${buildTypeExpr(it.type, ctx)}`
			).join(', ');
			return named ? `nested(${escapeForTsString(named)}, { ${fields} })` : `nested({ ${fields} })`;
		}
		case 'enum': {
			const fn = node.size === 8 ? 'enum8' : 'enum16';
			ctx.imports.add(fn);
			const values = node.values
				.map((it) => `${JSON.stringify(it.name)}: ${it.value}`)
				.join(', ');
			return named
				? `${fn}(${escapeForTsString(named)}, { ${values} })`
				: `${fn}({ ${values} })`;
		}
		case 'decimal': {
			ctx.imports.add('decimal');
			const config = `{ precision: ${node.precision}, scale: ${node.scale} }`;
			return named ? `decimal(${escapeForTsString(named)}, ${config})` : `decimal(${config})`;
		}
		case 'fixedString': {
			ctx.imports.add('fixedString');
			const config = `{ length: ${node.length} }`;
			return named ? `fixedString(${escapeForTsString(named)}, ${config})` : `fixedString(${config})`;
		}
		case 'dateTime': {
			ctx.imports.add('dateTime');
			if (node.timezone) {
				const config = `{ timezone: ${JSON.stringify(node.timezone)} }`;
				return named ? `dateTime(${escapeForTsString(named)}, ${config})` : `dateTime(${config})`;
			}
			return named ? `dateTime(${escapeForTsString(named)})` : 'dateTime()';
		}
		case 'dateTime64': {
			ctx.imports.add('dateTime64');
			const fields = [`precision: ${node.precision}`];
			if (node.timezone) fields.push(`timezone: ${JSON.stringify(node.timezone)}`);
			const config = `{ ${fields.join(', ')} }`;
			return named ? `dateTime64(${escapeForTsString(named)}, ${config})` : `dateTime64(${config})`;
		}
		case 'time64': {
			ctx.imports.add('time64');
			const config = `{ precision: ${node.precision} }`;
			return named ? `time64(${escapeForTsString(named)}, ${config})` : `time64(${config})`;
		}
		case 'aggregateFunction': {
			if (node.simple) {
				ctx.imports.add('simpleAggregateFunction');
				const inner = node.inner.map((it) => buildTypeExpr(it, ctx)).join(', ');
				return named
					? `simpleAggregateFunction(${escapeForTsString(named)}, ${JSON.stringify(node.functionName)}, ${inner})`
					: `simpleAggregateFunction(${JSON.stringify(node.functionName)}, ${inner})`;
			}
			ctx.imports.add('aggregateFunction');
			const inner = node.inner.map((it) => buildTypeExpr(it, ctx)).join(', ');
			return named
				? `aggregateFunction(${escapeForTsString(named)}, ${JSON.stringify(node.functionName)}${
					inner ? `, ${inner}` : ''
				})`
				: `aggregateFunction(${JSON.stringify(node.functionName)}${inner ? `, ${inner}` : ''})`;
		}
		case 'raw': {
			ctx.imports.add('customType');
			return `customType({ dataType: () => ${JSON.stringify(node.text)} })(${
				named ? escapeForTsString(named) : ''
			})`;
		}
		case 'nullable':
			return buildTypeBase(node.inner, ctx, nameArg);
	}
};

const renderSimple = (name: string): string => name;

const exprToTsReference = (
	expr: string,
	tableColumns: Map<string, string>,
): string => {
	const key = tableColumns.get(expr);
	if (key) return `t${accessor(key)}`;
	return `sql\`${escapeForSqlTemplate(expr)}\``;
};

const typeColumns = (columns: Column[], casing: Casing) => {
	const map = new Map<string, string>();
	for (const column of columns) {
		map.set(column.name, propertyKey(column.name, casing));
	}
	return map;
};

const tableColumnExpression = (column: Column, casing: Casing, imports: Set<string>): string => {
	const prop = propertyKey(column.name, casing);
	const nameArg = prop !== column.name ? column.name : null;

	let parsed: ClickHouseTypeNode;
	try {
		parsed = parseClickHouseType(column.type);
	} catch {
		parsed = { kind: 'raw', text: column.type };
	}
	let expr = buildTypeExpr(parsed, { imports, columnName: column.name }, nameArg);

	if (column.defaultKind === 'materialized' && column.default !== null) {
		expr += `.materialized(sql\`${escapeForSqlTemplate(column.default)}\`)`;
	} else if (column.defaultKind === 'alias' && column.default !== null) {
		expr += `.alias(sql\`${escapeForSqlTemplate(column.default)}\`)`;
	} else if (column.defaultKind === 'ephemeral') {
		expr += '.ephemeral()';
	} else if (column.default !== null) {
		expr += `.default(sql\`${escapeForSqlTemplate(column.default)}\`)`;
	}
	if (column.codec.length > 0) {
		expr += `.codec(${column.codec.map((it) => JSON.stringify(it)).join(', ')})`;
	}
	if (column.ttl !== null && column.ttl !== '') {
		expr += `.ttl(sql\`${escapeForSqlTemplate(column.ttl)}\`)`;
	}
	if (column.comment !== null && column.comment !== undefined && column.comment !== '') {
		expr += `.comment(${JSON.stringify(column.comment)})`;
	}
	return expr;
};

const renderSettingsObject = (entries: string[]): string => {
	const fields = entries.map((entry) => {
		const idx = entry.indexOf('=');
		const key = entry.slice(0, idx);
		const raw = entry.slice(idx + 1);
		let value: string;
		if (/^[+-]?\d+(?:\.\d+)?$/.test(raw)) {
			value = raw;
		} else if (raw.startsWith('\'') && raw.endsWith('\'')) {
			const inner = raw.slice(1, -1).replaceAll('\\\'', '\'').replaceAll('\\\\', '\\');
			value = JSON.stringify(inner);
		} else {
			value = JSON.stringify(raw);
		}
		return `${renderPropertyKey(key)}: ${value}`;
	});
	return `{ ${fields.join(', ')} }`;
};

const engineCall = (engine: string | null, args: string[], imports: Set<string>, tableColumns: Map<string, string>): string => {
	const name = engine ?? 'MergeTree';
	const helper = engineHelpers[name];
	const argsTs = args.map((arg) => {
		if (/^[+-]?\d+(?:\.\d+)?$/.test(arg)) return arg;
		const col = tableColumns.get(arg);
		if (col) return `t${accessor(col)}`;
		return `sql\`${escapeForSqlTemplate(arg)}\``;
	});
	if (helper) {
		imports.add(helper);
		return `${helper}(${argsTs.join(', ')})`;
	}
	if (!engineHelpers[name] && name !== 'MergeTree') {
		imports.add('engine');
		return `engine(${[JSON.stringify(name), ...argsTs].join(', ')})`;
	}
	imports.add(helper!);
	return `${helper!}(${argsTs.join(', ')})`;
};

const sameArray = (a: string[], b: string[]) => a.length === b.length && a.every((it, i) => it === b[i]);

export const ddlToTypeScript = (
	ddl: ClickhouseDDL,
	viewColumns: ViewColumn[],
	casing: Casing,
	_vendor: 'clickhouse' = 'clickhouse',
) => {
	const imports = new Set<string>();
	const sqlUsed = { value: false };
	const tableVars = new Map<string, string>();
	for (const table of ddl.tables.list()) {
		tableVars.set(table.name, tsIdentifier(table.name, casing));
	}

	const tableStatements: string[] = [];
	for (const table of ddl.tables.list() as Table[]) {
		const columns = ddl.columns.list({ table: table.name }) as Column[];
		const colPropMap = typeColumns(columns, casing);
		const builderImports = new Set<string>();
		imports.add('clickhouseTable');

		const columnsTs = columns.map((column) => {
			const expr = tableColumnExpression(column, casing, builderImports);
			return `\t${renderPropertyKey(propertyKey(column.name, casing))}: ${expr},`;
		}).join('\n');

		const extras: string[] = [];
		extras.push(`engine: ${engineCall(table.engine, table.engineArgs, builderImports, colPropMap)}`);
		const keyList = (name: string, entries: string[]) => {
			if (entries.length === 0) return;
			sqlUsed.value = true;
			extras.push(`${name}: [${entries.map((it) => exprToTsReference(it, colPropMap)).join(', ')}]`);
		};
		keyList('orderBy', table.orderBy);
		if (table.partitionBy.length > 0) {
			sqlUsed.value = true;
			extras.push(`partitionBy: [${table.partitionBy.map((it) => exprToTsReference(it, colPropMap)).join(', ')}]`);
		}
		if (table.primaryKey.length > 0 && !sameArray(table.primaryKey, table.orderBy)) {
			sqlUsed.value = true;
			extras.push(`primaryKey: [${table.primaryKey.map((it) => exprToTsReference(it, colPropMap)).join(', ')}]`);
		}
		if (table.sampleBy.length > 0) {
			sqlUsed.value = true;
			extras.push(`sampleBy: [${table.sampleBy.map((it) => exprToTsReference(it, colPropMap)).join(', ')}]`);
		}
		if (table.ttl) {
			sqlUsed.value = true;
			extras.push(`ttl: sql\`${escapeForSqlTemplate(table.ttl)}\``);
		}
		if (table.settings.length > 0) {
			extras.push(`settings: ${renderSettingsObject(table.settings)}`);
		}
		if (table.comment !== null) {
			extras.push(`comment: ${escapeForTsString(table.comment)}`);
		}
		const indexes = ddl.indexes.list({ table: table.name }) as Index[];
		if (indexes.length > 0) {
			builderImports.add('clickhouseIndex');
			const entries = indexes.map((index) => {
				const expression = exprToTsReference(index.expression, colPropMap);
				if (!colPropMap.has(index.expression)) sqlUsed.value = true;
				return `clickhouseIndex(${JSON.stringify(index.name)}, ${expression}, ${JSON.stringify(index.type)}, ${index.granularity})`;
			});
			extras.push(`indexes: [\n${entries.map((it) => `\t\t${it}`).join(',\n')}\n\t]`);
		}
		const projections = ddl.projections.list({ table: table.name }) as Projection[];
		if (projections.length > 0) {
			builderImports.add('clickhouseProjection');
			sqlUsed.value = true;
			const entries = projections.map((projection) =>
				`clickhouseProjection(${JSON.stringify(projection.name)}, sql\`${
					escapeForSqlTemplate(projection.definition)
				}\`)`
			);
			extras.push(`projections: [\n${entries.map((it) => `\t\t${it}`).join(',\n')}\n\t]`);
		}

		for (const it of builderImports) imports.add(it);

		const columnsBlock = columnsTs ? `{\n${columnsTs}\n}` : '{}';
		const statement = `export const ${tableVars.get(table.name)} = clickhouseTable(${JSON.stringify(table.name)}, ${columnsBlock}, (t) => ({\n${
			extras.map((line) => `\t${line},`).join('\n')
		}\n}));`;
		tableStatements.push(statement);
	}

	const viewStatements: string[] = [];
	for (const view of ddl.views.list() as View[]) {
		imports.add('clickhouseView');
		const columns = (viewColumns as ViewColumn[]).filter((it) => it.view === view.name);
		const builderImports = new Set<string>();
		const columnsTs = columns.map((column) => {
			const expr = tableColumnExpression({
				entityType: 'columns',
				table: view.name,
				name: column.name,
				type: column.type,
				default: null,
				defaultKind: null,
				codec: [],
				ttl: null,
				comment: null,
			}, casing, builderImports);
			return `\t${renderPropertyKey(propertyKey(column.name, casing))}: ${expr},`;
		}).join('\n');
		for (const it of builderImports) imports.add(it);

		const viewColumnsBlock = columnsTs ? `{\n${columnsTs}\n}` : '{}';
		const parts: string[] = [`export const ${tsIdentifier(view.name, casing)} = clickhouseView(${JSON.stringify(view.name)}, ${viewColumnsBlock})`];
		if (view.materialized) parts.push('.materialized()');
		if (view.engine) {
			const importsForEngine = new Set<string>();
			parts.push(`.engine(${engineCall(view.engine, view.engineArgs, importsForEngine, new Map())})`);
			for (const it of importsForEngine) imports.add(it);
		}
		if (view.to) {
			const target = tableVars.get(view.to);
			if (target) parts.push(`.to(${target})`);
		}
		const viewKeyList = (method: string, entries: string[]) => {
			if (entries.length === 0) return;
			sqlUsed.value = true;
			parts.push(`.${method}(${entries.map((it) => `sql\`${escapeForSqlTemplate(it)}\``).join(', ')})`);
		};
		viewKeyList('partitionBy', view.partitionBy);
		if (view.primaryKey.length > 0 && !sameArray(view.primaryKey, view.orderBy)) {
			viewKeyList('primaryKey', view.primaryKey);
		}
		viewKeyList('orderBy', view.orderBy);
		viewKeyList('sampleBy', view.sampleBy);
		if (view.ttl) {
			sqlUsed.value = true;
			parts.push(`.ttl(sql\`${escapeForSqlTemplate(view.ttl)}\`)`);
		}
		if (view.settings.length > 0) {
			parts.push(`.settings(${renderSettingsObject(view.settings)})`);
		}
		parts.push(`.as(sql\`${escapeForSqlTemplate(view.definition)}\`);`);
		viewStatements.push(parts.join(''));
	}

	const importList = [...imports].sort();
	const header = `import { ${importList.join(', ')} } from "drizzle-orm/clickhouse-core";\n`;
	const declarations = [...tableStatements, ...viewStatements].join('\n\n');
	const sqlImport = declarations.includes('sql`') ? `import { sql } from "drizzle-orm";\n` : '';
	const file = `${header}${sqlImport}\n${declarations}\n`;

	const schemaEntry = `
    {
      ${
		(ddl.tables.list() as Table[]).map((it) => tsIdentifier(it.name, casing)).join(', ')
	}
    }
  `;

	sqlUsed.value;
	return {
		file,
		imports: header,
		declarations,
		schemaEntry,
	};
};
