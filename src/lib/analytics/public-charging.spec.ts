import { describe, expect, it } from 'vitest';
import { projectPublicHistory } from './public-history';
import { analyzeCharging, type TestSession } from './sessions';
import type { Snapshot } from './snapshot';
import { buildChargeEntries, measuredEfficiency, periodStats, type StatsSettings } from './stats';
import { DEFAULT_TARIFF } from './tariff';
import { buildSegments } from './timeline';
import {
	applyOcppSessions,
	CHARGER_FORMAT,
	parseChargerSessions,
	serializeChargerSessions,
	type OcppSession
} from './wallbox';

const at = (day: number, hour: number, minute = 0) =>
	new Date(2026, 11, day, hour, minute).getTime();
let seq = 0;
const snap = (createdAt: number, values: Record<string, number>): Snapshot => ({
	id: `abcdefg${seq++}-p`,
	kind: 'auto',
	createdAt,
	params: Object.fromEntries(Object.entries(values).map(([f, v]) => [f, { v, t: createdAt }]))
});
const car = (odo: number, cec: number, ced: number, soc: number, power = 0) => ({
	odometerKm: odo,
	cumulativeEnergyCharged: cec,
	cumulativeEnergyDischarged: ced,
	socBms: soc,
	socDisplay: soc,
	batteryPower: power
});
const settings: StatsSettings = {
	tariff: DEFAULT_TARIFF,
	nominalCapacityKwh: 64,
	defaultChargingEfficiency: 0.9
};

const before = snap(at(16, 12), car(41200, 300, 260, 20));
const after = snap(at(16, 12, 40), car(41200, 340, 260.2, 82));

describe('public charging cost', () => {
	it('uses the receipt total', () => {
		const session: TestSession = {
			id: 'p1',
			kind: 'charging',
			source: 'auto',
			start: before,
			end: after,
			location: 'public',
			chargerType: 'DC',
			gridKwh: 42,
			totalCost: 21
		};
		const result = analyzeCharging(session, DEFAULT_TARIFF, 64);
		if (!result.done) throw new Error('not done');
		expect(result.cost).toMatchObject({ total: 21, pricePerKwh: 0.5, nightKwh: 0 });
		expect(result.nightShare).toBe(0);
		expect(result.efficiency).toBeCloseTo(39.8 / 42, 5);
	});

	it('price × billed kWh, or estimated kWh from the battery for DC', () => {
		const priced = analyzeCharging(
			{
				id: 'p2',
				kind: 'charging',
				start: before,
				end: after,
				location: 'public',
				pricePerKwh: 0.6,
				gridKwh: 40
			},
			DEFAULT_TARIFF,
			64
		);
		if (!priced.done) throw new Error('not done');
		expect(priced.cost!.total).toBeCloseTo(24, 6);

		const noKwh = analyzeCharging(
			{
				id: 'p3',
				kind: 'charging',
				start: before,
				end: after,
				location: 'public',
				chargerType: 'DC',
				pricePerKwh: 0.6
			},
			DEFAULT_TARIFF,
			64
		);
		if (!noKwh.done) throw new Error('not done');
		expect(noKwh.gridEstimated).toBe(true);
		expect(noKwh.gridKwh).toBeCloseTo(39.8 / 0.93, 5);
		expect(noKwh.efficiency).toBeUndefined();
	});
});

describe('home vs public statistics', () => {
	it('public charges count in spending but not in home price, savings or efficiency', () => {
		const home: TestSession = {
			id: 'h1',
			kind: 'charging',
			source: 'manual',
			startedAt: at(15, 22),
			endedAt: at(16, 6),
			gridKwh: 20
		};
		const pub: TestSession = {
			id: 'p4',
			kind: 'charging',
			source: 'auto',
			start: before,
			end: after,
			location: 'public',
			chargerType: 'DC',
			gridKwh: 42,
			totalCost: 21
		};
		const entries = buildChargeEntries([home, pub], [], [], settings);
		const { total } = periodStats(entries, [], settings);
		expect(total.charges).toBe(2);
		expect(total.publicCharges).toBe(1);
		expect(total.publicCost).toBe(21);
		expect(total.gridKwh).toBe(20);
		expect(total.homeCost).toBeCloseTo(20 * DEFAULT_TARIFF.nightPrice, 6);
		expect(total.cost).toBeCloseTo(21 + 20 * DEFAULT_TARIFF.nightPrice, 6);
		expect(total.avgPrice).toBeCloseTo(DEFAULT_TARIFF.nightPrice, 6);
		expect(measuredEfficiency(entries)).toBeUndefined();
	});
});

