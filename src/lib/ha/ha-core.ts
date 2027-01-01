/**
 * Home Assistant add-on core: turns the published vehicle history into sensor states
 * and notifications, using exactly the same analytics as the app.
 *
 * Bundled into `ha-addon/niro_spy/niro-core.mjs` by `npm run build:ha-addon`.
 */
import { readHistory, type History } from '$lib/analytics/history';
import { PUBLIC_FORMAT } from '$lib/analytics/public-history';
import { getCellStats, type Snapshot } from '$lib/analytics/snapshot';
import {
	buildChargeEntries,
	measuredEfficiency,
	monthKey,
	periodStats,
	type ChargeEntry,
	type StatsSettings,
	type TripEntry
} from '$lib/analytics/stats';
import { buildSegments } from '$lib/analytics/timeline';
import { DEFAULT_TARIFF, type TariffConfig } from '$lib/analytics/tariff';
import {
	chargingNow,
	estimateSoc,
	runningSession,
	type ChargingState
} from '$lib/analytics/live-charge';
import { RAIN_SOON_MS, rainPhase, type Rain } from '$lib/analytics/rain';
import {
	ACTIVE_STATUSES,
	applyOcppSessions,
	chargesBetweenSnapshots,
	tripsWithCharges,
	type ChargerLive,
	type HaCharge,
	type OcppSession
} from './ocpp';

export * from './ocpp';
export { chargingNow, estimateSoc, runningSession } from '$lib/analytics/live-charge';

export { findRain, rainPhase } from '$lib/analytics/rain';

export { PUBLIC_FORMAT };

/** Options of the add-on (`/data/options.json`), snake_case as in Home Assistant. */
export type AddonOptions = {
	history_url?: string;
	poll_minutes?: number;
	notify_service?: string;
	day_price?: number;
	night_price?: number;
	currency?: string;
	winter_night_start?: number;
	winter_night_end?: number;
	summer_night_start?: number;
	summer_night_end?: number;
	nominal_capacity_kwh?: number;
	default_efficiency_pct?: number;
	aux_battery_alert_pct?: number;
	stale_hours?: number;
	notify_charges?: boolean;
};

export const DEFAULT_HISTORY_URL =
	'https://raw.githubusercontent.com/popovdmy/niro-spy/vehicle-history/history.json';

export type CoreSettings = StatsSettings & {
	auxBatteryAlertPct: number;
	staleHours: number;
	notifyCharges: boolean;
};

const num = (value: unknown, fallback: number) =>
	typeof value === 'number' && Number.isFinite(value) ? value : fallback;

export function settingsFromOptions(options: AddonOptions): CoreSettings {
	const tariff: TariffConfig = {
		...DEFAULT_TARIFF,
		dayPrice: num(options.day_price, DEFAULT_TARIFF.dayPrice),
		nightPrice: num(options.night_price, DEFAULT_TARIFF.nightPrice),
		currency: options.currency?.trim() || DEFAULT_TARIFF.currency,
		winterNightStartHour: num(options.winter_night_start, DEFAULT_TARIFF.winterNightStartHour),
		winterNightEndHour: num(options.winter_night_end, DEFAULT_TARIFF.winterNightEndHour),
		summerNightStartHour: num(options.summer_night_start, DEFAULT_TARIFF.summerNightStartHour),
		summerNightEndHour: num(options.summer_night_end, DEFAULT_TARIFF.summerNightEndHour)
	};
	return {
		tariff,
		nominalCapacityKwh: num(options.nominal_capacity_kwh, 64),
		defaultChargingEfficiency: num(options.default_efficiency_pct, 90) / 100,
		auxBatteryAlertPct: num(options.aux_battery_alert_pct, 50),
		staleHours: num(options.stale_hours, 48),
		notifyCharges: options.notify_charges ?? true
	};
}

/** Parses and validates the published `history.json`. */
export function parsePublicHistory(data: unknown): History {
	const format = (data as { format?: unknown })?.format;
	if (format !== PUBLIC_FORMAT)
		throw new Error(`Неизвестный формат истории: ${String(format)} (ожидался ${PUBLIC_FORMAT}).`);
	return readHistory(data);
}

/* ------------------------------------------------------------------ */
/* Sensors                                                             */
/* ------------------------------------------------------------------ */

export type SensorState = {
	entityId: string;
	state: string | number;
	attributes: Record<string, unknown>;
};

