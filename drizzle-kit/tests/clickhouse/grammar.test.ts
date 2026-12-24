import { describe, expect, test } from 'vitest';
import {
	cleanDdlExpressionSql,
	normalizeExpression,
	normalizeSettings,
	normalizeType,
	parseClickHouseType,
	parseEngineFromFull,
	parseKeyExpressions,
	parseSettingsString,
	renderClickHouseType,
	settingFromDrizzle,
	splitClauses,
	stripOuterParens,
} from 'src/dialects/clickhouse/grammar';

describe('clickhouse grammar', () => {
	test('normalizeType canonicalizes variants and decimal scale', () => {
		expect(normalizeType('Variant(UInt32, String)')).toBe('Variant(String, UInt32)');
		expect(normalizeType('Variant(UInt32, String)')).toBe(normalizeType('Variant(String, UInt32)'));
		expect(normalizeType('Decimal(10)')).toBe('Decimal(10, 0)');
		expect(normalizeType('Decimal(10, 2)')).toBe('Decimal(10, 2)');
		expect(normalizeType('Array(Nullable(String))')).toBe('Array(Nullable(String))');
		expect(normalizeType('Map(String, UInt32)')).toBe('Map(String, UInt32)');
		expect(normalizeType('Tuple(UInt32, Nullable(String))')).toBe('Tuple(UInt32, Nullable(String))');
		expect(normalizeType('LowCardinality(Nullable(String))')).toBe('LowCardinality(Nullable(String))');
		expect(normalizeType("Enum8('a' = 1, 'b' = 2)")).toBe("Enum8('a' = 1, 'b' = 2)");
		expect(normalizeType("DateTime64(6, 'UTC')")).toBe("DateTime64(6, 'UTC')");
		expect(normalizeType('AggregateFunction(uniq, UInt32)')).toBe('AggregateFunction(uniq, UInt32)');
		expect(normalizeType('SimpleAggregateFunction(sum, UInt64)')).toBe('SimpleAggregateFunction(sum, UInt64)');
	});

	test('parse and render type roundtrip', () => {
		const types = [
			'UInt8',
			'Nullable(String)',
			'Array(Nullable(String))',
			'Map(String, Array(UInt32))',
			'Tuple(UInt32, String)',
			'LowCardinality(String)',
			"Enum16('x' = 100)",
			'Decimal(18, 4)',
			'FixedString(16)',
			"DateTime('UTC')",
			"DateTime64(6, 'Europe/Berlin')",
			'Time64(3)',
			'Variant(String, UInt32)',
			'Nested(a UInt32, b Nullable(String))',
			'AggregateFunction(quantiles(0.5, 0.9), UInt32)',
		];
		for (const type of types) {
			expect(renderClickHouseType(parseClickHouseType(type))).toBe(type);
		}
	});

	test('unknown and named tuple types are kept raw', () => {
		expect(normalizeType('Tuple(a UInt32, b String)')).toBe('Tuple(a UInt32, b String)');
		expect(normalizeType('Object(\'json\')')).toBe("Object('json')");
	});

	test('interval normalization matches ClickHouse stored expressions', () => {
		expect(normalizeExpression('created + INTERVAL 1 DAY')).toBe('created + toIntervalDay(1)');
		expect(normalizeExpression('created + INTERVAL 2 HOURS')).toBe('created + toIntervalHour(2)');
		expect(normalizeExpression('created + toIntervalDay(1)')).toBe('created + toIntervalDay(1)');
	});

	test('stripOuterParens', () => {
		expect(stripOuterParens('(id)')).toBe('id');
		expect(stripOuterParens('(toYYYYMM(createdAt))')).toBe('toYYYYMM(createdAt)');
		expect(stripOuterParens('(a + b) * 2')).toBe('(a + b) * 2');
	});

	test('parseKeyExpressions', () => {
		expect(parseKeyExpressions('')).toEqual([]);
		expect(parseKeyExpressions('tuple()')).toEqual([]);
		expect(parseKeyExpressions('id')).toEqual(['id']);
		expect(parseKeyExpressions('(id)')).toEqual(['id']);
		expect(parseKeyExpressions('id, v')).toEqual(['id', 'v']);
		expect(parseKeyExpressions('(a, b)')).toEqual(['a', 'b']);
		expect(parseKeyExpressions('(toYYYYMM(createdAt))')).toEqual(['toYYYYMM(createdAt)']);
	});

	test('settings normalization drops ClickHouse default granularity and sorts', () => {
		expect(parseSettingsString('index_granularity = 8192, allow_nullable_key = 1')).toEqual([
			'allow_nullable_key=1',
		]);
		expect(normalizeSettings(['b=2', 'a=1'])).toEqual(['a=1', 'b=2']);
		expect(settingFromDrizzle('allow_nullable_key', 1)).toBe('allow_nullable_key=1');
		expect(settingFromDrizzle('storage_policy', 'default')).toBe("storage_policy='default'");
		expect(parseSettingsString("storage_policy = 'default'")).toEqual(["storage_policy='default'"]);
	});

	test('cleanDdlExpressionSql unqualifies columns and unquotes identifiers', () => {
		expect(cleanDdlExpressionSql('toYYYYMM(`it_t`.`createdAt`)')).toBe('toYYYYMM(createdAt)');
		expect(cleanDdlExpressionSql('`users`.`id` + 1')).toBe('id + 1');
		expect(cleanDdlExpressionSql("concat('`a`.`b`', `c`)")).toBe("concat('`a`.`b`', c)");
	});

	test('parseEngineFromFull', () => {
		expect(parseEngineFromFull('MergeTree ORDER BY id', 'MergeTree')).toEqual({
			name: 'MergeTree',
			args: [],
		});
		expect(
			parseEngineFromFull('ReplacingMergeTree(v) PARTITION BY id ORDER BY (id, v)', 'ReplacingMergeTree'),
		).toEqual({ name: 'ReplacingMergeTree', args: ['v'] });
		expect(parseEngineFromFull('Memory', 'Memory')).toEqual({ name: 'Memory', args: [] });
	});

	test('splitClauses parses materialized view engine clauses', () => {
		const clauses = splitClauses(
			'MergeTree PARTITION BY toYYYYMM(createdAt) ORDER BY (id) TTL createdAt + toIntervalDay(1) SETTINGS index_granularity = 8192',
		);
		expect(clauses.engine).toBe('MergeTree');
		expect(clauses.partitionBy).toEqual(['toYYYYMM(createdAt)']);
		expect(clauses.orderBy).toEqual(['id']);
		expect(clauses.ttl).toBe('createdAt + toIntervalDay(1)');
		expect(clauses.settings).toEqual([]);
	});
});
