import { randomUUID } from 'crypto';
import { array, validator } from '../simpleValidator';
import type { ClickhouseDDL } from './ddl';
import { createDDL } from './ddl';

// Version 2 is the entity DDL snapshot used by drizzle-kit v1. Version 1 was the earlier
// `{ tables, views, _meta }` snapshot; `drizzle-kit up` converts it (see `up-clickhouse.ts`).
const ddl = createDDL();

export const snapshotValidator = validator({
	version: ['2'],
	dialect: ['clickhouse'],
	id: 'string',
	prevIds: array<string>((_) => true),
	ddl: array((it) => ddl.entities.validate(it)),
	renames: array<string>((_) => true),
});

export type ClickhouseSnapshot = typeof snapshotValidator.shape;

export const toJsonSnapshot = (
	ddl: ClickhouseDDL,
	prevIds: string[],
	renames: string[],
): ClickhouseSnapshot => {
	return {
		dialect: 'clickhouse',
		id: randomUUID(),
		prevIds,
		version: '2',
		ddl: ddl.entities.list(),
		renames,
	};
};

export const drySnapshot = snapshotValidator.strict({
	version: '2',
	dialect: 'clickhouse',
	id: '00000000-0000-0000-0000-000000000000',
	prevIds: [],
	ddl: [],
	renames: [],
} satisfies ClickhouseSnapshot);