const ENTITY_PREFIX = 'niro_spy_';
const DEVICE = 'Niro Spy';
const iso = (ms?: number) => (ms === undefined ? undefined : new Date(ms).toISOString());
const round = (value: number | undefined, digits: number) =>
	value === undefined || !Number.isFinite(value) ? undefined : +value.toFixed(digits);

/** Latest value of a field across all snapshots (compact snapshots don't have every field). */
function latest(snapshots: Snapshot[], field: string) {
	let best: { v: number; t: number } | undefined;
	for (const snapshot of snapshots) {
		const param = snapshot.params[field];
		if (param && (!best || param.t > best.t)) best = param;
	}
	return best;
}

type SensorSpec = {
	key: string;
	name: string;
	value: number | string | undefined;
	unit?: string;
	deviceClass?: string;
	stateClass?: 'measurement' | 'total' | 'total_increasing';
	icon?: string;
	attributes?: Record<string, unknown>;
};

function sensor(spec: SensorSpec): SensorState {
	const attributes: Record<string, unknown> = {
		friendly_name: `${DEVICE} ${spec.name}`,
		...(spec.unit ? { unit_of_measurement: spec.unit } : {}),
		...(spec.deviceClass ? { device_class: spec.deviceClass } : {}),
		...(spec.stateClass ? { state_class: spec.stateClass } : {}),
		...(spec.icon ? { icon: spec.icon } : {}),
		...Object.fromEntries(
			Object.entries(spec.attributes ?? {}).filter(([, value]) => value !== undefined)
		)
	};
	return {
		entityId: `sensor.${ENTITY_PREFIX}${spec.key}`,
		state: spec.value ?? 'unknown',
		attributes
	};
}

export type Analysis = {
	history: History;
	/** Charges from car data, completed with wallbox (OCPP) sessions when available. */
	charges: HaCharge[];
	/** Trips recovered from intervals that also held a home charge. */
	estimatedTrips: TripEntry[];
	latestSnapshot?: Snapshot;
};

export const EMPTY_HISTORY: History = { snapshots: [], sessions: [] };

export function analyze(
	history: History,
	settings: CoreSettings,
	ocppSessions: OcppSession[] = []
): Analysis {
	const segments = buildSegments(history.snapshots);
	const charges = applyOcppSessions(
		buildChargeEntries(history.sessions, segments, history.snapshots, settings),
		ocppSessions,
		settings.tariff
	);
	const latestSnapshot = history.snapshots.reduce<Snapshot | undefined>(
		(best, snapshot) => (!best || snapshot.createdAt > best.createdAt ? snapshot : best),
		undefined
	);
	const estimatedTrips = tripsWithCharges(
		segments,
		chargesBetweenSnapshots(
			charges,
			measuredEfficiency(charges) ?? settings.defaultChargingEfficiency
		)
	);
	return { history, charges, estimatedTrips, latestSnapshot };
}

/**
 * Charges whose end is known: the wallbox session is over, or for car data alone —
 * followed by later data, or BMS reported it stopped.
 */
export function finishedCharges(analysis: Analysis) {
	const lastAt = analysis.latestSnapshot?.createdAt ?? 0;
	return analysis.charges.filter((charge) =>
		charge.ocpp
			? charge.ocpp.finished
			: charge.source !== 'detected' ||
				charge.endAt < lastAt ||
				charge.bmsChargingAtLastSnapshot === false
	);
}

