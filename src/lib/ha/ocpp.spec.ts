import { describe, expect, it } from 'vitest';
import { serializePublicHistory } from '$lib/analytics/public-history';
import type { Snapshot } from '$lib/analytics/snapshot';
import { DEFAULT_TARIFF } from '$lib/analytics/tariff';
import {
	analyze,
	computeLiveSensors,
	computeNotifications,
	liveSessionEnergy,
	computeSensors,
	EMPTY_HISTORY,
	INITIAL_STATE,
	parsePublicHistory,
	settingsFromOptions
} from './ha-core';
import {
	applyOcppSessions,
	buildOcppSessions,
	buildRegisterSessions,
	chargingOutages,
	groupOcppSessions,
	mergeOcppSessions,
	ongoingChargingOutage,
	parseChargerSessions,
	parseHistoryResponse,
	serializeChargerSessions,
	type HistorySample
} from './ocpp';
import type { ChargeEntry } from '$lib/analytics/stats';

const at = (day: number, hour: number, minute = 0) =>
	new Date(2026, 11, day, hour, minute).getTime();
const settings = settingsFromOptions({});

/** Session energy every 15 min at 2.64 kW from `from` to `to`. */
function energySeries(from: number, to: number, kw = 2.64): HistorySample[] {
	const samples: HistorySample[] = [];
	for (let t = from; t <= to; t += 15 * 60_000)
		samples.push({ t, state: ((kw * (t - from)) / 3.6e6).toFixed(2) });
	return samples;
}

// The real session: plugged in 15 Dec 18:59, charged overnight until 06:30.
const plug = at(15, 18, 59);
const done = at(16, 6, 30);
const transaction: HistorySample[] = [
	{ t: at(14, 12), state: 'unknown' },
	{ t: plug, state: '1797353946' }
];
const energy: HistorySample[] = [{ t: at(14, 12), state: 'unknown' }, ...energySeries(plug, done)];
const statusCharging: HistorySample[] = [{ t: plug, state: 'Charging' }];
const statusDone: HistorySample[] = [...statusCharging, { t: done + 60_000, state: 'Finishing' }];

describe('OCPP sessions', () => {
	it('parses the minimal history response of Home Assistant', () => {
		const parsed = parseHistoryResponse([
			[
				{
					entity_id: 'sensor.charger_energy_session',
					state: '0.16',
					last_changed: '2026-12-15T17:00:00+00:00'
				},
				{ state: '0.5', last_changed: '2026-12-15T17:10:00+00:00' }
			],
			[
				{
					entity_id: 'sensor.charger_transaction_id',
					state: '1797353946',
					last_changed: '2026-12-15T16:59:06+00:00'
				}
			]
		]);
		expect(parsed['sensor.charger_energy_session']).toEqual([
			{ t: Date.parse('2026-12-15T17:00:00Z'), state: '0.16' },
			{ t: Date.parse('2026-12-15T17:10:00Z'), state: '0.5' }
		]);
		expect(parsed['sensor.charger_transaction_id']).toHaveLength(1);
	});

	it('reconstructs energy and the exact day/night split', () => {
		const [session] = buildOcppSessions(transaction, energy, statusDone, DEFAULT_TARIFF, at(16, 8));
		const hours = (done - plug) / 3.6e6;
		expect(session.id).toBe('1797353946');
		expect(session.energyKwh).toBeCloseTo(2.64 * Math.floor((hours * 60) / 15) * 0.25, 1);
		// Night 22:00–06:00 = 8 h of ~11.5 h of charging.
		expect(session.nightKwh / session.energyKwh).toBeCloseTo(8 / 11.5, 1);
		expect(session.finished).toBe(true);
	});

	it('is not finished while the connector is charging', () => {
		const [running] = buildOcppSessions(
			transaction,
			energySeries(plug, at(15, 21)),
			statusCharging,
			DEFAULT_TARIFF,
			at(15, 21, 5)
		);
		expect(running.finished).toBe(false);
	});

	it('ignores plug-in blips and keeps sessions when HA history is trimmed', () => {
		const blip = buildOcppSessions(
			[{ t: plug, state: '1' }],
			[{ t: plug + 60_000, state: '0.02' }],
			undefined,
			DEFAULT_TARIFF,
			at(16, 8)
		);
		expect(blip).toEqual([]);

		const [full] = buildOcppSessions(transaction, energy, statusDone, DEFAULT_TARIFF, at(16, 8));
		const trimmed = { ...full, energyKwh: 3, nightKwh: 3 };
		expect(mergeOcppSessions([full], [trimmed])[0].energyKwh).toBe(full.energyKwh);
	});
});

