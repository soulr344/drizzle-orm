import { drizzle } from '~/clickhouse/driver.ts';
import { relations } from './tables.ts';

export const db = drizzle.mock({ relations });