export function computeSensors(
	analysis: Analysis,
	settings: CoreSettings,
	now = Date.now()
): SensorState[] {
	const { history } = analysis;
	const snapshots = history.snapshots;
	const value = (field: string) => latest(snapshots, field);
	const measured = (field: string) => ({ measured_at: iso(value(field)?.t) });
	const cur = settings.tariff.currency;

	// Cell spread: from the latest snapshot with all cell voltages, else max − min fields.
	const withCells = [...snapshots]
		.sort((a, b) => b.createdAt - a.createdAt)
		.find((snapshot) => getCellStats(snapshot));
	const cells = withCells ? getCellStats(withCells) : undefined;
	const maxCell = value('batteryMaxCellVoltage');
	const minCell = value('batteryMinCellVoltage');
	const spreadMv =
		cells?.spreadMv ??
		(maxCell && minCell ? Math.round((maxCell.v - minCell.v) * 1000) : undefined);

	const chargingFlag = value('isBatteryCharging');
	const chargingFresh = chargingFlag && now - chargingFlag.t < 30 * 60_000;

	const sensors: SensorState[] = [
		sensor({
			key: 'soc',
			name: 'Заряд батареи',
			value: round(value('socDisplay')?.v, 0),
			unit: '%',
			deviceClass: 'battery',
			stateClass: 'measurement',
			attributes: { ...measured('socDisplay'), soc_bms: round(value('socBms')?.v, 1) }
		}),
		sensor({
			key: 'soc_bms',
			name: 'SOC BMS',
			value: round(value('socBms')?.v, 1),
			unit: '%',
			stateClass: 'measurement',
			icon: 'mdi:battery-high',
			attributes: measured('socBms')
		}),
		sensor({
			key: 'soh',
			name: 'Здоровье батареи (SOH)',
			value: round(value('soh')?.v, 1),
			unit: '%',
			stateClass: 'measurement',
			icon: 'mdi:battery-heart-variant',
			attributes: measured('soh')
		}),
		sensor({
			key: 'odometer',
			name: 'Пробег',
			value: round(value('odometerKm')?.v, 0),
			unit: 'km',
			deviceClass: 'distance',
			stateClass: 'total_increasing',
			icon: 'mdi:counter',
			attributes: measured('odometerKm')
		}),
		sensor({
			key: 'aux_battery_soc',
			name: 'АКБ 12 В заряд',
			value: round(value('auxBatterySoc')?.v, 0),
			unit: '%',
			deviceClass: 'battery',
			stateClass: 'measurement',
			attributes: measured('auxBatterySoc')
		}),
		sensor({
			key: 'aux_battery_voltage',
			name: 'АКБ 12 В напряжение',
			value: round(value('auxBatteryVoltage')?.v, 2),
			unit: 'V',
			deviceClass: 'voltage',
			stateClass: 'measurement',
			attributes: measured('auxBatteryVoltage')
		}),
		sensor({
			key: 'battery_temp_max',
			name: 'Температура батареи макс.',
			value: round(value('batteryMaxTemp')?.v, 1),
			unit: '°C',
			deviceClass: 'temperature',
			stateClass: 'measurement',
			attributes: measured('batteryMaxTemp')
		}),
		sensor({
			key: 'battery_temp_min',
			name: 'Температура батареи мин.',
			value: round(value('batteryMinTemp')?.v, 1),
			unit: '°C',
			deviceClass: 'temperature',
			stateClass: 'measurement',
			attributes: measured('batteryMinTemp')
		}),
		sensor({
			key: 'cell_spread',
			name: 'Разброс ячеек',
			value: spreadMv,
			unit: 'mV',
			stateClass: 'measurement',
			icon: 'mdi:align-vertical-distribute',
			attributes: {
				min_cell: cells?.min.no ?? value('batteryMinCellVoltageNo')?.v,
				max_cell: cells?.max.no ?? value('batteryMaxCellVoltageNo')?.v,
				measured_at: iso(withCells?.createdAt ?? maxCell?.t)
			}
		}),
		sensor({
			key: 'energy_charged_total',
			name: 'Заряжено всего (BMS)',
			value: round(value('cumulativeEnergyCharged')?.v, 1),
			unit: 'kWh',
			deviceClass: 'energy',
			stateClass: 'total_increasing',
			attributes: measured('cumulativeEnergyCharged')
		}),
		sensor({
			key: 'energy_discharged_total',
			name: 'Разряжено всего (BMS)',
			value: round(value('cumulativeEnergyDischarged')?.v, 1),
			unit: 'kWh',
			deviceClass: 'energy',
			stateClass: 'total_increasing',
			attributes: measured('cumulativeEnergyDischarged')
		}),
		sensor({
			key: 'last_snapshot',
			name: 'Последний снимок',
			value: iso(analysis.latestSnapshot?.createdAt),
			deviceClass: 'timestamp',
			attributes: {
				snapshots: snapshots.length,
				reason: analysis.latestSnapshot?.reason ?? analysis.latestSnapshot?.kind,
				charging_now: chargingFresh ? Boolean(chargingFlag!.v) : undefined
			}
		})
	];

	// Last finished charge.
	const last = finishedCharges(analysis)
		.slice()
		.sort((a, b) => b.endAt - a.endAt)[0];
	const chargeAttributes = last
		? {
				started_at: iso(last.startAt),
				ended_at: iso(last.endAt),
				source: last.source,
				grid_source: last.gridSource,
				grid_estimated: last.gridEstimated,
				ocpp_transaction: last.ocpp?.id,
				soc_start: round(last.socStart, 0),
				soc_end: round(last.socEnd, 0),
				odometer: round(last.odometer, 0)
			}
		: {};
	sensors.push(
		sensor({
			key: 'last_charge_grid_energy',
			name: 'Последняя зарядка: из сети',
			value: round(last?.gridKwh, 2),
			unit: 'kWh',
			deviceClass: 'energy',
			icon: 'mdi:ev-plug-type2',
			attributes: chargeAttributes
		}),
		sensor({
			key: 'last_charge_battery_energy',
			name: 'Последняя зарядка: в батарею',
			value: round(last?.batteryKwh, 2),
			unit: 'kWh',
			deviceClass: 'energy',
			icon: 'mdi:battery-charging',
			attributes: chargeAttributes
		}),
		sensor({
			key: 'last_charge_efficiency',
			name: 'Последняя зарядка: КПД',
			value: round(last?.efficiency !== undefined ? last.efficiency * 100 : undefined, 1),
			unit: '%',
			icon: 'mdi:percent',
			attributes: chargeAttributes
		}),
		sensor({
			key: 'last_charge_cost',
			name: 'Последняя зарядка: стоимость',
			value: round(last?.cost?.total, 2),
			unit: cur,
			deviceClass: 'monetary',
			attributes: {
				...chargeAttributes,
				price_per_kwh: round(last?.cost?.pricePerKwh, 4),
				night_share_pct: round(last ? last.nightShare * 100 : undefined, 0),
				night_share_source: last?.nightShareSource,
				day_kwh: round(last?.cost?.dayKwh, 2),
				night_kwh: round(last?.cost?.nightKwh, 2)
			}
		}),
		sensor({
			key: 'last_charge_end',
			name: 'Последняя зарядка: окончание',
			value: iso(last?.endAt),
			deviceClass: 'timestamp',
			attributes: chargeAttributes
		}),
		sensor({
			key: 'last_charge_capacity',
			name: 'Последняя зарядка: ёмкость',
			value: round(last?.capacity, 1),
			unit: 'kWh',
			icon: 'mdi:battery-arrow-up',
			attributes: {
				...chargeAttributes,
				nominal_kwh: settings.nominalCapacityKwh
			}
		})
	);

	// Current month.
	const { periods, efficiency } = periodStats(
		analysis.charges as ChargeEntry[],
		buildSegments(snapshots),
		settings,
		monthKey,
		analysis.estimatedTrips
	);
	const month = periods.find((period) => period.key === monthKey(now));
	const monthAttributes = {
		month: monthKey(now),
		charges: month?.charges ?? 0,
		estimated_charges: month?.estimatedCharges ?? 0,
		efficiency_pct: round(efficiency * 100, 1)
	};
	/** Share of a figure that is an estimate, % (0 = measured). */
	const share = (part = 0, whole = 0) => (whole > 0 ? (round((part / whole) * 100, 0) ?? 0) : 0);
	const costShare = share(month?.estimatedCost, month?.cost);
	const kwhShare = share(month?.estimatedKwh, (month?.gridKwh ?? 0) + (month?.publicKwh ?? 0));
	const tripShare = share(month?.estimatedTripKm, month?.drivingKm);
	sensors.push(
		sensor({
			key: 'month_cost',
			name: 'Зарядка за месяц',
			value: round(month?.cost ?? 0, 2),
			unit: cur,
			deviceClass: 'monetary',
			attributes: { ...monthAttributes, estimated_share: costShare }
		}),
		sensor({
			key: 'month_grid_energy',
			name: 'Из сети за месяц',
			value: round(month?.gridKwh ?? 0, 1),
			unit: 'kWh',
			deviceClass: 'energy',
			attributes: {
				...monthAttributes,
				estimated_share: kwhShare,
				night_share_pct: month?.gridKwh
					? round((month.nightKwh / month.gridKwh) * 100, 0)
					: undefined
			}
		}),
		sensor({
			key: 'month_savings',
			name: 'Экономия ночью за месяц',
			value: round(month?.savings ?? 0, 2),
			unit: cur,
			deviceClass: 'monetary',
			icon: 'mdi:piggy-bank-outline',
			attributes: { ...monthAttributes, estimated_share: costShare }
		}),
		sensor({
			key: 'month_distance',
			name: 'Пробег за месяц',
			value: round(month?.km ?? 0, 0),
			unit: 'km',
			deviceClass: 'distance',
			attributes: monthAttributes
		}),
		sensor({
			key: 'month_consumption',
			name: 'Расход за месяц',
			value: round(month?.consumption, 1),
			unit: 'kWh/100km',
			stateClass: 'measurement',
			icon: 'mdi:speedometer',
			attributes: { ...monthAttributes, estimated_share: tripShare }
		}),
		sensor({
			key: 'month_cost_per_100km',
			name: 'Стоимость 100 км за месяц',
			value: round(month?.costPer100, 2),
			unit: cur,
			deviceClass: 'monetary',
			attributes: { ...monthAttributes, estimated_share: Math.max(tripShare, costShare) }
		})
	);

	return sensors;
}