describe('wallbox restarts during a charge', () => {
	// Transaction 1 from 18:59, the wallbox restarts at 20:00, transaction 2 continues until 23:00.
	const restart = at(15, 20);
	const tx: HistorySample[] = [
		{ t: plug, state: '1797353946' },
		{ t: restart + 2 * 60_000, state: '1797358000' }
	];
	const energySamples: HistorySample[] = [
		...energySeries(plug, restart),
		...energySeries(restart + 2 * 60_000, at(15, 23))
	];

	it('a transaction followed by another one is not finished yet', () => {
		const sessions = buildOcppSessions(
			tx,
			energySeries(plug, restart),
			[{ t: plug, state: 'Charging' }],
			DEFAULT_TARIFF,
			restart + 5 * 60_000
		);
		expect(sessions.every((session) => !session.finished)).toBe(true);
	});

	it('both transactions make one charge with one notification', () => {
		const status: HistorySample[] = [
			{ t: plug, state: 'Charging' },
			{ t: at(15, 23, 1), state: 'Finishing' }
		];
		const sessions = buildOcppSessions(tx, energySamples, status, DEFAULT_TARIFF, at(15, 23, 30));
		expect(sessions).toHaveLength(2);

		const analysis = analyze(EMPTY_HISTORY, settings, sessions);
		expect(analysis.charges).toHaveLength(1);
		expect(analysis.charges[0].gridKwh).toBeCloseTo(
			sessions[0].energyKwh + sessions[1].energyKwh,
			3
		);

		const state = { ...INITIAL_STATE, initialized: true };
		const result = computeNotifications(analysis, settings, state, at(15, 23, 30));
		expect(result.notifications).toHaveLength(1);
	});
});

describe('wallbox + car data', () => {
	const [session] = buildOcppSessions(transaction, energy, statusDone, DEFAULT_TARIFF, at(16, 8));

	it('a wallbox session without car data is a charge of its own', () => {
		const analysis = analyze(EMPTY_HISTORY, settings, [session]);
		expect(analysis.charges).toHaveLength(1);
		expect(analysis.charges[0]).toMatchObject({
			source: 'ocpp',
			gridSource: 'ocpp',
			gridEstimated: false
		});

		const sensors = computeSensors(analysis, settings, at(16, 8));
		const cost = sensors.find((s) => s.entityId === 'sensor.niro_spy_last_charge_cost')!;
		expect(cost.attributes.grid_source).toBe('ocpp');
		expect(cost.state).toBeCloseTo(
			session.nightKwh * DEFAULT_TARIFF.nightPrice +
				(session.energyKwh - session.nightKwh) * DEFAULT_TARIFF.dayPrice,
			2
		);
	});

	it('real grid kWh replace the estimate of a charge found in car data', async () => {
		let seq = 0;
		const snap = (createdAt: number, cec: number, soc: number): Snapshot => ({
			id: `abcdefg${seq++}-x`,
			kind: 'auto',
			createdAt,
			params: Object.fromEntries(
				Object.entries({
					odometerKm: 41081,
					cumulativeEnergyCharged: cec,
					cumulativeEnergyDischarged: 183.8,
					socBms: soc,
					socDisplay: soc
				}).map(([field, v]) => [field, { v, t: createdAt }])
			)
		});
		const history = parsePublicHistory(
			JSON.parse(
				JSON.stringify(
					await serializePublicHistory({
						snapshots: [snap(at(15, 18, 50), 211.9, 45), snap(at(16, 7), 239.4, 88)],
						sessions: []
					})
				)
			)
		);
		const analysis = analyze(history, settings, [session]);
		expect(analysis.charges).toHaveLength(1);
		const [charge] = analysis.charges;
		expect(charge.source).toBe('detected');
		expect(charge.gridSource).toBe('ocpp');
		expect(charge.gridKwh).toBe(session.energyKwh);
		expect(charge.efficiency).toBeCloseTo((239.4 - 211.9) / session.energyKwh, 3);
	});

	it('announces the wallbox session once, also when car data arrives later', async () => {
		let state = computeNotifications(
			analyze(EMPTY_HISTORY, settings, []),
			settings,
			INITIAL_STATE,
			at(15, 18)
		).state;

		let result = computeNotifications(
			analyze(EMPTY_HISTORY, settings, [session]),
			settings,
			state,
			at(16, 7)
		);
		expect(result.notifications).toHaveLength(1);
		expect(result.notifications[0].message).toContain('(счётчик зарядки)');
		state = result.state;

		// Later the phone uploads snapshots that detect the same charge.
		const snap = (createdAt: number, cec: number, soc: number): Snapshot => ({
			id: `abcdefh${createdAt % 1000}-y`,
			kind: 'auto',
			createdAt,
			params: Object.fromEntries(
				Object.entries({
					odometerKm: 41081,
					cumulativeEnergyCharged: cec,
					cumulativeEnergyDischarged: 183.8,
					socBms: soc,
					socDisplay: soc
				}).map(([field, v]) => [field, { v, t: createdAt }])
			)
		});
		const history = parsePublicHistory(
			JSON.parse(
				JSON.stringify(
					await serializePublicHistory({
						snapshots: [
							snap(at(15, 18, 50), 211.9, 45),
							snap(at(16, 7), 239.4, 88),
							snap(at(16, 9), 239.5, 87)
						],
						sessions: []
					})
				)
			)
		);
		result = computeNotifications(
			analyze(history, settings, [session]),
			settings,
			state,
			at(16, 9, 5)
		);
		expect(result.notifications).toEqual([]);
	});
});

