import { describe, expect, it } from 'vitest';
import { analyzeCharging, analyzeTrip, costPer100Km, type TestSession } from './sessions';
import {
	createSnapshot,
	getCellStats,
	getSnapshotProblems,
	snapshotFromExportJson,
	snapshotsToCsv,
	snapshotToExportJson,
	type Snapshot
} from './snapshot';
import { chargingCost, DEFAULT_TARIFF, isNightRate, nightShareOfInterval } from './tariff';

const snap = (createdAt: number, values: Record<string, number>, ageMs = 1000): Snapshot => ({
	id: String(createdAt),
	kind: 'manual',
	createdAt,
	params: Object.fromEntries(
		Object.entries(values).map(([field, v]) => [field, { v, t: createdAt - ageMs }])
	)
});

describe('snapshot', () => {
	it('takes the latest value of every series and skips empty ones', () => {
		const snapshot = createSnapshot(
			{
				socBms: [
					{ timestamp: 1, value: 50 },
					{ timestamp: 2, value: 49.5 }
				],
				soh: [],
				odometerKm: undefined
			},
			'manual',
			10
		);
		expect(snapshot.params).toEqual({ socBms: { v: 49.5, t: 2 } });
	});

	it('reports missing and stale key fields', () => {
		const snapshot = snap(100_000, { socBms: 18, socDisplay: 19, odometerKm: 1 }, 90_000);
		const problems = getSnapshotProblems(snapshot);
		expect(problems.ok).toBe(false);
		expect(problems.missing).toEqual(['cumulativeEnergyCharged', 'cumulativeEnergyDischarged']);
		expect(problems.stale).toEqual(['socBms', 'socDisplay', 'odometerKm']);
	});

	it('computes cell spread', () => {
		const stats = getCellStats(
			snap(0, { cellVoltage01: 3.64, cellVoltage02: 3.62, cellVoltage50: 3.6, socBms: 50 })
		);
		expect(stats).toMatchObject({ count: 3, min: { no: 50 }, max: { no: 1 }, spreadMv: 40 });
	});

	it('round-trips an exported snapshot', () => {
		const original = snap(
			Date.UTC(2026, 11, 8, 20, 6, 2),
			{ socBms: 93.5, odometerKm: 40859 },
			2000
		);
		const restored = snapshotFromExportJson(
			JSON.parse(JSON.stringify(snapshotToExportJson(original, [{ field: 'socBms', unit: '%' }])))
		);
		expect(restored).toEqual({ ...original, note: undefined });
		expect(snapshotFromExportJson({ hello: 'world' })).toBeUndefined();
	});

	it('exports wide CSV with units in header', () => {
		const csv = snapshotsToCsv(
			[snap(Date.UTC(2026, 11, 7), { socBms: 18, odometerKm: 40859 })],
			[
				{ field: 'socBms', unit: '%' },
				{ field: 'odometerKm', unit: 'km' }
			]
		);
		expect(csv).toBe(
			'takenAt,kind,note,socBms [%],odometerKm [km]\n2026-12-07T00:00:00.000Z,manual,,18,40859\n'
		);
	});
});

describe('tariff', () => {
	it('uses winter night window 22–06 and summer 23–07', () => {
		expect(isNightRate(new Date(2026, 11, 7, 22, 30))).toBe(true);
		expect(isNightRate(new Date(2026, 11, 7, 6, 30))).toBe(false);
		expect(isNightRate(new Date(2026, 6, 7, 22, 30))).toBe(false);
		expect(isNightRate(new Date(2026, 6, 7, 6, 30))).toBe(true);
	});

	it('splits a 25–26 Nov charging session (14:21 → 09:43) by time', () => {
		const share = nightShareOfInterval(
			new Date(2026, 10, 25, 14, 21).getTime(),
			new Date(2026, 10, 26, 9, 43).getTime()
		);
		// 8 h of night out of 19 h 22 min
		expect(share).toBeCloseTo(8 / (19 + 22 / 60), 3);

		const cost = chargingCost(48.95, share, DEFAULT_TARIFF);
		// Constant power assumption; ChatGPT's 6.37 € used the charger's power curve (39 % night)
		expect(cost.total).toBeCloseTo(6.29, 2);
		expect(cost.pricePerKwh).toBeCloseTo(0.1285, 3);
	});
});

describe('sessions', () => {
	const nominal = 64;

	it('trip: real consumption from BMS counters (1 → 7 Dec diagnostics)', () => {
		const session: TestSession = {
			id: 't',
			kind: 'trip',
			start: snap(0, {
				odometerKm: 40783,
				cumulativeEnergyCharged: 124.1,
				cumulativeEnergyDischarged: 98.4,
				socBms: 50.5,
				socDisplay: 52
			}),
			end: snap(1, {
				odometerKm: 40859,
				cumulativeEnergyCharged: 127.0,
				cumulativeEnergyDischarged: 121.9,
				socBms: 18,
				socDisplay: 19
			})
		};
		const result = analyzeTrip(session, nominal);
		if (!result.done) throw new Error('not done');
		expect(result.distanceKm).toBe(76);
		expect(result.netKwh).toBeCloseTo(20.6, 5);
		expect(result.consumption).toBeCloseTo(27.1, 1);
		expect(result.capacityBms).toBeCloseTo(63.4, 1);
		expect(result.warnings).toEqual([]);
	});

	it('charging: capacity, efficiency and cost', () => {
		const start = new Date(2026, 11, 7, 20, 53).getTime();
		const end = new Date(2026, 11, 8, 23, 24).getTime();
		const session: TestSession = {
			id: 'c',
			kind: 'charging',
			gridKwhStart: 0.74,
			gridKwhEnd: 57.74,
			start: snap(start, {
				cumulativeEnergyCharged: 127.0,
				cumulativeEnergyDischarged: 121.9,
				socBms: 18,
				socDisplay: 19,
				numberOfAcChargingSessions: 9
			}),
			end: snap(end, {
				cumulativeEnergyCharged: 180.0,
				cumulativeEnergyDischarged: 122.4,
				socBms: 95,
				socDisplay: 100,
				numberOfAcChargingSessions: 9
			})
		};
		const result = analyzeCharging(session, DEFAULT_TARIFF, nominal);
		if (!result.done) throw new Error('not done');
		expect(result.batteryKwh).toBeCloseTo(52.5, 5);
		expect(result.gridKwh).toBeCloseTo(57, 5);
		expect(result.efficiency).toBeCloseTo(52.5 / 57, 5);
		expect(result.capacityBms).toBeCloseTo(52.5 / 0.77, 3);
		expect(result.warnings).toContain('capacityAboveNominal');
		expect(result.cost!.total).toBeGreaterThan(57 * DEFAULT_TARIFF.nightPrice);
		expect(result.cost!.total).toBeLessThan(57 * DEFAULT_TARIFF.dayPrice);
	});

	it('charging: respects manual night share override', () => {
		const session: TestSession = {
			id: 'c',
			kind: 'charging',
			gridKwhStart: 0,
			gridKwhEnd: 10,
			nightShareOverride: 1,
			start: snap(0, {}),
			end: snap(1, {})
		};
		const result = analyzeCharging(session, DEFAULT_TARIFF, nominal);
		if (!result.done) throw new Error('not done');
		expect(result.cost!.total).toBeCloseTo(10 * DEFAULT_TARIFF.nightPrice, 6);
	});

	it('cost per 100 km includes charging losses', () => {
		expect(costPer100Km(18, 0.9, 0.1)).toBeCloseTo(2, 6);
	});
});