/* ------------------------------------------------------------------ */
/* Live charging sensors (refreshed every minute while charging)       */
/* ------------------------------------------------------------------ */

const STATE_LABEL: Record<ChargingState, string> = {
	charging: 'Заряжает',
	carPaused: 'Машина не берёт ток',
	wallboxPaused: 'Пауза станции',
	plugged: 'Кабель вставлен',
	offline: 'Станция не на связи'
};

/** Which reading of the wallbox holds the energy of the running session. */
export function liveSessionEnergy(
	sessions: OcppSession[],
	energyKwh: number | undefined,
	registerKwh: number | undefined
) {
	const running = runningSession(sessions);
	if (!running) return undefined;
	// Sessions rebuilt from the meter live in the register sensor, the others in session energy.
	return running.id.startsWith('meter-') ? registerKwh : energyKwh;
}

export function computeLiveSensors(
	analysis: Analysis,
	sessions: OcppSession[],
	live: ChargerLive | undefined,
	settings: CoreSettings,
	now = Date.now(),
	liveSessionKwh?: number
): SensorState[] {
	const efficiency = measuredEfficiency(analysis.charges) ?? settings.defaultChargingEfficiency;
	const estimate = estimateSoc(
		analysis.history.snapshots,
		sessions,
		efficiency,
		settings.nominalCapacityKwh,
		now,
		liveSessionKwh
	);
	const charging = chargingNow(
		sessions,
		live,
		estimate,
		settings.tariff,
		settings.nominalCapacityKwh,
		now,
		liveSessionKwh
	);
	const sessionAttributes = charging
		? {
				started: iso(charging.startAt),
				current_a: round(charging.currentA, 1),
				power_kw: round(charging.powerKw, 2)
			}
		: {};
	return [
		sensor({
			key: 'estimated_soc',
			name: 'Заряд (оценка)',
			value: round(estimate?.soc, 0),
			unit: '%',
			deviceClass: 'battery',
			stateClass: 'measurement',
			attributes: {
				base_soc: estimate?.baseSoc,
				base_time: iso(estimate?.baseAt),
				grid_kwh_since: round(estimate?.gridKwh, 2),
				battery_kwh_since: round(estimate?.batteryKwh, 2),
				efficiency_pct: round(efficiency * 100, 0),
				rough: estimate?.rough,
				note: 'Последний снимок OBD + кВт·ч станции после него; поездки после снимка не учтены.'
			}
		}),
		sensor({
			key: 'charging_state',
			name: 'Зарядка: состояние',
			value: charging ? STATE_LABEL[charging.state] : 'Не заряжает',
			icon: 'mdi:ev-station',
			attributes: { ...sessionAttributes, status: live?.status }
		}),
		sensor({
			key: 'charging_session_energy',
			name: 'Зарядка: отдано',
			value: round(charging?.gridKwh, 2),
			unit: 'kWh',
			deviceClass: 'energy',
			stateClass: 'measurement',
			attributes: sessionAttributes
		}),
		sensor({
			key: 'charging_session_duration',
			name: 'Зарядка: идёт',
			value: charging ? Math.round(charging.durationMs / 60_000) : undefined,
			unit: 'min',
			deviceClass: 'duration',
			attributes: sessionAttributes
		}),
		sensor({
			key: 'charging_session_cost',
			name: 'Зарядка: стоимость',
			value: round(charging?.cost, 2),
			unit: settings.tariff.currency,
			deviceClass: 'monetary',
			attributes: sessionAttributes
		}),
		sensor({
			key: 'charging_80_at',
			name: 'Зарядка: 80 % к',
			value: iso(charging?.at80),
			deviceClass: 'timestamp',
			attributes: { rough: estimate?.rough }
		}),
		sensor({
			key: 'charging_full_at',
			name: 'Зарядка: 100 % к',
			value: iso(charging?.at100),
			deviceClass: 'timestamp',
			attributes: { rough: estimate?.rough }
		})
	];
}