describe('a power cut while charging (17–18 Dec)', () => {
	// Local times. Session 1 at 22:05, cut; session 2 at 22:52, cut at 23:03. HA came back
	// at 23:06, restored the old transaction id, restarted again at 23:09 — and the wallbox
	// started a new transaction meanwhile. HA never heard of it: no values for the night,
	// only the meter the add-on asked for at 10:47.
	const s = (t: number, state: string): HistorySample => ({ t, state });
	const tx = [
		s(at(17, 22, 5), '1797537929'),
		s(at(17, 22, 52), '1797540776'),
		s(at(17, 23, 6), 'unavailable'),
		s(at(17, 23, 7), '1797537929'),
		s(at(17, 23, 9), 'unavailable'),
		s(at(17, 23, 10), '1797537929')
	];
	const energy = [
		...energySeries(at(17, 22, 5), at(17, 22, 45), 2.5),
		s(at(17, 22, 52), '0'),
		s(at(17, 23, 2), '0.337'),
		s(at(17, 23, 6), 'unavailable'),
		// Restored from before the restart, not a new reading.
		s(at(17, 23, 7), '1.249'),
		s(at(17, 23, 9), 'unavailable'),
		s(at(17, 23, 10), '1.249')
	];
	const status = [
		s(at(17, 22, 5), 'Charging'),
		s(at(17, 23, 6), 'unavailable'),
		s(at(17, 23, 7), 'Finishing'),
		s(at(17, 23, 9), 'unavailable'),
		s(at(17, 23, 10), 'Finishing'),
		s(at(17, 23, 10), 'Charging')
	];
	const register = [
		s(at(17, 23, 7), '0.09'),
		s(at(17, 23, 8), '0.074'),
		s(at(17, 23, 9), 'unavailable'),
		s(at(17, 23, 10), '0.074'),
		s(at(18, 10, 47), '25.438')
	];
	const now = at(18, 10, 50);
	const known = buildOcppSessions(tx, energy, status, DEFAULT_TARIFF, now);

	it('a restored transaction id does not count its energy again', () => {
		const merged = mergeOcppSessions([], known);
		expect(merged.map((session) => session.id)).toEqual(['1797537929', '1797540776']);
		// 2.5 kW, readings every 15 min until 22:35.
		expect(merged[0].energyKwh).toBeCloseTo(1.25, 2);
		expect(known.filter((session) => session.id === '1797537929')).toHaveLength(1);
	});

	it('the night the wallbox charged unseen is rebuilt from its meter', () => {
		const [night] = buildRegisterSessions(register, status, known, DEFAULT_TARIFF, now);
		expect(night.id).toMatch(/^meter-/);
		expect(night.energyKwh).toBeCloseTo(25.438, 3);
		// 0.09 → 0.074 is a reset: the night starts with the second reading.
		expect(night.startAt).toBe(at(17, 23, 8));
		expect(night.endAt).toBe(at(18, 10, 47));
		// Spread over 23:10–10:47: night until 06:00, then day.
		const share = (6 * 60 + 50) / (11 * 60 + 37);
		expect(night.nightKwh / night.energyKwh).toBeCloseTo(share, 2);
		expect(night.finished).toBe(false);
	});

	it('joins the pieces of the evening into one charge', () => {
		const night = buildRegisterSessions(register, status, known, DEFAULT_TARIFF, now);
		const charges = groupOcppSessions(mergeOcppSessions([], [...known, ...night]));
		expect(charges).toHaveLength(1);
		expect(charges[0].energyKwh).toBeCloseTo(1.25 + 0.337 + 25.438, 2);
	});

	it('a session restored after a restart keeps its real times', () => {
		const real = {
			id: '1797353946',
			startAt: at(15, 18, 59),
			endAt: at(15, 21, 15),
			energyKwh: 5.761,
			nightKwh: 0,
			finished: true
		};
		const restored = buildOcppSessions(
			[s(at(17, 19, 36), '1797353946'), s(at(17, 22, 5), '1797537929')],
			[s(at(17, 19, 36), '5.761')],
			status,
			DEFAULT_TARIFF,
			now
		);
		expect(restored[0].startAt).toBe(at(17, 19, 36));
		expect(mergeOcppSessions([real], restored)[0]).toEqual(real);
	});

	it('the rebuilt night keeps growing on later runs (stopped at 25.438 on 18 Dec)', () => {
		const first = mergeOcppSessions(
			known,
			buildRegisterSessions(register, status, known, DEFAULT_TARIFF, now)
		);
		const later = [...register, s(at(18, 11, 0), '25.892'), s(at(18, 15, 25), '33.362')];
		// The earlier run's session is among the known ones; its start may be read differently.
		const shifted = first.map((session) =>
			session.id.startsWith('meter-') ? { ...session, startAt: session.startAt - 60_000 } : session
		);
		const fresh = buildRegisterSessions(later, status, shifted, DEFAULT_TARIFF, at(18, 15, 30));
		const merged = mergeOcppSessions(shifted, fresh);
		const meter = merged.filter((session) => session.id.startsWith('meter-'));
		expect(meter).toHaveLength(1);
		expect(meter[0].energyKwh).toBeCloseTo(33.362, 3);
		expect(meter[0].startAt).toBe(at(17, 23, 7));
	});

	it('meter readings during a known transaction are not counted twice', () => {
		const during = [s(at(17, 22, 20), '0.5'), s(at(17, 22, 40), '1.3')];
		expect(buildRegisterSessions(during, status, known, DEFAULT_TARIFF, now)).toEqual([]);
	});
});

