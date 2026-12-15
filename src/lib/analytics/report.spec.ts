import { describe, expect, it } from 'vitest';
import {
	buildJournal,
	buildReport,
	change,
	presetPeriod,
	previousPeriod,
	type ReportInput
} from './report';
import type { TestSession } from './sessions';
import type { Snapshot } from './snapshot';
import { buildChargeEntries, buildTripEntries, type StatsSettings } from './stats';
import { DEFAULT_TARIFF } from './tariff';
import { buildSegments } from './timeline';

const at = (month: number, day: number, hour = 12) => new Date(2026, month, day, hour).getTime();
let seq = 0;
const snap = (createdAt: number, odo: number, cec: number, ced: number, soc: number): Snapshot => ({
	id: `abcdefg${seq++}-r`,
	kind: 'auto',
	createdAt,
	params: Object.fromEntries(
		Object.entries({
			odometerKm: odo,
			cumulativeEnergyCharged: cec,
			cumulativeEnergyDischarged: ced,
			socBms: soc,
			socDisplay: soc
		}).map(([f, v]) => [f, { v, t: createdAt }])
	)
});
const settings: StatsSettings = {
	tariff: DEFAULT_TARIFF,
	nominalCapacityKwh: 64,
	defaultChargingEfficiency: 0.9
};

// November: one 100 km trip at 20 kWh/100. December: 50 km at 24 and 30 km at 30 kWh/100.
const snapshots = [
	snap(at(10, 10), 41000, 200, 150, 80),
	snap(at(10, 10, 15), 41100, 202, 172, 50),
	snap(at(11, 2), 41100, 202, 172.1, 50),
	snap(at(11, 2, 15), 41150, 203, 185.1, 30),
	snap(at(11, 3), 41150, 203, 185.2, 30),
	snap(at(11, 3, 15), 41180, 203.5, 194.7, 15)
];
const sessions: TestSession[] = [
	{
		id: 'h1',
		kind: 'charging',
		source: 'manual',
		startedAt: at(10, 20, 22),
		endedAt: at(10, 21, 6),
		gridKwh: 30
	},
	{
		id: 'h2',
		kind: 'charging',
		source: 'manual',
		startedAt: at(11, 4, 22),
		endedAt: at(11, 5, 6),
		gridKwh: 40
	},
	{
		id: 'h3',
		kind: 'charging',
		source: 'manual',
		startedAt: at(11, 6, 10),
		endedAt: at(11, 6, 14),
		gridKwh: 10
	},
	{
		id: 'p1',
		kind: 'charging',
		source: 'manual',
		startedAt: at(11, 7, 10),
		endedAt: at(11, 7, 11),
		gridKwh: 20,
		location: 'public',
		chargerType: 'DC',
		totalCost: 11
	}
];
const segments = buildSegments(snapshots);
const input: ReportInput = {
	entries: buildChargeEntries(sessions, segments, snapshots, settings),
	trips: buildTripEntries(segments),
	segments,
	snapshots,
	settings,
	now: at(11, 15)
};

describe('periods', () => {
	it('calendar presets and the previous period', () => {
		const december = presetPeriod('thisMonth', at(11, 15));
		expect(new Date(december.from).getDate()).toBe(1);
		expect(previousPeriod(december)).toEqual(presetPeriod('lastMonth', at(11, 15)));
		const year = presetPeriod('thisYear', at(11, 15));
		expect(previousPeriod(year)).toEqual(presetPeriod('lastYear', at(11, 15)));
		const custom = { from: at(11, 1), to: at(11, 11) };
		expect(previousPeriod(custom)).toEqual({ from: at(10, 21), to: at(11, 1) });
	});
});

describe('report', () => {
	const december = buildReport(input, presetPeriod('thisMonth', at(11, 15)));

	it('charges and spending, home and public separately', () => {
		expect(december.charges).toMatchObject({ count: 3, home: 2, public: 1, gridKwh: 70 });
		expect(december.charges.largest?.gridKwh).toBe(40);
		expect(december.charges.smallest?.gridKwh).toBe(10);
		expect(december.spend.public).toBe(11);
		expect(december.spend.home).toBeCloseTo(
			40 * DEFAULT_TARIFF.nightPrice + 10 * DEFAULT_TARIFF.dayPrice,
			6
		);
		expect(december.spend.total).toBeCloseTo(december.spend.home + 11, 6);
		expect(december.price.home).toBeCloseTo(december.spend.home / 50, 6);
		expect(december.price.public).toBeCloseTo(0.55, 6);
		expect(december.price.worst?.id).toBe('p1');
		// 15 days elapsed in December.
		expect(december.spend.perDay).toBeCloseTo(december.spend.total / december.days, 6);
	});

	it('consumption, cost per km and distance', () => {
		expect(december.distance.km).toBe(80);
		expect(december.distance.odometer).toBe(41180);
		expect(december.consumption.avg).toBeCloseTo(((13 - 1 + (9.5 - 0.5)) / 80) * 100, 3);
		expect(december.consumption.best?.distanceKm).toBe(50);
		expect(december.consumption.worst?.distanceKm).toBe(30);
		expect(december.costPerKm.worst!).toBeGreaterThan(december.costPerKm.best!);
	});

	it('compares with the previous period', () => {
		const november = buildReport(input, previousPeriod(december.period));
		expect(november.distance.km).toBe(100);
		expect(november.charges.count).toBe(1);
		expect(change(december.distance.km, november.distance.km)).toBeCloseTo(-0.2, 6);
		expect(change(1, 0)).toBeUndefined();
	});

	it('journal mixes charges and trips of the period, newest first', () => {
		const journal = buildJournal(input.entries, input.trips, presetPeriod('thisMonth', at(11, 15)));
		expect(journal.map((item) => item.kind)).toEqual([
			'charge',
			'charge',
			'charge',
			'trip',
			'trip'
		]);
	});
});
