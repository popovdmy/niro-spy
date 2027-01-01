import { describe, expect, it } from 'vitest';
import { serializePublicHistory } from '$lib/analytics/public-history';
import type { TestSession } from '$lib/analytics/sessions';
import type { Snapshot } from '$lib/analytics/snapshot';
import {
	analyze,
	computeNotifications,
	computeRainNotification,
	computeRainSensor,
	computeSensors,
	INITIAL_STATE,
	markRainDuringCharge,
	parsePublicHistory,
	settingsFromOptions,
	type SensorState
} from './ha-core';

let seq = 0;
const at = (day: number, hour: number, minute = 0) =>
	new Date(2026, 11, day, hour, minute).getTime();
const snap = (
	createdAt: number,
	values: Record<string, number>,
	kind: Snapshot['kind'] = 'auto'
): Snapshot => ({
	id: `abcdefg${String(seq++).padStart(2, '0')}-x`,
	kind,
	createdAt,
	params: Object.fromEntries(
		Object.entries(values).map(([field, v]) => [field, { v, t: createdAt }])
	)
});
const car = (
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
	socDisplay: Math.min(100, Math.round(soc * 1.06)),
	soh: 100,
	auxBatterySoc: 71,
	auxBatteryVoltage: 14.7,
	batteryMaxTemp: 2,
	batteryMinTemp: 1,
	batteryMaxCellVoltage: 4.12,
	batteryMinCellVoltage: 4.1,
	batteryMinCellVoltageNo: 37,
	...extra
});

/** The real 7–8 Dec charge: test session with the charger counter. */
const start = snap(at(7, 20, 53), car(40859, 127.0, 121.9, 18), 'chargingStart');
const end = snap(at(8, 22, 6), car(40859, 180.4, 121.9, 93.5), 'auto');
const session: TestSession = {
	id: 'abcdefgh-zz',
	kind: 'charging',
	source: 'test',
	start,
	end,
	gridKwhStart: 0.74,
	gridKwhEnd: 59.1,
	chargeEndedAt: at(8, 21, 0)
};

const settings = settingsFromOptions({});
const byId = (sensors: SensorState[], key: string) =>
	sensors.find((sensor) => sensor.entityId === `sensor.niro_spy_${key}`)!;

async function publish(snapshots: Snapshot[], sessions: TestSession[]) {
	// Round-trip through JSON exactly like the add-on reads history.json from GitHub.
	return parsePublicHistory(
		JSON.parse(JSON.stringify(await serializePublicHistory({ snapshots, sessions })))
	);
}

