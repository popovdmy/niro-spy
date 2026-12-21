import { describe, expect, it } from 'vitest';
import { chargingNow, chargingState, estimateSoc } from './live-charge';
import type { Snapshot } from './snapshot';
import { DEFAULT_TARIFF } from './tariff';
import type { OcppSession } from './wallbox';

const at = (day: number, hour: number, minute = 0) =>
	new Date(2026, 11, day, hour, minute).getTime();

const snapshot = (createdAt: number, soc: number): Snapshot => ({
	id: `s${createdAt}`,
	kind: 'auto',
	createdAt,
	params: { socDisplay: { v: soc, t: createdAt } }
});

// 20–21 Dec: snapshot at 21:18 with 64 %, then the evening, the night the wallbox charged unseen
// after 01:03 (back at 13:00), and the day session still running.
const evening: OcppSession = {
	id: '1797794235',
	startAt: at(20, 21, 17),
	endAt: at(20, 23, 58),
	energyKwh: 4.362,
	nightKwh: 3.191,
	finished: true
};
const night: OcppSession = {
	id: 'meter-1797803996',
	startAt: at(20, 23, 59),
	endAt: at(21, 1, 1),
	energyKwh: 1.529,
	nightKwh: 1.513,
	finished: true,
	connectionLost: true,
	connectionLostUntil: at(21, 13, 0)
};
const day: OcppSession = {
	id: '1797850811',
	startAt: at(21, 13, 0),
	endAt: at(21, 14, 50),
	energyKwh: 4.0,
	nightKwh: 0,
	finished: false
};
const sessions = [evening, night, day];
const snapshots = [snapshot(at(20, 21, 18), 64), snapshot(at(20, 17, 9), 80)];

describe('estimated state of charge', () => {
	it('is the last snapshot plus the wallbox energy after it', () => {
		const estimate = estimateSoc(snapshots, [evening], 0.9, 64, at(20, 23, 59))!;
		expect(estimate.baseSoc).toBe(64);
		expect(estimate.baseAt).toBe(at(20, 21, 18));
		// One minute of the evening was before the snapshot.
		expect(estimate.gridKwh).toBeCloseTo(4.362 * (160 / 161), 2);
		expect(estimate.soc).toBeCloseTo(64 + (estimate.gridKwh * 0.9 * 100) / 64, 2);
		expect(estimate.rough).toBe(false);
	});

	it('fills the night the wallbox charged unseen at its last power, and says it is rough', () => {
		const estimate = estimateSoc(snapshots, sessions, 0.8, 64, at(21, 14, 50))!;
		// 1.529 kWh in 62 min ≈ 1.48 kW, continued until 13:00: ≈ 19.3 kWh (Rheidon+: 18.85).
		const nightKwh = estimate.gridKwh - 4.362 * (160 / 161) - 4.0;
		expect(nightKwh).toBeGreaterThan(18);
		expect(nightKwh).toBeLessThan(20);
		expect(estimate.rough).toBe(true);
		expect(estimate.soc).toBeGreaterThan(95);
		expect(estimate.soc).toBeLessThanOrEqual(100);
	});

	it('takes a fresher live reading of the running session, never a stale one', () => {
		const stored = estimateSoc(snapshots, [day], 0.9, 64, at(21, 14, 55))!;
		const fresh = estimateSoc(snapshots, [day], 0.9, 64, at(21, 14, 55), 4.2)!;
		expect(fresh.gridKwh).toBeCloseTo(stored.gridKwh + 0.2, 3);
		// 4.362 restored from the evening session would be a jump: ignored.
		const stale = estimateSoc(snapshots, [day], 0.9, 64, at(21, 14, 55), 9)!;
		expect(stale.gridKwh).toBeCloseTo(stored.gridKwh, 3);
	});

	it('without a snapshot with SOC there is nothing to estimate', () => {
		expect(estimateSoc([], sessions, 0.9, 64)).toBeUndefined();
	});
});

describe('the charge going on now', () => {
	it('has live current and power, time, energy and cost so far, and when it is full', () => {
		const now = at(21, 14, 50);
		const estimate = estimateSoc([snapshot(at(21, 13, 0), 70)], [day], 0.9, 64, now)!;
		const charging = chargingNow(
			[evening, day],
			{ at: now, status: 'Charging', currentA: 9.76, powerKw: 2.24 },
			estimate,
			DEFAULT_TARIFF,
			64,
			now
		)!;
		expect(charging.state).toBe('charging');
		expect(charging.session.id).toBe('1797850811');
		expect(charging.durationMs).toBe(110 * 60_000);
		expect(charging.gridKwh).toBe(4);
		expect(charging.cost).toBeCloseTo(4 * DEFAULT_TARIFF.dayPrice, 5);
		expect(charging.currentA).toBe(9.76);
		// 70 % + 3.6 kWh → ~75.6 %; to 80 %: 2.8 kWh in the battery at 2.24 kW × 0.9.
		const hoursTo80 = (((80 - estimate.soc) / 100) * 64) / (2.24 * 0.9);
		expect(charging.at80).toBeCloseTo(now + hoursTo80 * 3.6e6, -3);
		expect(charging.at100!).toBeGreaterThan(charging.at80!);
	});

	it('nothing is going on without a running session or a known status', () => {
		expect(
			chargingNow([evening], { at: 0, status: 'Charging' }, undefined, DEFAULT_TARIFF, 64)
		).toBeUndefined();
		expect(chargingNow([day], undefined, undefined, DEFAULT_TARIFF, 64)).toBeUndefined();
	});

	it('the car full or paused gives no time to full', () => {
		const now = at(21, 16);
		const charging = chargingNow(
			[day],
			{ at: now, status: 'SuspendedEV', currentA: 0, powerKw: 0 },
			estimateSoc(snapshots, [day], 0.9, 64, now),
			DEFAULT_TARIFF,
			64,
			now
		)!;
		expect(charging.state).toBe('carPaused');
		expect(charging.at100).toBeUndefined();
		expect(chargingState('SuspendedEVSE')).toBe('wallboxPaused');
		expect(chargingState('unavailable')).toBe('offline');
	});
});