describe('a meter reading repeated for days (520 kWh on 19 Dec)', () => {
	const s = (t: number, state: string): HistorySample => ({ t, state });
	const real = {
		id: 'meter-1797541599',
		startAt: at(17, 23, 6),
		endAt: at(18, 15, 25),
		energyKwh: 33.362,
		nightKwh: 14.976,
		finished: true
	};
	const status = [s(at(18, 15, 30), 'Available')];
	const phantom = (t: number) => ({
		...real,
		id: `meter-${Math.round(t / 1000)}`,
		startAt: t,
		endAt: t,
		nightKwh: 0
	});

	it('the value carried to the start of the history window is no charge, run after run', () => {
		let sessions = [real];
		for (let minute = 0; minute < 60; minute += 10) {
			const from = at(19, 10, minute);
			const register = [s(from, '33.362')];
			const now = from + 3 * 24 * 3.6e6;
			const fresh = buildRegisterSessions(register, status, sessions, DEFAULT_TARIFF, now, from);
			expect(fresh).toEqual([]);
			// Not even when no earlier session is known.
			expect(buildRegisterSessions(register, status, [], DEFAULT_TARIFF, now, from)).toEqual([]);
			sessions = mergeOcppSessions(sessions, fresh);
		}
		expect(sessions).toEqual([real]);
	});

	it('the value restored after a restart is no charge, the next real one still is', () => {
		const from = at(19, 14, 31);
		const register = [
			s(from, 'unavailable'),
			s(at(20, 17, 20), '33.362'),
			s(at(20, 17, 21), '0'),
			s(at(20, 18, 21), '2.5')
		];
		const fresh = buildRegisterSessions(
			register,
			status,
			[real],
			DEFAULT_TARIFF,
			at(22, 14, 31),
			from
		);
		expect(fresh.map((session) => session.energyKwh)).toEqual([2.5]);
	});

	it('phantoms already stored or in the Gist file are dropped, real sessions stay', () => {
		const single = { ...phantom(at(20, 17, 20)), id: 'meter-1', energyKwh: 0.237 };
		const stored = [real, phantom(at(19, 9, 50)), phantom(at(19, 10, 0)), single];
		expect(mergeOcppSessions(stored, [])).toEqual([real, single]);
		expect(parseChargerSessions(serializeChargerSessions(stored))).toEqual([real, single]);
	});
});

