import { aggregateFunction, simpleAggregateFunction } from './aggregate-function.ts';
import { array } from './array.ts';
import {
	dynamic,
	lineString,
	multiLineString,
	multiPolygon,
	nested,
	nothing,
	point,
	polygon,
	qbit,
	ring,
	variant,
} from './complex.ts';
import { bool, uuid } from './other.ts';
import { customType } from './custom.ts';
import { date, date32, dateTime, dateTime64, time, time64 } from './date.ts';
import { enum8, enum16 } from './enum.ts';
import { ipv4, ipv6 } from './ip.ts';
import { json } from './json.ts';
import { lowCardinality } from './low-cardinality.ts';
import { map } from './map.ts';
import { bFloat16, decimal, float32, float64, int8, int16, int32, int64, int128, int256, uint8, uint16, uint32, uint64, uint128, uint256 } from './numeric.ts';
import { fixedString, string } from './string.ts';
import { tuple } from './tuple.ts';

export function getClickHouseColumnBuilders() {
	return {
		aggregateFunction,
		array,
		bFloat16,
		bool,
		customType,
		date,
		date32,
		dateTime,
		dateTime64,
		time,
		time64,
		decimal,
		dynamic,
		enum8,
		enum16,
		float32,
		float64,
		int8,
		int16,
		int32,
		int64,
		int128,
		int256,
		ipv4,
		ipv6,
		json,
		lineString,
		lowCardinality,
		map,
		multiLineString,
		multiPolygon,
		nested,
		nothing,
		point,
		polygon,
		qbit,
		ring,
		simpleAggregateFunction,
		tuple,
		uint8,
		uint16,
		uint32,
		uint64,
		uint128,
		uint256,
		variant,
		fixedString,
		string,
		uuid,
	};
}

export type ClickHouseColumnBuilders = ReturnType<typeof getClickHouseColumnBuilders>;