/* ------------------------------------------------------------------ */
/* Rain                                                                */
/* ------------------------------------------------------------------ */

export const RAIN_ADVICE =
	'Вилка, розетка, переходник и разъём не должны лежать в воде. Перед тем как вставить или вынуть, остановите зарядку и берите их сухими руками. Если внутрь попала вода — не заряжайте.';

/** "12:00", "завтра в 12:00" or "3 янв. в 12:00". */
function moment(ms: number, now: number) {
	const day = (shift: number) => {
		const date = new Date(now);
		date.setDate(date.getDate() + shift);
		return date.toDateString();
	};
	const date = new Date(ms).toDateString();
	if (date === day(0)) return clock(ms);
	if (date === day(1)) return `завтра ${clock(ms)}`;
	return `${new Date(ms).toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' })} ${clock(ms)}`;
}

/** The estimated end of a charge comes late rather than early: the last percents are slow. */
const CHARGE_END_SLACK_MS = 2 * 3.6e6;
/** The end is unknown (waiting for the night tariff, no car data): look a day ahead. */
const UNKNOWN_CHARGE_MS = 24 * 3.6e6;

/** Marks the rain that starts before the battery is full. */
export function markRainDuringCharge(
	rain: Rain | undefined,
	analysis: Analysis,
	sessions: OcppSession[],
	live: ChargerLive | undefined,
	settings: CoreSettings,
	now = Date.now(),
	liveSessionKwh?: number
): Rain | undefined {
	if (!rain || (live?.status !== 'Charging' && live?.status !== 'SuspendedEVSE')) return rain;
	// The first minute of a charge has no power yet, so its end can not be estimated.
	if (live.status === 'Charging' && !((live.powerKw ?? 0) >= 0.3)) return rain;
	const efficiency = measuredEfficiency(analysis.charges) ?? settings.defaultChargingEfficiency;
	const capacity = settings.nominalCapacityKwh;
	const estimate = estimateSoc(
		analysis.history.snapshots,
		sessions,
		efficiency,
		capacity,
		now,
		liveSessionKwh
	);
	const full = chargingNow(
		sessions,
		live,
		estimate,
		settings.tariff,
		capacity,
		now,
		liveSessionKwh
	)?.at100;
	const end = full !== undefined ? full + CHARGE_END_SLACK_MS : now + UNKNOWN_CHARGE_MS;
	return rain.from <= end ? { ...rain, duringCharge: true } : rain;
}