describe('ha-core', () => {
	it('rejects foreign JSON', () => {
		expect(() => parsePublicHistory({ format: 'something' })).toThrow(/Неизвестный формат/);
	});

	it('builds state, last charge and month sensors from the published history', async () => {
		const history = await publish([start, end], [session]);
		const sensors = computeSensors(analyze(history, settings), settings, at(9, 10));

		expect(byId(sensors, 'soc').state).toBe(99);
		expect(byId(sensors, 'soc').attributes).toMatchObject({
			device_class: 'battery',
			unit_of_measurement: '%'
		});
		expect(byId(sensors, 'odometer').state).toBe(40859);
		expect(byId(sensors, 'cell_spread').state).toBe(20);
		expect(byId(sensors, 'energy_charged_total').attributes.state_class).toBe('total_increasing');

		expect(byId(sensors, 'last_charge_battery_energy').state).toBe(53.4);
		expect(byId(sensors, 'last_charge_grid_energy').state).toBe(58.36);
		expect(byId(sensors, 'last_charge_efficiency').state).toBe(91.5);
		expect(byId(sensors, 'last_charge_cost').state).toBeCloseTo(7.8, 1);
		expect(byId(sensors, 'last_charge_cost').attributes.unit_of_measurement).toBe('€');

		expect(byId(sensors, 'month_cost').state).toBeCloseTo(7.8, 1);
		expect(byId(sensors, 'month_grid_energy').state).toBe(58.4);
		expect(byId(sensors, 'month_savings').state).toBeGreaterThan(0);
		// Every entity id is unique and valid.
		const ids = sensors.map((sensor) => sensor.entityId);
		expect(new Set(ids).size).toBe(ids.length);
		for (const id of ids) expect(id).toMatch(/^sensor\.niro_spy_[a-z0-9_]+$/);
	});

	it('uses tariff options from the add-on', async () => {
		const history = await publish([start, end], [session]);
		const nightOnly = settingsFromOptions({ day_price: 0.1, night_price: 0.1, currency: 'лв' });
		const sensors = computeSensors(analyze(history, nightOnly), nightOnly, at(9, 10));
		expect(byId(sensors, 'last_charge_cost').state).toBeCloseTo(5.84, 2);
		expect(byId(sensors, 'last_charge_cost').attributes.unit_of_measurement).toBe('лв');
	});

	it('announces only charges that finish after the first run', async () => {
		const before = await publish([start], []);
		const first = computeNotifications(
			analyze(before, settings),
			settings,
			INITIAL_STATE,
			at(7, 21)
		);
		expect(first.notifications).toEqual([]);
		expect(first.state.initialized).toBe(true);

		const after = await publish([start, end], [session]);
		const second = computeNotifications(
			analyze(after, settings),
			settings,
			first.state,
			at(8, 22, 10)
		);
		expect(second.notifications).toHaveLength(1);
		expect(second.notifications[0].title).toMatch(/зарядка завершена — 7,8\d €/);
		expect(second.notifications[0].message).toContain('КПД: 91,5 %');

		const third = computeNotifications(
			analyze(after, settings),
			settings,
			second.state,
			at(8, 22, 20)
		);
		expect(third.notifications).toEqual([]);
	});

	it('does not announce history on the first run', async () => {
		const history = await publish([start, end], [session]);
		const result = computeNotifications(
			analyze(history, settings),
			settings,
			INITIAL_STATE,
			at(8, 22, 10)
		);
		expect(result.notifications).toEqual([]);
		expect(result.state.seenCharges).toHaveLength(1);
	});

	it('detected charge is announced once, not again after it is confirmed', async () => {
		const parked = snap(at(10, 21), car(40900, 181, 130, 40));
		const charging = snap(at(11, 2), car(40900, 195, 130.1, 62, { isBatteryCharging: 1 }));
		const charged = snap(at(11, 7), car(40900, 210, 130.2, 85, { isBatteryCharging: 0 }));
		const drove = snap(at(11, 9), car(40920, 211, 134, 79));

		let state = computeNotifications(
			analyze(await publish([parked], []), settings),
			settings,
			INITIAL_STATE,
			at(10, 21)
		).state;

		// Still charging at the last snapshot: not finished yet.
		let result = computeNotifications(
			analyze(await publish([parked, charging], []), settings),
			settings,
			state,
			at(11, 2, 5)
		);
		expect(result.notifications).toEqual([]);

		result = computeNotifications(
			analyze(await publish([parked, charging, charged, drove], []), settings),
			settings,
			result.state,
			at(11, 9, 5)
		);
		expect(result.notifications).toHaveLength(1);
		expect(result.notifications[0].message).toContain('(оценка)');
		state = result.state;

		const confirmed: TestSession = {
			id: 'abcdefgk-c1',
			kind: 'charging',
			source: 'auto',
			start: parked,
			end: charged,
			gridKwh: 32
		};
		result = computeNotifications(
			analyze(await publish([parked, charging, charged, drove], [confirmed]), settings),
			settings,
			state,
			at(11, 10)
		);
		expect(result.notifications).toEqual([]);
	});

	it('a wallbox charge that grew after it was announced is announced again (18 Dec)', async () => {
		const history = await publish([snap(at(17, 22), car(41100, 240, 150, 16))], []);
		const piece = (id: string, from: number, to: number, kwh: number) => ({
			id,
			startAt: from,
			endAt: to,
			energyKwh: kwh,
			nightKwh: kwh,
			finished: true
		});
		const evening = [
			piece('1797537929', at(17, 22, 5), at(17, 22, 45), 1.663),
			piece('1797540776', at(17, 22, 52), at(17, 23, 2), 0.337)
		];
		const first = computeNotifications(
			analyze(history, settings, evening),
			settings,
			{ ...INITIAL_STATE, initialized: true },
			at(18, 0)
		);
		expect(first.notifications).toHaveLength(1);

		// The night is found later from the meter and joins the same charge.
		const night = {
			...piece('meter-1797541599', at(17, 23, 6), at(18, 15, 25), 33.362),
			nightKwh: 15
		};
		const grown = analyze(history, settings, [...evening, night]);
		const second = computeNotifications(grown, settings, first.state, at(18, 17, 30));
		expect(second.notifications).toHaveLength(1);
		expect(second.notifications[0].id).toBe(first.notifications[0].id);
		expect(second.notifications[0].title).toContain('4,39');

		expect(
			computeNotifications(grown, settings, second.state, at(18, 17, 40)).notifications
		).toEqual([]);
	});

	it('12 V and stale data alerts fire once and re-arm', async () => {
		const low = snap(at(12, 8), car(41000, 220, 140, 60, { auxBatterySoc: 44 }));
		const history = await publish([low], []);
		const analysis = analyze(history, settings);

		let result = computeNotifications(
			analysis,
			settings,
			{ ...INITIAL_STATE, initialized: true },
			at(12, 9)
		);
		expect(result.notifications.map((n) => n.id)).toEqual(['niro_spy_aux_battery']);
		result = computeNotifications(analysis, settings, result.state, at(12, 10));
		expect(result.notifications).toEqual([]);

		// Two days later without data: stale alert once.
		result = computeNotifications(analysis, settings, result.state, at(14, 9));
		expect(result.notifications.map((n) => n.id)).toEqual(['niro_spy_stale']);
		result = computeNotifications(analysis, settings, result.state, at(14, 12));
		expect(result.notifications).toEqual([]);

		// New, healthy data re-arms both.
		const ok = snap(at(14, 13), car(41010, 221, 141, 58, { auxBatterySoc: 72 }));
		result = computeNotifications(
			analyze(await publish([low, ok], []), settings),
			settings,
			result.state,
			at(14, 13, 5)
		);
		expect(result.state).toMatchObject({ auxAlerted: false, staleAlerted: false });
	});
});