describe('the wallbox lost its connection while charging (20–21 Dec)', () => {
	// Local times. Evening transaction until the breaker tripped at 23:59, a new charge at 00:05
	// that HA saw only in the meter (transaction 0). At 01:03 the OCPP client of the wallbox hung:
	// it charged on until 11:38 (18.85 kWh in its app), unseen. Restarted at 13:00, it reported
	// PowerLoss without energy and started a new transaction.
	const s = (t: number, state: string): HistorySample => ({ t, state });
	const tx = [
		s(at(20, 21, 17), '1797794235'),
		s(at(20, 23, 59), '0'),
		s(at(21, 0, 4), 'unavailable'),
		s(at(21, 0, 5), '0'),
		s(at(21, 1, 3), 'unavailable'),
		s(at(21, 13, 0), '0'),
		s(at(21, 13, 1), '1797850811')
	];
	const energy = [
		...energySeries(at(20, 21, 17), at(20, 23, 47), 1.74),
		s(at(20, 23, 59), '4.362'),
		s(at(21, 0, 4), 'unavailable'),
		s(at(21, 0, 5), '4.362'),
		s(at(21, 1, 3), 'unavailable'),
		// Restored value of the evening, then the new transaction.
		s(at(21, 13, 0), '4.362'),
		s(at(21, 13, 1), '0'),
		...energySeries(at(21, 13, 1), at(21, 14, 31), 2.2).slice(1)
	];
	const status = [
		s(at(20, 21, 17), 'Charging'),
		s(at(20, 23, 59), 'unavailable'),
		s(at(20, 23, 59), 'Finishing'),
		s(at(21, 0, 4), 'unavailable'),
		s(at(21, 0, 5), 'Charging'),
		s(at(21, 1, 3), 'unavailable'),
		s(at(21, 13, 0), 'Preparing'),
		s(at(21, 13, 1), 'Charging')
	];
	const register = [
		s(at(21, 0, 5), '0.016'),
		s(at(21, 0, 41), '0.979'),
		s(at(21, 0, 51), '1.254'),
		s(at(21, 1, 1), '1.529'),
		s(at(21, 1, 3), 'unavailable'),
		// Restored after the restart, not a reading.
		s(at(21, 13, 0), '1.529')
	];
	const before = (t: number) => (sample: HistorySample) => sample.t <= t;
	const sessionsAt = (now: number) => {
		const known = buildOcppSessions(
			tx.filter(before(now)),
			energy.filter(before(now)),
			status.filter(before(now)),
			DEFAULT_TARIFF,
			now
		);
		const byMeter = buildRegisterSessions(
			register.filter(before(now)),
			status.filter(before(now)),
			known,
			DEFAULT_TARIFF,
			now
		);
		return mergeOcppSessions([], [...known, ...byMeter]);
	};
	const night = (sessions: ReturnType<typeof sessionsAt>) =>
		sessions.find((session) => session.id.startsWith('meter-'))!;

	it('finds the long outage in the middle of a charge, not the short blips', () => {
		expect(chargingOutages(status, at(21, 14))).toEqual([
			{ from: at(21, 1, 3), to: at(21, 13, 0) }
		]);
		expect(ongoingChargingOutage(status.filter(before(at(21, 2))), at(21, 2))).toBe(at(21, 1, 3));
		// Not yet worth an alarm, and over once the wallbox is back.
		expect(ongoingChargingOutage(status.filter(before(at(21, 1, 10))), at(21, 1, 10))).toBe(
			undefined
		);
		expect(ongoingChargingOutage(status, at(21, 14))).toBe(undefined);
	});

	it('does not close the charge while the wallbox is away (it was "finished" at 03:01)', () => {
		const session = night(sessionsAt(at(21, 3, 1)));
		expect(session.energyKwh).toBeCloseTo(1.529, 3);
		expect(session.connectionLost).toBe(true);
		expect(session.finished).toBe(false);
	});

	it('closes it, flagged, once the wallbox is back; the evening and the new day are intact', () => {
		const sessions = sessionsAt(at(21, 14, 35));
		expect(night(sessions)).toMatchObject({ connectionLost: true, finished: true });
		const evening = sessions.find((session) => session.id === '1797794235')!;
		expect(evening.connectionLost).toBeUndefined();
		expect(evening.energyKwh).toBeCloseTo(4.35, 1);
		const day = sessions.find((session) => session.id === '1797850811')!;
		expect(day.connectionLost).toBeUndefined();
		expect(day.energyKwh).toBeCloseTo(3.3, 1);
	});

	it('a stored session learns the flag on a later run and keeps it in the Gist file', () => {
		const stored = { ...night(sessionsAt(at(21, 14, 35))), finished: true };
		delete stored.connectionLost;
		const merged = mergeOcppSessions([stored], sessionsAt(at(21, 14, 35)));
		expect(night(merged).connectionLost).toBe(true);
		// A later history without the outage does not clear it.
		expect(night(mergeOcppSessions(merged, [stored])).connectionLost).toBe(true);
		const file = JSON.parse(JSON.stringify(serializeChargerSessions(merged)));
		expect(night(parseChargerSessions(file)).connectionLost).toBe(true);
	});

	const charge = (extra: Partial<ChargeEntry>): ChargeEntry =>
		({
			id: 'car',
			source: 'detected',
			startAt: at(20, 21, 18),
			endAt: at(21, 15, 0),
			gridKwh: 28,
			gridEstimated: true,
			gridSource: 'estimate',
			timeSource: 'snapshot_window',
			batteryKwh: 25,
			nightShare: 0.45,
			nightShareSource: 'time',
			...extra
		}) as ChargeEntry;

	it('one charge in car data takes all wallbox sessions inside it, and stays an estimate', () => {
		const sessions = sessionsAt(at(21, 14, 35));
		const result = applyOcppSessions([charge({})], sessions, DEFAULT_TARIFF);
		// No leftover wallbox-only charges counted twice.
		expect(result).toHaveLength(1);
		const [entry] = result;
		expect(entry.ocpp?.connectionLost).toBe(true);
		expect(entry.ocpp?.energyKwh).toBeCloseTo(4.35 + 1.529 + 3.3, 0);
		// The meter saw ~9 kWh of ~28: the estimate from the battery is the better figure.
		expect(entry.gridKwh).toBe(28);
		expect(entry.gridEstimated).toBe(true);
		expect(entry.gridSource).toBe('estimate');
	});

	it('the kWh typed in from the wallbox app win', () => {
		const sessions = sessionsAt(at(21, 14, 35));
		const [entry] = applyOcppSessions(
			[charge({ gridKwh: 27.1, gridEstimated: false, gridSource: 'charger_manual' })],
			sessions,
			DEFAULT_TARIFF
		);
		expect(entry.gridKwh).toBe(27.1);
		expect(entry.gridEstimated).toBe(false);
		expect(entry.gridSource).toBe('charger_manual');
	});

	it('without car data the cut-off charge is a lower bound, announced as such', () => {
		const sessions = sessionsAt(at(21, 14, 35)).filter(
			(session) => !session.id.startsWith('17978508')
		);
		const analysis = analyze(EMPTY_HISTORY, settings, sessions);
		const cut = analysis.charges.find((entry) => entry.ocpp?.connectionLost)!;
		expect(cut.gridEstimated).toBe(true);
		const { notifications } = computeNotifications(
			analysis,
			settings,
			{ ...INITIAL_STATE, initialized: true },
			at(21, 14, 40)
		);
		const message = notifications.find((n) => n.message.includes('теряла связь'));
		expect(message?.message).toContain('Введите кВт·ч');
	});

	it('warns once while the wallbox is away during a charge', () => {
		const analysis = analyze(EMPTY_HISTORY, settings, []);
		const state = { ...INITIAL_STATE, initialized: true };
		const first = computeNotifications(analysis, settings, state, at(21, 1, 20), at(21, 1, 3));
		expect(first.notifications.map((n) => n.id)).toEqual(['niro_spy_wallbox_away']);
		expect(first.notifications[0].message).toContain('01:03');
		const again = computeNotifications(
			analysis,
			settings,
			first.state,
			at(21, 1, 30),
			at(21, 1, 3)
		);
		expect(again.notifications).toEqual([]);
		const back = computeNotifications(analysis, settings, again.state, at(21, 13, 5));
		expect(back.state.wallboxAwayAlerted).toBeUndefined();
	});
});

