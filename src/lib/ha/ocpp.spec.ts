import { describe, expect, it } from 'vitest';
import { serializePublicHistory } from '$lib/analytics/public-history';
import type { Snapshot } from '$lib/analytics/snapshot';
import { DEFAULT_TARIFF } from '$lib/analytics/tariff';
import {
	analyze,
	computeNotifications,
	computeSensors,
	EMPTY_HISTORY,
	INITIAL_STATE,
	parsePublicHistory,
	settingsFromOptions
} from './ha-core';
import {
	buildOcppSessions,
	buildRegisterSessions,
	groupOcppSessions,
	mergeOcppSessions,
	parseHistoryResponse,
	type HistorySample
} from './ocpp';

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