describe('rain while charging', () => {
	const from = at(20, 18);
	const rain = { from, until: at(20, 21), mm: 3 };

	it('warns once per charge, again after the cable was out', () => {
		const first = computeRainNotification(rain, 'Charging', INITIAL_STATE, at(20, 19));
		expect(first.notifications).toHaveLength(1);
		expect(first.notifications[0].title).toBe('Niro: дождь, а машина на зарядке');
		expect(first.notifications[0].message).toContain('до 21:00');

		const longer = { ...rain, until: at(20, 23) };
		const second = computeRainNotification(longer, 'Charging', first.state, at(20, 20));
		expect(second.notifications).toHaveLength(0);
		const away = computeRainNotification(longer, 'unavailable', second.state, at(20, 20));
		expect(
			computeRainNotification(longer, 'Charging', away.state, at(20, 20)).notifications
		).toEqual([]);

		const unplugged = computeRainNotification(longer, 'Available', second.state, at(20, 21));
		expect(
			computeRainNotification(longer, 'Preparing', unplugged.state, at(20, 22)).notifications
		).toHaveLength(1);
	});

	it('says nothing when dry, unplugged or the rain is far', () => {
		const count = (r: typeof rain | undefined, status: string, now: number) =>
			computeRainNotification(r, status, INITIAL_STATE, now).notifications.length;
		expect(count(undefined, 'Charging', at(20, 19))).toBe(0);
		expect(count(rain, 'Available', at(20, 19))).toBe(0);
		expect(count(rain, 'Charging', at(20, 15))).toBe(0);
		expect(count(rain, 'Charging', at(20, 16, 30))).toBe(1);
		expect(count(rain, 'Charging', at(20, 21))).toBe(0);
	});

	it('far rain: an early notice at once, a reminder when it is close', () => {
		const far = { from: at(21, 12), until: at(21, 14), duringCharge: true };
		const first = computeRainNotification(far, 'Charging', INITIAL_STATE, at(20, 21));
		expect(first.notifications[0].title).toBe('Niro: дождь до конца зарядки — завтра 12:00');
		const later = computeRainNotification(far, 'Charging', first.state, at(21, 1));
		expect(later.notifications).toHaveLength(0);
		const close = computeRainNotification(far, 'Charging', later.state, at(21, 10));
		expect(close.notifications[0].title).toContain('скоро дождь (12:00)');
		const during = computeRainNotification(far, 'Charging', close.state, at(21, 12, 30));
		expect(during.notifications).toHaveLength(0);
	});

	it('looks at the rain until the battery is full', async () => {
		const now = at(20, 21);
		const settings = settingsFromOptions({});
		// 50 % at 21:00 with 2 kW: about 18 hours to a full battery.
		const history = {
			...parsePublicHistory(await serializePublicHistory({ snapshots: [], sessions: [] })),
			snapshots: [snap(at(20, 20), car(41000, 100, 90, 50))]
		};
		const session = {
			id: '1',
			startAt: at(20, 20, 30),
			endAt: now,
			energyKwh: 1,
			nightKwh: 0,
			finished: false
		};
		const during = (hoursAhead: number, status: string, powerKw = 2) => {
			const starts = now + hoursAhead * 3.6e6;
			return Boolean(
				markRainDuringCharge(
					{ from: starts, until: starts + 3.6e6 },
					analyze(history, settings, [session]),
					[session],
					{ at: now, status, powerKw },
					settings,
					now
				)?.duringCharge
			);
		};
		expect(during(15, 'Charging')).toBe(true);
		expect(during(30, 'Charging')).toBe(false);
		expect(during(15, 'Charging', 0)).toBe(false);
		expect(during(15, 'SuspendedEVSE', 0)).toBe(true);
		expect(during(15, 'SuspendedEV', 0)).toBe(false);
		expect(during(1, 'Available', 0)).toBe(false);
	});

	it('has a sensor', () => {
		expect(computeRainSensor(rain, at(20, 19))).toMatchObject({
			entityId: 'sensor.niro_spy_rain',
			state: 'Идёт дождь',
			attributes: { phase: 'now', precipitation_mm: 3 }
		});
		expect(computeRainSensor(undefined, at(20, 19)).state).toBe('Сухо');
	});
});