describe('the car is full (SuspendedEV)', () => {
	const s = (t: number, state: string): HistorySample => ({ t, state });
	const start = at(21, 13, 1);
	const full = at(21, 16, 0);
	const tx = [s(start, '1797850811')];
	const energy = energySeries(start, full, 2.2);
	const suspended = [s(start, 'Charging'), s(full + 20_000, 'SuspendedEV')];

	it('the charge is over a minute after the car stopped taking current', () => {
		const soon = buildOcppSessions(tx, energy, suspended, DEFAULT_TARIFF, full + 50_000);
		expect(soon[0].finished).toBe(false);
		const later = buildOcppSessions(tx, energy, suspended, DEFAULT_TARIFF, full + 90_000);
		expect(later[0].finished).toBe(true);
	});

	it('a pause the car resumes from does not end the charge', () => {
		const resumed = [...suspended, s(full + 5 * 60_000, 'Charging')];
		const more = [...energy, s(full + 15 * 60_000, '6.8')];
		const [session] = buildOcppSessions(tx, more, resumed, DEFAULT_TARIFF, full + 16 * 60_000);
		expect(session.finished).toBe(false);
	});

	it('still suspended, but energy came in after it: not over yet', () => {
		const late = [...energy, s(full + 5 * 60_000, '6.9')];
		const [session] = buildOcppSessions(tx, late, suspended, DEFAULT_TARIFF, full + 6 * 60_000);
		expect(session.finished).toBe(false);
	});

	it('a plug-in where the car waits in SuspendedEV is no charge at all', () => {
		const waiting = buildOcppSessions(
			[s(start, '1797850812')],
			[s(start, '0'), s(start + 60_000, '0.01')],
			[s(start, 'SuspendedEV')],
			DEFAULT_TARIFF,
			start + 10 * 60_000
		);
		expect(waiting).toEqual([]);
	});
});

