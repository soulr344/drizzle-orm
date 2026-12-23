import { is } from 'drizzle-orm';
import type { AnyClickHouseTable, ClickHouseView } from 'drizzle-orm/clickhouse-core';
import { ClickHouseTable, ClickHouseView as ClickHouseViewClass } from 'drizzle-orm/clickhouse-core';
import { safeRegister } from '../cli/commands/utils';

export const prepareFromExports = (exports: Record<string, unknown>) => {
	const tables: AnyClickHouseTable[] = [];
	const views: ClickHouseView[] = [];

	const i0values = Object.values(exports);
	i0values.forEach((t) => {
		if (is(t, ClickHouseTable)) {
			tables.push(t);
		} else if (is(t, ClickHouseViewClass)) {
			views.push(t as ClickHouseView);
		}
	});

	return { tables, views };
};

export const prepareFromClickHouseImports = async (imports: string[]) => {
	const tables: AnyClickHouseTable[] = [];
	const views: ClickHouseView[] = [];

	await safeRegister(async () => {
		for (let i = 0; i < imports.length; i++) {
			const it = imports[i];
			const i0: Record<string, unknown> = require(`${it}`);
			const prepared = prepareFromExports(i0);

			tables.push(...prepared.tables);
			views.push(...prepared.views);
		}
	});

	return { tables: Array.from(new Set(tables)), views: Array.from(new Set(views)) };
};