describe('public hints', () => {
	it('charging above 11 kW is flagged as DC', () => {
		const points = [
			snap(at(17, 10), car(41300, 400, 300, 15)),
			snap(at(17, 10, 20), car(41300, 420, 300.1, 46, -48_000)),
			snap(at(17, 10, 45), car(41300, 440, 300.2, 78, -35_000))
		];
		const [entry] = buildChargeEntries([], buildSegments(points), points, settings);
		expect(entry).toMatchObject({ source: 'detected', chargerType: 'DC', publicHint: 'dc_power' });
	});

	it('a charge the home wallbox did not see is flagged, public charges skip the wallbox', () => {
		const wallbox: OcppSession[] = [
			{
				id: 't1',
				startAt: at(10, 22),
				endAt: at(11, 6),
				energyKwh: 20,
				nightKwh: 20,
				finished: true
			}
		];
		const points = [
			snap(at(12, 10), car(41300, 400, 300, 15)),
			snap(at(12, 14), car(41300, 420, 300.1, 46))
		];
		const detected = buildChargeEntries([], buildSegments(points), points, settings);
		const [away] = applyOcppSessions(detected, wallbox, DEFAULT_TARIFF).filter(
			(c) => c.source === 'detected'
		);
		expect(away.publicHint).toBe('no_wallbox_session');

		const publicCharge = buildChargeEntries(
			[
				{
					id: 'p5',
					kind: 'charging',
					startedAt: at(10, 22),
					endedAt: at(11, 6),
					gridKwh: 20,
					location: 'public',
					totalCost: 9
				}
			],
			[],
			[],
			settings
		);
		const merged = applyOcppSessions(publicCharge, wallbox, DEFAULT_TARIFF);
		// Overlaps the wallbox session in time, but a public charge is never matched to it.
		expect(merged.find((c) => c.id === 'p5')?.gridSource).toBe('receipt');
		expect(merged.some((c) => c.source === 'ocpp')).toBe(true);
	});
});

describe('wallbox exchange file and public history', () => {
	it('round-trips and rejects broken sessions', () => {
		const sessions: OcppSession[] = [
			{
				id: '1797353946',
				startAt: at(15, 18, 59),
				endAt: at(16, 6),
				energyKwh: 29.4,
				nightKwh: 21,
				finished: true
			}
		];
		const file = JSON.parse(JSON.stringify(serializeChargerSessions(sessions, at(16, 7))));
		expect(file.format).toBe(CHARGER_FORMAT);
		expect(parseChargerSessions(file)).toEqual(sessions);
		expect(
			parseChargerSessions({
				...file,
				sessions: [
					...sessions,
					{ id: 'x', startAt: 1, endAt: 2, energyKwh: 1, nightKwh: 5, finished: true }
				]
			})
		).toHaveLength(1);
		expect(() => parseChargerSessions({ format: 'other' })).toThrow();
	});

	it('the public file knows a charge was public, but not its price', async () => {
		const { sessions } = await projectPublicHistory({
			snapshots: [],
			sessions: [
				{
					id: 'abcdefgh-pp',
					kind: 'charging',
					source: 'manual',
					startedAt: at(17, 10),
					endedAt: at(17, 11),
					gridKwh: 30,
					location: 'public',
					chargerType: 'DC',
					pricePerKwh: 0.55,
					totalCost: 16.5,
					fieldUpdatedAt: { pricePerKwh: 1, totalCost: 1, location: 1 }
				}
			]
		});
		expect(sessions[0]).toMatchObject({ location: 'public', chargerType: 'DC' });
		expect(sessions[0].pricePerKwh).toBeUndefined();
		expect(sessions[0].totalCost).toBeUndefined();
		expect(sessions[0].fieldUpdatedAt).toEqual({ location: 1 });
	});
});
