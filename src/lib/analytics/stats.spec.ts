import { describe, expect, it } from 'vitest';
import { analyzeCharging, nightShareFromSnapshots, type TestSession } from './sessions';
import type { Snapshot } from './snapshot';
import {
	buildChargeEntries,
	buildTripEntries,
	capacityTrend,
	consumptionByTemperature,
	idleDrain,
	minCellFrequency,
	nextNightStart,
	periodStats,
	planCharge,
	type StatsSettings
} from './stats';
import { DEFAULT_TARIFF } from './tariff';
import { buildSegments } from './timeline';

let seq = 0;
const snap = (
	createdAt: number,
	values: Record<string, number>,
	kind: Snapshot['kind'] = 'auto'
): Snapshot => ({
	id: `s${seq++}`,
	kind,
	createdAt,
	params: Object.fromEntries(
		Object.entries(values).map(([field, v]) => [field, { v, t: createdAt }])
	)
});

const at = (day: number, hour: number, minute = 0) =>
	new Date(2026, 11, day, hour, minute).getTime();

const state = (
	odo: number,
	cec: number,
	ced: number,
	soc: number,
	extra: Record<string, number> = {}
) => ({
	odometerKm: odo,
	cumulativeEnergyCharged: cec,
	cumulativeEnergyDischarged: ced,
	socBms: soc,
	socDisplay: soc,
	...extra
});

const settings: StatsSettings = {
	tariff: DEFAULT_TARIFF,
	nominalCapacityKwh: 64,
	defaultChargingEfficiency: 0.9
};

/** Evening drive → parking → overnight charge → morning drive. */
const history = [
	snap(at(7, 17), state(40800, 124, 100, 50, { ambientTemperature: -4 })),
	snap(at(7, 18), state(40859, 125, 121, 18, { ambientTemperature: -5 })),
	snap(at(7, 21), state(40859, 125, 121.5, 17.5)),
	snap(at(7, 23), state(40859, 130, 121.6, 26)),
	snap(at(8, 4), state(40859, 145, 121.8, 50)),
	snap(at(8, 8), state(40859, 160, 122, 80)),
	snap(at(8, 9), state(40889, 161, 128, 70, { ambientTemperature: 2 }))
];

describe('timeline', () => {
	it('splits history into driving / parking / charging / driving', () => {
		const segments = buildSegments(history);
		expect(segments.map((segment) => segment.type)).toEqual([
			'driving',
			'parking',
			'charging',
			'driving'
		]);
		const charging = segments[2];
		expect(charging.points).toHaveLength(4);
		expect(charging.batteryKwh).toBeCloseTo(35 - 0.5, 5);
	});

	it('breaks the timeline on counter reset', () => {
		const segments = buildSegments([
			snap(0, state(1, 10, 10, 50)),
			snap(1, state(2, 5, 11, 49)),
			snap(2, state(3, 5.1, 12, 48))
		]);
		expect(segments).toHaveLength(1);
	});
});

describe('charges', () => {
	it('detects charging from automatic snapshots and estimates grid energy', () => {
		const segments = buildSegments(history);
		const entries = buildChargeEntries([], segments, history, settings);
		expect(entries).toHaveLength(1);
		const [entry] = entries;
		expect(entry.source).toBe('detected');
		expect(entry.gridEstimated).toBe(true);
		expect(entry.gridKwh).toBeCloseTo(34.5 / 0.9, 3);
		expect(entry.nightShareSource).toBe('snapshots');
		// 21→23 (5 kWh, half night), 23→04 (15 kWh night), 04→08 (15 kWh, 2 of 4 h night)
		expect(entry.nightShare).toBeCloseTo((5 * 0.5 + 15 + 15 * 0.5) / 35, 3);
	});

	it('does not double count a detected charge covered by a manual entry', () => {
		const segments = buildSegments(history);
		const manual: TestSession = {
			id: 'm',
			kind: 'charging',
			source: 'manual',
			startedAt: at(7, 22),
			endedAt: at(8, 8),
			gridKwh: 38
		};
		const entries = buildChargeEntries([manual], segments, history, settings);
		expect(entries.map((entry) => entry.source)).toEqual(['manual']);
		expect(entries[0].cost!.total).toBeCloseTo(
			38 * (8 / 10) * DEFAULT_TARIFF.nightPrice + 38 * (2 / 10) * DEFAULT_TARIFF.dayPrice,
			2
		);
	});

	it('uses intermediate snapshots for the day/night split of a test', () => {
		const points = [
			snap(at(8, 20), state(1, 0, 0, 20)),
			snap(at(8, 22), state(1, 0, 0, 20)),
			snap(at(9, 6), state(1, 20, 0, 50)),
			snap(at(9, 8), state(1, 20, 0, 50))
		];
		expect(nightShareFromSnapshots(points, DEFAULT_TARIFF)).toBeCloseTo(1, 6);
		const session: TestSession = {
			id: 't',
			kind: 'charging',
			start: points[0],
			end: points[3],
			gridKwh: 22
		};
		const result = analyzeCharging(session, DEFAULT_TARIFF, 64, points.slice(1, 3));
		if (!result.done) throw new Error('not done');
		expect(result.nightShareSource).toBe('snapshots');
		expect(result.cost!.total).toBeCloseTo(22 * DEFAULT_TARIFF.nightPrice, 6);
	});
});