export function computeRainSensor(rain: Rain | undefined, now = Date.now()): SensorState {
	const phase = rainPhase(rain, now);
	return sensor({
		key: 'rain',
		name: 'Дождь',
		value: phase === 'now' ? 'Идёт дождь' : phase === 'soon' ? 'Будет дождь' : 'Сухо',
		icon: phase ? 'mdi:weather-pouring' : 'mdi:weather-partly-cloudy',
		attributes: {
			phase: phase ?? 'dry',
			from: iso(rain?.from),
			until: iso(rain?.until),
			from_text: rain && moment(rain.from, now),
			until_text: rain && moment(rain.until, now),
			precipitation_mm: rain?.mm,
			storm: rain?.storm,
			advice: phase ? RAIN_ADVICE : undefined
		}
	});
}

/** A later rain of the same charge is announced again only after a dry break this long. */
const RAIN_AGAIN_MS = 3 * 3.6e6;

/**
 * The cable is in and it rains, or will before the charge ends: an early notice as soon as
 * the forecast shows it and a reminder when the rain is close, each once per spell.
 */
export function computeRainNotification(
	rain: Rain | undefined,
	status: string | undefined,
	previous: AgentState,
	now = Date.now()
): { notifications: Notification[]; state: AgentState } {
	const state = { ...previous };
	// An unreachable wallbox says nothing about the cable.
	if (!status || status === 'unavailable' || status === 'unknown')
		return { notifications: [], state };
	if (!ACTIVE_STATUSES.has(status)) {
		delete state.rainAlertedUntil;
		delete state.rainAlertedEarly;
		return { notifications: [], state };
	}
	const phase = rainPhase(rain, now);
	if (!rain || !phase) return { notifications: [], state };
	const known = state.rainAlertedUntil;
	const early = rain.from - now > RAIN_SOON_MS;
	const reminder = state.rainAlertedEarly === true && !early;
	// The forecast shifts all the time: the same rain getting longer is not news.
	if (known !== undefined && rain.from < known + RAIN_AGAIN_MS && !reminder) {
		state.rainAlertedUntil = Math.max(known, rain.until);
		return { notifications: [], state };
	}
	state.rainAlertedUntil = rain.until;
	if (early) state.rainAlertedEarly = true;
	else delete state.rainAlertedEarly;
	const what = rain.storm ? 'гроза' : 'дождь';
	return {
		state,
		notifications: [
			{
				id: 'niro_spy_rain',
				title:
					phase === 'now'
						? `Niro: ${what}, а машина на зарядке`
						: early
							? `Niro: ${what} до конца зарядки — ${moment(rain.from, now)}`
							: `Niro: скоро ${what} (${moment(rain.from, now)}), машина на зарядке`,
				message: `По прогнозу ${phase === 'now' ? '' : `с ${moment(rain.from, now)} `}до ${moment(rain.until, now)}. ${RAIN_ADVICE}`
			}
		]
	};
}