describe('live charging sensors', () => {
	it('publish the estimate, the state and the running session', () => {
		const running = {
			id: '1797850811',
			startAt: at(21, 13, 0),
			endAt: at(21, 14, 50),
			energyKwh: 4,
			nightKwh: 0,
			finished: false
		};
		const meter = { ...running, id: 'meter-1', finished: true, startAt: at(20, 1) };
		expect(liveSessionEnergy([meter, running], 4.1, 1.5)).toBe(4.1);
		expect(liveSessionEnergy([{ ...meter, finished: false }], 4.1, 1.5)).toBe(1.5);

		const sensors = computeLiveSensors(
			analyze(EMPTY_HISTORY, settings, [running]),
			[running],
			{ at: at(21, 14, 51), status: 'Charging', currentA: 9.76, powerKw: 2.24 },
			settings,
			at(21, 14, 51),
			4.1
		);
		const byKey = Object.fromEntries(sensors.map((s) => [s.entityId.slice(16), s]));
		expect(byKey.charging_state.state).toBe('Заряжает');
		expect(byKey.charging_state.attributes.current_a).toBe(9.8);
		expect(byKey.charging_session_energy.state).toBe(4.1);
		expect(byKey.charging_session_duration.state).toBe(111);
		// No snapshot published yet: no estimate and no time to full.
		expect(byKey.estimated_soc.state).toBe('unknown');
		expect(byKey.charging_full_at.state).toBe('unknown');
	});
});