describe('stats', () => {
	it('aggregates month: cost, savings, consumption', () => {
		const segments = buildSegments(history);
		const entries = buildChargeEntries([], segments, history, settings);
		const { periods, total } = periodStats(entries, segments, settings);
		expect(periods).toHaveLength(1);
		expect(periods[0].key).toBe('2026-12');
		expect(total.km).toBe(89);
		// (21 + 6) kWh net over 89 km
		expect(total.consumption).toBeCloseTo(((21 - 1 + (6 - 1)) / 89) * 100, 3);
		expect(total.savings).toBeGreaterThan(0);
		expect(total.costPer100).toBeGreaterThan(0);
	});

	it('consumption by temperature bucket', () => {
		const trips = buildTripEntries(buildSegments(history));
		const buckets = consumptionByTemperature(trips);
		expect(buckets.map((bucket) => bucket.label)).toEqual(['−5…0 °C', '0…10 °C']);
		expect(trips).toHaveLength(2);
	});

	it('capacity trend from a deep trip and min cell frequency', () => {
		const segments = buildSegments(history);
		const entries = buildChargeEntries([], segments, history, settings);
		const trend = capacityTrend(entries, segments);
		// charging 17.5 → 80 % with 34.5 kWh and the evening trip 50 → 18 % with 20 kWh
		expect(trend.map((point) => point.source).sort()).toEqual(['charging', 'trip']);
		expect(trend.find((point) => point.source === 'trip')!.capacity).toBeCloseTo(20 / 0.32, 3);

		const cells = minCellFrequency([
			snap(0, {
				batteryMaxCellVoltage: 3.6,
				batteryMinCellVoltage: 3.58,
				batteryMinCellVoltageNo: 50
			}),
			snap(1, {
				batteryMaxCellVoltage: 3.6,
				batteryMinCellVoltage: 3.58,
				batteryMinCellVoltageNo: 50
			}),
			snap(2, {
				batteryMaxCellVoltage: 3.6,
				batteryMinCellVoltage: 3.58,
				batteryMinCellVoltageNo: 12
			})
		]);
		expect(cells.cells[0]).toMatchObject({ no: 50, count: 2 });
	});

	it('idle drain per day', () => {
		const drain = idleDrain(buildSegments(history));
		expect(drain.items).toHaveLength(1);
		expect(drain.avgPerDayKwh).toBeCloseTo(0.5 / (3 / 24), 3);
	});
});

describe('planner', () => {
	it('plans 18 → 100 % at 2.7 kW and suggests night start', () => {
		const now = at(7, 20, 53);
		const plan = planCharge({
			socNow: 18,
			socTarget: 100,
			capacityKwh: 64,
			efficiency: 0.9,
			powerKw: 2.7,
			tariff: DEFAULT_TARIFF,
			now
		});
		expect(plan.gridKwh).toBeCloseTo((0.82 * 64) / 0.9, 3);
		expect(plan.durationMs / 3.6e6).toBeCloseTo(plan.gridKwh / 2.7, 3);
		expect(plan.startAtNight.startAt).toBe(at(7, 22));
		expect(plan.nightLengthMs).toBe(8 * 3.6e6);
		expect(plan.nights).toBe(3);
		expect(plan.oneNightSoc).toBeCloseTo(18 + (8 * 2.7 * 0.9 * 100) / 64, 3);
		// longer than one night: both options include exactly one full night
		expect(plan.startAtNight.cost.total).toBeCloseTo(plan.startNow.cost.total, 6);
	});

	it('short charge is cheaper when started at night', () => {
		const plan = planCharge({
			socNow: 60,
			socTarget: 80,
			capacityKwh: 64,
			efficiency: 0.9,
			powerKw: 2.7,
			tariff: DEFAULT_TARIFF,
			now: at(7, 18)
		});
		expect(plan.startAtNight.cost.total).toBeCloseTo(plan.nightOnlyCost, 6);
		expect(plan.startNow.cost.total).toBeGreaterThan(plan.startAtNight.cost.total);
		expect(plan.nights).toBe(1);
	});

	it('next night start is now when already night', () => {
		expect(nextNightStart(at(8, 2), DEFAULT_TARIFF)).toBe(at(8, 2));
	});

	it('at 02:15 a full night is still 8 h, 3 h 45 min remain', () => {
		const plan = planCharge({
			socNow: 66,
			socTarget: 80,
			capacityKwh: 62.3,
			efficiency: 0.9,
			powerKw: 2.53,
			tariff: DEFAULT_TARIFF,
			now: at(8, 2, 15)
		});
		expect(plan.isNightNow).toBe(true);
		expect(plan.nightLengthMs).toBe(8 * 3.6e6);
		expect(plan.remainingNightMs).toBe(3.75 * 3.6e6);
		expect(plan.nights).toBe(1);
	});
});