/* ------------------------------------------------------------------ */
/* Notifications                                                       */
/* ------------------------------------------------------------------ */

export type AgentState = {
	initialized: boolean;
	/** Start minute of every charge already announced (stable when a detected charge is confirmed). */
	seenCharges: number[];
	/**
	 * Wallbox energy each announced charge had: a charge rebuilt after a power cut can grow
	 * after it was announced (its first pieces finished before the rest was found).
	 */
	announcedKwh?: Record<string, number>;
	auxAlerted: boolean;
	staleAlerted: boolean;
	/** Start of the wallbox outage already announced (re-armed when the wallbox is back). */
	wallboxAwayAlerted?: number;
	/** End of the rain already announced for the charge going on (re-armed by unplugging). */
	rainAlertedUntil?: number;
	/** Only the early notice was sent: remind once more when the rain is close. */
	rainAlertedEarly?: boolean;
};

export const INITIAL_STATE: AgentState = {
	initialized: false,
	seenCharges: [],
	auxAlerted: false,
	staleAlerted: false
};

export type Notification = { id: string; title: string; message: string };

/** Charges older than this are history (back-filled data), not news. */
const NEWS_WINDOW_MS = 3 * 24 * 3.6e6;
/** A finished charge that grew by this much is announced again with the new total. */
const REANNOUNCE_KWH = 1;
/** Stable across sources: a wallbox session keeps its key when the car data arrives later. */
const chargeKey = (charge: HaCharge) =>
	Math.round((charge.ocpp?.startAt ?? charge.startAt) / 60_000);

const fmt = (value: number | undefined, digits = 1) =>
	value === undefined || !Number.isFinite(value) ? '—' : value.toFixed(digits).replace('.', ',');

const GRID_SOURCE_LABEL: Record<HaCharge['gridSource'], string> = {
	ocpp: ' (счётчик зарядки)',
	charger_manual: '',
	estimate: ' (оценка)',
	receipt: ' (по чеку)'
};

function describeCharge(charge: HaCharge, currency: string) {
	const lines = [
		charge.socStart !== undefined || charge.socEnd !== undefined
			? `SOC ${fmt(charge.socStart, 0)} → ${fmt(charge.socEnd, 0)} %`
			: undefined,
		charge.batteryKwh !== undefined ? `В батарею: ${fmt(charge.batteryKwh, 1)} кВт·ч` : undefined,
		charge.gridKwh !== undefined
			? `Из сети: ${fmt(charge.gridKwh, 1)} кВт·ч${GRID_SOURCE_LABEL[charge.gridSource]}`
			: undefined,
		charge.efficiency !== undefined ? `КПД: ${fmt(charge.efficiency * 100, 1)} %` : undefined,
		charge.cost
			? `Стоимость: ${fmt(charge.cost.total, 2)} ${currency} (ночью ${fmt(charge.nightShare * 100, 0)} %)`
			: undefined,
		charge.ocpp?.connectionLost
			? 'Станция теряла связь с Home Assistant во время зарядки — часть кВт·ч не записана.'
			: undefined,
		charge.gridEstimated
			? 'Введите кВт·ч из приложения зарядного устройства в Niro Spy.'
			: undefined
	];
	return lines.filter(Boolean).join('\n');
}

