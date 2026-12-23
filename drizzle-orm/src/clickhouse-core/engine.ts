import type { SQL } from '~/sql/sql.ts';
import type { ClickHouseColumn } from './columns/common.ts';

export type ClickHouseEngine = {
	name: string;
	args?: (string | number | SQL | ClickHouseColumn)[];
};

export function engine(name: string, ...args: NonNullable<ClickHouseEngine['args']>): ClickHouseEngine {
	return { name, args };
}

export function mergeTree(): ClickHouseEngine {
	return engine('MergeTree');
}

export function replacingMergeTree(...args: NonNullable<ClickHouseEngine['args']>): ClickHouseEngine {
	return engine('ReplacingMergeTree', ...args);
}

export function summingMergeTree(...args: NonNullable<ClickHouseEngine['args']>): ClickHouseEngine {
	return engine('SummingMergeTree', ...args);
}

export function aggregatingMergeTree(): ClickHouseEngine {
	return engine('AggregatingMergeTree');
}

export function collapsingMergeTree(...args: NonNullable<ClickHouseEngine['args']>): ClickHouseEngine {
	return engine('CollapsingMergeTree', ...args);
}

export function memory(): ClickHouseEngine {
	return engine('Memory');
}

export function log(): ClickHouseEngine {
	return engine('Log');
}
