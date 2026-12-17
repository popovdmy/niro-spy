import { describe, expect, it } from 'vitest';
import type { Snapshot } from './snapshot';
import { buildReport, errorLabel, TRIP_ERROR } from './report';
import { buildChargeEntries, buildTripEntries, periodStats, type StatsSettings } from './stats';
import { DEFAULT_TARIFF } from './tariff';
import { buildSegments } from './timeline';
import {
	applyOcppSessions,
	chargesBetweenSnapshots,
	mergeTrips,
	tripsWithCharges,
	type OcppSession
} from './wallbox';

const at = (day: number, hour: number, minute = 0) =>
	new Date(2026, 11, day, hour, minute).getTime();
let seq = 0;
const snap = (createdAt: number, odo: number, cec: number, ced: number, soc: number): Snapshot => ({
	id: `abcdefg${seq++}-w`,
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
const viaWallbox = (sessions: OcppSession[], efficiency = 0.9) =>
	chargesBetweenSnapshots(applyOcppSessions([], sessions, DEFAULT_TARIFF), efficiency);
const settings: StatsSettings = {
	tariff: DEFAULT_TARIFF,
	nominalCapacityKwh: 64,
	defaultChargingEfficiency: 0.9
};

describe('wallbox times on matched charges', () => {
	it('a charge found by OBD takes the exact start and end from the wallbox', () => {
		const points = [snap(at(15, 18), 41000, 200, 150, 40), snap(at(16, 8), 41000, 227, 150.2, 82)];
		const charges = buildChargeEntries([], buildSegments(points), points, settings);
		const session: OcppSession = {
			id: 't1',
			startAt: at(15, 22),
			endAt: at(16, 5, 40),
			energyKwh: 30,
			nightKwh: 30,
			finished: true
		};
		const [charge] = applyOcppSessions(charges, [session], DEFAULT_TARIFF);
		expect(charge).toMatchObject({
			startAt: at(15, 22),
			endAt: at(16, 5, 40),
			timeSource: 'wallbox',
			gridKwh: 30
		});
		expect(charge.efficiency).toBeCloseTo(26.8 / 30, 6);
	});
});

describe('trips hidden in intervals with a charge', () => {
	// Snapshot before charging, then charged overnight (30 kWh from the grid), drove 50 km,
	// next snapshot only after the trip.
	const before = snap(at(15, 18), 41000, 200, 150, 40);
	const after = snap(at(16, 10), 41050, 230, 160, 74);
	const session: OcppSession = {
		id: 't2',
		startAt: at(15, 22),
		endAt: at(16, 6),
		energyKwh: 30,
		nightKwh: 30,
		finished: true
	};
	const segments = buildSegments([before, after]);

	it('car data alone cannot split the interval', () => {
		expect(segments.map((segment) => segment.type)).toEqual(['mixed']);
		expect(tripsWithCharges(segments, viaWallbox([]))).toEqual([]);
	});

	it('wallbox energy × efficiency is taken out, the rest is the trip', () => {
		const [trip] = tripsWithCharges(segments, viaWallbox([session]));
		// Into battery ≈ 27 kWh → regeneration 30 − 27 = 3 → trip 10 − 3 = 7 kWh over 50 km.
		expect(trip.estimated).toEqual({ chargedGridKwh: 30, efficiency: 0.9 });
		expect(trip.regenKwh).toBeCloseTo(3, 6);
		expect(trip.netKwh).toBeCloseTo(7, 6);
		expect(trip.consumption).toBeCloseTo(14, 6);
	});

	it('skips the interval when the estimate does not fit the BMS counter', () => {
		const tooMuch = { ...session, energyKwh: 40, nightKwh: 40 };
		expect(tripsWithCharges(segments, viaWallbox([tooMuch]))).toEqual([]);
	});

	it('ignores wallbox sessions outside the interval', () => {
		const elsewhere = { ...session, startAt: at(14, 22), endAt: at(15, 6) };
		expect(tripsWithCharges(segments, viaWallbox([elsewhere]))).toEqual([]);
	});

	it('monthly statistics include the recovered trip', () => {
		const trips = tripsWithCharges(segments, viaWallbox([session]));
		const { total } = periodStats([], segments, settings, undefined, trips);
		expect(total.km).toBe(50);
		expect(total.drivingKm).toBe(50);
		expect(total.consumption).toBeCloseTo(14, 6);
	});
});

describe('accuracy marks', () => {
	const before = snap(at(15, 18), 41000, 200, 150, 40);
	const after = snap(at(16, 10), 41050, 230, 160, 74);
	const later = snap(at(16, 18), 41080, 230, 165.4, 66);
	const session: OcppSession = {
		id: 't3',
		startAt: at(15, 22),
		endAt: at(16, 6),
		energyKwh: 30,
		nightKwh: 30,
		finished: true
	};
	const points = [before, after, later];
	const segments = buildSegments(points);
	const recovered = tripsWithCharges(segments, viaWallbox([session]));
	const trips = [...buildTripEntries(segments), ...recovered];
	const period = { from: at(1, 0), to: at(31, 23) };

	it('marks the recovered trip and blends its weight by distance', () => {
		const report = buildReport(
			{ entries: [], trips, segments, snapshots: points, settings, now: at(17, 0) },
			period
		);
		expect(report.accuracy.consumption).toEqual({
			estimated: 1,
			total: 2,
			share: 50 / 80,
			error: TRIP_ERROR
		});
	});

	it('measured figures carry no estimate', () => {
		const charges = applyOcppSessions(
			buildChargeEntries([], segments, points, settings),
			[session],
			DEFAULT_TARIFF
		);
		const report = buildReport(
			{
				entries: charges,
				trips: buildTripEntries(segments),
				segments,
				snapshots: points,
				settings
			},
			period
		);
		expect(report.accuracy.consumption.estimated).toBe(0);
		expect(report.accuracy.spend.estimated).toBe(0);
		expect(errorLabel(TRIP_ERROR)).toBe('±2–3 %');
	});
});

describe('home charge with estimated kWh', () => {
	const at = Date.UTC(2026, 11, 15, 8);
	const session = {
		id: 'lost',
		kind: 'charging' as const,
		source: 'manual' as const,
		startedAt: at,
		endedAt: at + 4 * 3_600_000,
		gridKwh: 24.5
	};

	it('is priced but marked as an estimate', () => {
		const [entry] = buildChargeEntries([{ ...session, gridKwhEstimated: true }], [], [], settings);
		expect(entry.gridEstimated).toBe(true);
		expect(entry.gridSource).toBe('estimate');
		expect(entry.cost?.total).toBeCloseTo(24.5 * DEFAULT_TARIFF.dayPrice, 5);
	});

	it('is exact without the flag', () => {
		const [entry] = buildChargeEntries([session], [], [], settings);
		expect(entry.gridEstimated).toBe(false);
		expect(entry.gridSource).toBe('charger_manual');
	});
});

describe('charges entered by hand inside a trip', () => {
	// 13:56 snapshot, drove, charged 2.24 kWh at home (Rheidon+), drove again, 22:03 snapshot:
	// the charge is too small to make the interval mixed.
	const before = snap(at(17, 13), 41278, 247.3, 231.4, 25);
	const after = snap(at(17, 22), 41309, 250.6, 240.3, 16);
	const segments = buildSegments([before, after]);
	const manual = {
		id: 'rheidon',
		kind: 'charging' as const,
		source: 'manual' as const,
		startedAt: at(17, 18, 45),
		endedAt: at(17, 19, 36),
		gridKwh: 2.24
	};
	const entries = buildChargeEntries([manual], segments, [before, after], settings);

	it('takes the charge out of a driving interval', () => {
		expect(segments.map((segment) => segment.type)).toEqual(['driving']);
		const [trip] = tripsWithCharges(segments, chargesBetweenSnapshots(entries, 0.9));
		// Into battery 2.016 → regeneration 3.3 − 2.016 = 1.284 → trip 8.9 − 1.284 = 7.616 kWh.
		expect(trip.netKwh).toBeCloseTo(7.616, 6);
		expect(trip.estimated?.chargedGridKwh).toBe(2.24);
	});

	it('the recovered trip replaces the plain one everywhere', () => {
		const recovered = tripsWithCharges(segments, chargesBetweenSnapshots(entries, 0.9));
		expect(mergeTrips(buildTripEntries(segments), recovered)).toEqual(recovered);
		const { total } = periodStats(entries, segments, settings, undefined, recovered);
		expect(total.drivingKm).toBe(31);
		expect(total.drivingKwh).toBeCloseTo(7.616, 6);
	});

	it('public charges use the AC/DC efficiency, estimated kWh are not used', () => {
		const publicDc = {
			...manual,
			location: 'public' as const,
			chargerType: 'DC' as const,
			totalCost: 1
		};
		const [dc] = chargesBetweenSnapshots(
			buildChargeEntries([publicDc], segments, [before, after], settings),
			0.9
		);
		expect(dc.efficiency).toBe(0.93);
		const estimated = { ...manual, gridKwhEstimated: true };
		expect(
			chargesBetweenSnapshots(
				buildChargeEntries([estimated], segments, [before, after], settings),
				0.9
			)
		).toEqual([]);
	});

	it('charges bracketed by OBD snapshots stay out', () => {
		const confirmed = { ...manual, source: 'auto' as const, start: before, end: after };
		expect(
			chargesBetweenSnapshots(
				buildChargeEntries([confirmed], segments, [before, after], settings),
				0.9
			)
		).toEqual([]);
	});
});
