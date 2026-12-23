import { any, boolean, enum as enumType, literal, object, record, string, TypeOf, union } from 'zod';
import { originUUID } from '../global';

const column = object({
	name: string(),
	type: string(),
	notNull: boolean(),
	default: any().optional(),
	defaultKind: enumType(['default', 'materialized', 'alias', 'ephemeral']).optional(),
	codec: string().array().optional(),
	ttl: string().optional(),
	comment: string().optional(),
}).strict();

const table = object({
	name: string(),
	columns: record(string(), column),
	indexes: record(string(), any()).default({}),
	foreignKeys: record(string(), any()).default({}),
	engine: string().optional(),
	engineArgs: string().array().optional(),
	orderBy: string().array().default([]),
	partitionBy: string().array().optional(),
	primaryKey: string().array().optional(),
	sampleBy: string().array().optional(),
	ttl: string().optional(),
	settings: record(string(), string()).optional(),
	comment: string().optional(),
}).strict();

const view = object({
	name: string(),
	definition: string().optional(),
	materialized: boolean().default(false),
	existing: boolean().default(false),
	engine: string().optional(),
	engineArgs: string().array().optional(),
	to: string().optional(),
	orderBy: string().array().optional(),
	partitionBy: string().array().optional(),
	primaryKey: string().array().optional(),
	sampleBy: string().array().optional(),
	ttl: string().optional(),
	settings: record(string(), string()).optional(),
}).strict();

const dialect = literal('clickhouse');

export const schemaInternal = object({
	version: literal('1'),
	dialect,
	tables: record(string(), table),
	views: record(string(), view).default({}),
	_meta: object({
		tables: record(string(), string()),
		columns: record(string(), string()),
	}),
}).strict();

export const schema = schemaInternal.merge(object({ id: string(), prevId: string() }));

export type ClickHouseColumn = TypeOf<typeof column>;
export type ClickHouseTable = TypeOf<typeof table>;
export type ClickHouseView = TypeOf<typeof view>;
export type ClickHouseSchemaInternal = TypeOf<typeof schemaInternal>;
export type ClickHouseSchema = TypeOf<typeof schema>;
export type ClickHouseDialect = TypeOf<typeof dialect>;

export const clickhouseSchema = schema;

export const backwardCompatibleClickHouseSchema = schema;

export const dryClickHouse = schema.parse({
	version: '1',
	dialect: 'clickhouse',
	id: originUUID,
	prevId: '',
	tables: {},
	views: {},
	_meta: {
		tables: {},
		columns: {},
	},
});