const clock = (ms: number) =>
	new Date(ms).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });

export function computeNotifications(
	analysis: Analysis,
	settings: CoreSettings,
	previous: AgentState,
	now = Date.now(),
	/** Since when the wallbox is away in the middle of a charge (see ongoingChargingOutage). */
	wallboxAwaySince?: number
): { notifications: Notification[]; state: AgentState } {
	const state: AgentState = {
		...previous,
		seenCharges: [...previous.seenCharges],
		announcedKwh: { ...previous.announcedKwh }
	};
	const announced = state.announcedKwh!;
	const notifications: Notification[] = [];
	const finished = finishedCharges(analysis);

	if (!state.initialized) {
		// First run: everything that exists is history, announce only what comes later.
		state.seenCharges = finished.map(chargeKey);
		for (const charge of finished)
			if (charge.ocpp) announced[chargeKey(charge)] = charge.ocpp.energyKwh;
		state.initialized = true;
	} else if (settings.notifyCharges) {
		for (const charge of finished) {
			const key = chargeKey(charge);
			const energy = charge.ocpp?.energyKwh;
			const before = announced[key];
			const grew =
				energy !== undefined && before !== undefined && energy - before >= REANNOUNCE_KWH;
			if (state.seenCharges.includes(key) && !grew) continue;
			if (!state.seenCharges.includes(key)) state.seenCharges.push(key);
			if (energy !== undefined) announced[key] = energy;
			if (now - charge.endAt > NEWS_WINDOW_MS) continue;
			notifications.push({
				// Same id: the updated notification replaces the earlier one.
				id: `niro_spy_charge_${key}`,
				title: `Niro: зарядка завершена${charge.cost ? ` — ${fmt(charge.cost.total, 2)} ${settings.tariff.currency}` : ''}`,
				message: describeCharge(charge, settings.tariff.currency)
			});
		}
	}
	// Keep the list bounded.
	state.seenCharges = state.seenCharges.slice(-500);
	const kept = new Set(state.seenCharges.map(String));
	for (const key of Object.keys(announced)) if (!kept.has(key)) delete announced[key];

	const lastAt = analysis.latestSnapshot?.createdAt;
	const fresh = lastAt !== undefined && now - lastAt < settings.staleHours * 3.6e6;

	// 12 V battery: alert once, re-arm after it recovers by 5 points.
	const aux = latest(analysis.history.snapshots, 'auxBatterySoc');
	if (aux && fresh) {
		if (!state.auxAlerted && aux.v < settings.auxBatteryAlertPct) {
			state.auxAlerted = true;
			notifications.push({
				id: 'niro_spy_aux_battery',
				title: `Niro: АКБ 12 В — ${fmt(aux.v, 0)} %`,
				message: `Заряд 12 В ниже ${settings.auxBatteryAlertPct} %. Проверьте аккумулятор или прокатитесь подольше.`
			});
		} else if (state.auxAlerted && aux.v >= settings.auxBatteryAlertPct + 5) {
			state.auxAlerted = false;
		}
	}

	// No fresh data.
	if (lastAt !== undefined && !fresh && !state.staleAlerted) {
		state.staleAlerted = true;
		notifications.push({
			id: 'niro_spy_stale',
			title: 'Niro: нет новых данных',
			message: `Последний снимок ${new Date(lastAt).toLocaleString('ru-RU')}. Откройте Niro Spy и подключитесь к машине, чтобы не пропустить зарядку.`
		});
	} else if (fresh) {
		state.staleAlerted = false;
	}

	// The wallbox stopped talking to Home Assistant while charging: its OCPP client hangs
	// until it is restarted, and the kWh of this charge are lost meanwhile.
	if (wallboxAwaySince === undefined) {
		delete state.wallboxAwayAlerted;
	} else if (state.wallboxAwayAlerted !== wallboxAwaySince) {
		state.wallboxAwayAlerted = wallboxAwaySince;
		notifications.push({
			id: 'niro_spy_wallbox_away',
			title: 'Niro: станция потеряла связь с Home Assistant',
			message: `Шла зарядка, но с ${clock(wallboxAwaySince)} станция не на связи — кВт·ч этой зарядки не записываются. Перезагрузите станцию: выньте вилку на 30 секунд и вставьте снова. Потом введите кВт·ч из приложения станции в Niro Spy.`
		});
	}

	return { notifications, state };
}
