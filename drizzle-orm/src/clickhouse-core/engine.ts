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


export function versionedCollapsingMergeTree(...args: NonNullable<ClickHouseEngine['args']>): ClickHouseEngine {
	return engine('VersionedCollapsingMergeTree', ...args);
}

export function graphiteMergeTree(...args: NonNullable<ClickHouseEngine['args']>): ClickHouseEngine {
	return engine('GraphiteMergeTree', ...args);
}

export function replicatedMergeTree(...args: NonNullable<ClickHouseEngine['args']>): ClickHouseEngine {
	return engine('ReplicatedMergeTree', ...args);
}

export function replicatedReplacingMergeTree(...args: NonNullable<ClickHouseEngine['args']>): ClickHouseEngine {
	return engine('ReplicatedReplacingMergeTree', ...args);
}

export function replicatedSummingMergeTree(...args: NonNullable<ClickHouseEngine['args']>): ClickHouseEngine {
	return engine('ReplicatedSummingMergeTree', ...args);
}

export function replicatedAggregatingMergeTree(...args: NonNullable<ClickHouseEngine['args']>): ClickHouseEngine {
	return engine('ReplicatedAggregatingMergeTree', ...args);
}

export function replicatedCollapsingMergeTree(...args: NonNullable<ClickHouseEngine['args']>): ClickHouseEngine {
	return engine('ReplicatedCollapsingMergeTree', ...args);
}

export function replicatedVersionedCollapsingMergeTree(...args: NonNullable<ClickHouseEngine['args']>): ClickHouseEngine {
	return engine('ReplicatedVersionedCollapsingMergeTree', ...args);
}

export function replicatedGraphiteMergeTree(...args: NonNullable<ClickHouseEngine['args']>): ClickHouseEngine {
	return engine('ReplicatedGraphiteMergeTree', ...args);
}

export function distributed(...args: NonNullable<ClickHouseEngine['args']>): ClickHouseEngine {
	return engine('Distributed', ...args);
}

export function merge(...args: NonNullable<ClickHouseEngine['args']>): ClickHouseEngine {
	return engine('Merge', ...args);
}

export function buffer(...args: NonNullable<ClickHouseEngine['args']>): ClickHouseEngine {
	return engine('Buffer', ...args);
}

export function nullEngine(): ClickHouseEngine {
	return engine('Null');
}

export function set(): ClickHouseEngine {
	return engine('Set');
}

export function join(...args: NonNullable<ClickHouseEngine['args']>): ClickHouseEngine {
	return engine('Join', ...args);
}

export function tinyLog(): ClickHouseEngine {
	return engine('TinyLog');
}

export function stripeLog(): ClickHouseEngine {
	return engine('StripeLog');
}

export function file(...args: NonNullable<ClickHouseEngine['args']>): ClickHouseEngine {
	return engine('File', ...args);
}
