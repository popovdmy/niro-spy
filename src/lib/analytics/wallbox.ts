/**
 * Charging sessions of the wallbox, reconstructed from Home Assistant history of the
 * OCPP integration (lbbrhzn/ocpp): transaction id + session energy (+ connector status).
 *
 * The wallbox measures energy from the grid, so these sessions give the real kWh and an
 * exact day/night split (energy increments are attributed to the tariff at their time).
 */
import { chargingCost, nightShareOfInterval, type TariffConfig } from '$lib/analytics/tariff';
import { PUBLIC_EFFICIENCY } from '$lib/analytics/sessions';
import { getValue } from '$lib/analytics/snapshot';
import type { ChargeEntry, TripEntry } from '$lib/analytics/stats';
import { overlapShare, type Segment } from '$lib/analytics/timeline';

export type HistorySample = { t: number; state: string };

export type OcppSession = {
	/** OCPP transaction id. */
	id: string;
	startAt: number;
	/** Time of the last energy increase. */
	endAt: number;
	energyKwh: number;
	/** Energy delivered during night-rate hours. */
	nightKwh: number;
	finished: boolean;
};

export type OcppEntities = {
	transaction: string;
	energy: string;
	status?: string;
	/**
	 * Energy meter of the wallbox. lbbrhzn/ocpp files meter values here when it does not know
	 * the transaction they belong to (its start was lost while Home Assistant restarted).
	 */
	register?: string;
};

export const DEFAULT_OCPP_ENTITIES: Required<OcppEntities> = {
	transaction: 'sensor.charger_transaction_id',
	energy: 'sensor.charger_energy_session',
	status: 'sensor.charger_status_connector',
	register: 'sensor.charger_energy_active_import_register'
};

/** Connector states during which a session is still running. */
export const ACTIVE_STATUSES = new Set(['Preparing', 'Charging', 'SuspendedEV', 'SuspendedEVSE']);
/** A session without energy growth for this long and an idle connector is finished. */
const IDLE_FINISH_MS = 10 * 60_000;
/** Without status information, no energy growth for this long means finished. */
const SILENT_FINISH_MS = 2 * 3.6e6;
/** Sessions below this are plug-in blips, not charges. */
const MIN_SESSION_KWH = 0.1;
/**
 * Transactions closer than this belong to one charge: the wallbox restarts a transaction
 * after a reboot or a configuration change while the car keeps charging.
 */
/** Id prefix of sessions rebuilt from the energy meter (see buildRegisterSessions). */
export const METER_SESSION_PREFIX = 'meter-';
export const SESSION_GROUP_GAP_MS = 30 * 60_000;

const isValue = (state: string) =>
	state !== '' && state !== 'unknown' && state !== 'unavailable' && state !== 'None';

/**
 * Parses the response of `GET /api/history/period/...?minimal_response&no_attributes`:
 * one array per entity, the entity id only on its first item.
 */
export function parseHistoryResponse(response: unknown): Record<string, HistorySample[]> {
	const result: Record<string, HistorySample[]> = {};
	if (!Array.isArray(response)) return result;
	for (const series of response) {
		if (!Array.isArray(series) || !series.length) continue;
		const entityId = series[0]?.entity_id;
		if (typeof entityId !== 'string') continue;
		result[entityId] = series
			.map((item) => ({
				t: Date.parse(item?.last_changed ?? item?.last_updated ?? ''),
				state: String(item?.state ?? '')
			}))
			.filter((sample) => Number.isFinite(sample.t))
			.sort((a, b) => a.t - b.t);
	}
	return result;
}

/** Reconstructs sessions from the history of the transaction id and session energy sensors. */
export function buildOcppSessions(
	transaction: HistorySample[],
	energy: HistorySample[],
	status: HistorySample[] | undefined,
	tariff: TariffConfig,
	now = Date.now()
): OcppSession[] {
	// Transaction intervals: from a valid id until the next change of the sensor.
	const intervals: {
		id: string;
		start: number;
		end: number;
		closed: boolean;
		/** Ended because another transaction started (possibly the same charge continuing). */
		byNewTransaction: boolean;
	}[] = [];
	for (let i = 0; i < transaction.length; i++) {
		const { t, state } = transaction[i];
		if (!isValue(state) || state === '0') continue;
		const next = transaction[i + 1];
		const last = intervals[intervals.length - 1];
		const byNewTransaction = Boolean(next) && isValue(next.state) && next.state !== '0';
		if (last && last.id === state) {
			// Same id recorded again (e.g. after a restart): extend.
			last.end = next?.t ?? now;
			last.closed = Boolean(next);
			last.byNewTransaction = byNewTransaction;
			continue;
		}
		intervals.push({
			id: state,
			start: t,
			end: next?.t ?? now,
			closed: Boolean(next),
			byNewTransaction
		});
	}

	const energySamples = energy
		.filter((sample) => isValue(sample.state))
		.map((sample) => ({ t: sample.t, v: Number(sample.state) }))
		.filter((sample) => Number.isFinite(sample.v));

	const latestStatus = status?.filter((sample) => isValue(sample.state)).at(-1)?.state;

	const sessions: OcppSession[] = [];
	/** Highest energy seen per transaction: a restart restores an old id with its last value. */
	const reached = new Map<string, number>();
	for (const interval of intervals) {
		const inside = energySamples.filter((s) => s.t >= interval.start && s.t <= interval.end);
		const baseline = reached.get(interval.id) ?? 0;
		reached.set(interval.id, Math.max(baseline, ...inside.map((sample) => sample.v)));
		let previous = { t: interval.start, v: baseline };
		let energyKwh = 0;
		let nightKwh = 0;
		let endAt = interval.start;
		for (const sample of inside) {
			const delta = sample.v - previous.v;
			if (delta > 0) {
				energyKwh += delta;
				nightKwh += delta * nightShareOfInterval(previous.t, sample.t, tariff);
				endAt = sample.t;
			}
			previous = sample;
		}
		if (energyKwh < MIN_SESSION_KWH) continue;

		const idleFor = now - endAt;
		const finished =
			(interval.closed && (!interval.byNewTransaction || idleFor > SESSION_GROUP_GAP_MS)) ||
			(latestStatus !== undefined &&
				!ACTIVE_STATUSES.has(latestStatus) &&
				idleFor > IDLE_FINISH_MS) ||
			idleFor > SILENT_FINISH_MS;

		sessions.push({
			id: interval.id,
			startAt: interval.start,
			endAt,
			energyKwh: +energyKwh.toFixed(3),
			nightKwh: +nightKwh.toFixed(3),
			finished
		});
	}
	return sessions;
}

/**
 * Charges the wallbox ran in a transaction Home Assistant did not know: its StartTransaction
 * was lost while HA restarted (a power cut takes down both). The wallbox then sends no
 * periodic values, the add-on asks for them (TriggerMessage), and lbbrhzn/ocpp files them
 * in the energy meter sensor instead of the session energy. On Rheidon wallboxes that meter
 * counts the energy of the current session, so a session runs until the reading drops.
 * The energy before the first reading is spread over the time since the connector started
 * charging, which keeps the night share right for a steady home charge.
 */
export function buildRegisterSessions(
	register: HistorySample[],
	status: HistorySample[] | undefined,
	known: OcppSession[],
	tariff: TariffConfig,
	now = Date.now()
): OcppSession[] {
	const samples = register
		.filter((sample) => isValue(sample.state))
		.map((sample) => ({ t: sample.t, v: Number(sample.state) }))
		.filter((sample) => Number.isFinite(sample.v) && sample.v >= 0);
	const groups: { t: number; v: number }[][] = [];
	for (const sample of samples) {
		const group = groups.at(-1);
		if (group && sample.v >= group.at(-1)!.v - 0.001) group.push(sample);
		else groups.push([sample]);
	}

	const statuses = (status ?? []).filter((sample) => isValue(sample.state));
	const latestStatus = statuses.at(-1)?.state;
	const sessions: OcppSession[] = [];
	let previousEnd = -Infinity;
	for (const group of groups) {
		const first = group[0];
		// When the connector last went active before the first reading (after the previous session).
		let startAt = first.t;
		for (let i = statuses.length - 1; i >= 0; i--) {
			const sample = statuses[i];
			if (sample.t > first.t) continue;
			if (sample.t <= previousEnd) break;
			const before = statuses[i - 1];
			if (ACTIVE_STATUSES.has(sample.state) && !(before && ACTIVE_STATUSES.has(before.state))) {
				startAt = sample.t;
				break;
			}
		}
		previousEnd = group.at(-1)!.t;
		// The same charge rebuilt on an earlier run keeps its id and start, so it is updated
		// in place instead of being added again.
		const earlier = known.find(
			(session) =>
				session.id.startsWith(METER_SESSION_PREFIX) &&
				session.startAt <= previousEnd &&
				session.endAt >= first.t
		);
		if (earlier) startAt = Math.min(startAt, earlier.startAt);

		let previous = { t: startAt, v: 0 };
		let energyKwh = 0;
		let nightKwh = 0;
		let endAt = startAt;
		for (const sample of group) {
			const delta = sample.v - previous.v;
			if (delta > 0) {
				energyKwh += delta;
				nightKwh += delta * nightShareOfInterval(previous.t, sample.t, tariff);
				endAt = sample.t;
			}
			previous = sample;
		}
		if (energyKwh < MIN_SESSION_KWH) continue;
		// A transaction HA knew about already holds this energy. Sessions rebuilt from the
		// meter earlier are not that: they are this same charge, which keeps growing.
		if (
			known.some(
				(session) =>
					!session.id.startsWith(METER_SESSION_PREFIX) &&
					session.startAt < endAt &&
					session.endAt > startAt
			)
		)
			continue;

		const idleFor = now - endAt;
		sessions.push({
			id: earlier?.id ?? `${METER_SESSION_PREFIX}${Math.round(startAt / 1000)}`,
			startAt,
			endAt,
			energyKwh: +energyKwh.toFixed(3),
			nightKwh: +nightKwh.toFixed(3),
			finished:
				(latestStatus !== undefined &&
					!ACTIVE_STATUSES.has(latestStatus) &&
					idleFor > IDLE_FINISH_MS) ||
				idleFor > SILENT_FINISH_MS
		});
	}
	return sessions;
}

/**
 * Merges freshly reconstructed sessions into the persisted list (HA keeps history only
 * for ~10 days, the add-on keeps the sessions). Fresh data wins for the same transaction.
 */
export function mergeOcppSessions(previous: OcppSession[], fresh: OcppSession[], limit = 400) {
	const byId = new Map(previous.map((session) => [session.id, session]));
	for (const session of fresh) {
		const known = byId.get(session.id);
		// History may have been trimmed: never shrink a known session. A value restored after
		// a restart brings no growth either: keep the times seen when the energy came in.
		byId.set(
			session.id,
			known && known.energyKwh >= session.energyKwh
				? { ...known, finished: session.finished || known.finished }
				: session
		);
	}
	return [...byId.values()].sort((a, b) => a.startAt - b.startAt).slice(-limit);
}

/** Joins transactions that follow each other within the gap into one charging session. */
export function groupOcppSessions(sessions: OcppSession[], gapMs = SESSION_GROUP_GAP_MS) {
	const groups: OcppSession[] = [];
	for (const session of [...sessions].sort((a, b) => a.startAt - b.startAt)) {
		const last = groups[groups.length - 1];
		if (last && session.startAt - last.endAt < gapMs) {
			groups[groups.length - 1] = {
				id: `${last.id}+${session.id}`,
				startAt: last.startAt,
				endAt: Math.max(last.endAt, session.endAt),
				energyKwh: +(last.energyKwh + session.energyKwh).toFixed(3),
				nightKwh: +(last.nightKwh + session.nightKwh).toFixed(3),
				finished: session.finished
			};
		} else {
			groups.push({ ...session });
		}
	}
	return groups;
}

/** A charge completed with wallbox data (the shared charge entry). */
export type HaCharge = ChargeEntry & { gridSource: NonNullable<ChargeEntry['gridSource']> };

/**
 * Puts wallbox data into the charges found by Niro Spy: real grid kWh, exact day/night split,
 * efficiency. Wallbox sessions that the car data doesn't know about become charges of their own.
 */
export function applyOcppSessions(
	charges: ChargeEntry[],
	transactions: OcppSession[],
	tariff: TariffConfig
): HaCharge[] {
	const sessions = groupOcppSessions(transactions);
	const coveredFrom = sessions[0]?.startAt ?? Infinity;
	const used = new Set<string>();
	const result: HaCharge[] = charges.map((charge) => {
		const base: HaCharge = {
			...charge,
			gridSource: charge.gridSource ?? (charge.gridEstimated ? 'estimate' : 'charger_manual')
		};
		// Public charges never come from the home wallbox.
		if (charge.location === 'public') return base;
		const match = sessions
			.filter((session) => !used.has(session.id))
			.map((session) => ({
				session,
				overlap: Math.max(
					overlapShare(session.startAt, session.endAt, charge.startAt, charge.endAt),
					overlapShare(charge.startAt, charge.endAt, session.startAt, session.endAt)
				)
			}))
			.filter((candidate) => candidate.overlap > 0.2)
			.sort((a, b) => b.overlap - a.overlap)[0]?.session;
		if (!match) {
			// The wallbox reports every home charge: a charge in car data without one was elsewhere.
			const awayFromHome =
				charge.source === 'detected' &&
				charge.startAt >= coveredFrom &&
				charge.endAt < Date.now() - 30 * 60_000;
			return awayFromHome && !base.publicHint
				? { ...base, publicHint: 'no_wallbox_session' }
				: base;
		}

		used.add(match.id);
		const nightShare = match.energyKwh > 0 ? match.nightKwh / match.energyKwh : 0;
		const efficiency =
			charge.batteryKwh !== undefined && match.energyKwh > 0
				? charge.batteryKwh / match.energyKwh
				: undefined;
		return {
			...base,
			// The wallbox knows exactly when energy flowed; car snapshots only bracket it.
			startAt: match.startAt,
			endAt: match.endAt,
			timeSource: 'wallbox',
			gridKwh: match.energyKwh,
			gridEstimated: false,
			gridSource: 'ocpp',
			efficiency:
				efficiency !== undefined && efficiency <= 1 && efficiency >= 0.5 ? efficiency : undefined,
			nightShare,
			nightShareSource: 'snapshots',
			cost: chargingCost(match.energyKwh, nightShare, tariff),
			ocpp: match
		};
	});

	for (const session of sessions) {
		if (used.has(session.id)) continue;
		const nightShare = session.energyKwh > 0 ? session.nightKwh / session.energyKwh : 0;
		result.push({
			id: `ocpp-${session.id}`,
			source: 'ocpp',
			startAt: session.startAt,
			endAt: session.endAt,
			gridKwh: session.energyKwh,
			gridEstimated: false,
			gridSource: 'ocpp',
			timeSource: 'wallbox',
			nightShare,
			nightShareSource: 'snapshots',
			cost: chargingCost(session.energyKwh, nightShare, tariff),
			ocpp: session,
			finished: session.finished
		});
	}

	return result.sort((a, b) => b.endAt - a.endAt);
}

/* ------------------------------------------------------------------ */
/* Exchange file in the private Gist (written by the HA add-on)        */
/* ------------------------------------------------------------------ */

export const CHARGER_FILE = 'niro-spy-charger.json';
export const CHARGER_FORMAT = 'niro-spy-charger-sessions';

export function serializeChargerSessions(sessions: OcppSession[], now = Date.now()) {
	return {
		format: CHARGER_FORMAT,
		version: 1,
		updatedAt: new Date(now).toISOString(),
		sessions
	};
}

const isNumber = (value: unknown): value is number =>
	typeof value === 'number' && Number.isFinite(value);

/** Validates the exchange file; invalid sessions are dropped, a foreign file is rejected. */
export function parseChargerSessions(data: unknown): OcppSession[] {
	const file = data as { format?: unknown; version?: unknown; sessions?: unknown };
	if (file?.format !== CHARGER_FORMAT || file.version !== 1 || !Array.isArray(file.sessions))
		throw new Error('Неизвестный формат файла станции.');
	return file.sessions
		.filter(
			(session): session is OcppSession =>
				typeof session?.id === 'string' &&
				isNumber(session.startAt) &&
				isNumber(session.endAt) &&
				isNumber(session.energyKwh) &&
				isNumber(session.nightKwh) &&
				typeof session.finished === 'boolean' &&
				session.energyKwh >= 0 &&
				session.nightKwh >= 0 &&
				session.nightKwh <= session.energyKwh + 1e-6
		)
		.map(({ id, startAt, endAt, energyKwh, nightKwh, finished }) => ({
			id,
			startAt,
			endAt,
			energyKwh,
			nightKwh,
			finished
		}));
}

/* ------------------------------------------------------------------ */
/* Trips hidden in intervals that also contain a charge                */
/* ------------------------------------------------------------------ */

/** A session counts as inside an interval with this much slack on both ends. */
const INSIDE_SLACK_MS = 10 * 60_000;
/** Allowed mismatch between the estimated battery energy and the BMS counter, kWh. */
const BATTERY_TOLERANCE_KWH = 1;

/** A charge with known grid kWh that the car data (OBD) did not bracket. */
export type KnownCharge = { startAt: number; endAt: number; gridKwh: number; efficiency: number };

/**
 * Charges that happened between two OBD snapshots: wallbox sessions and charges entered
 * by hand (Rheidon+ history, a receipt). Charges with BMS snapshots sit in charging
 * segments of their own, and estimated kWh would only feed an estimate back into itself.
 */
export function chargesBetweenSnapshots(
	entries: ChargeEntry[],
	homeEfficiency: number
): KnownCharge[] {
	return entries.flatMap((entry) =>
		entry.gridKwh !== undefined &&
		entry.gridKwh > 0 &&
		!entry.gridEstimated &&
		!entry.segment &&
		!entry.session?.start &&
		!entry.session?.end
			? [
					{
						startAt: entry.startAt,
						endAt: entry.endAt,
						gridKwh: entry.gridKwh,
						efficiency:
							entry.location === 'public'
								? PUBLIC_EFFICIENCY[entry.chargerType ?? 'AC']
								: homeEfficiency
					}
				]
			: []
	);
}

/**
 * Between two snapshots the car both charged and drove: the BMS counters mix the charge
 * with regeneration (a `mixed` segment, or a `driving` one when the charge was small).
 * With the charged kWh and the charging efficiency the charge can be taken out,
 * which leaves the trip:
 *   energy into battery from charging ≈ grid kWh × efficiency
 *   regeneration = Δcharged − that
 *   trip energy  = Δdischarged − regeneration
 */
export function tripsWithCharges(segments: Segment[], charges: KnownCharge[]): TripEntry[] {
	const trips: TripEntry[] = [];
	for (const segment of segments) {
		if (segment.type !== 'mixed' && segment.type !== 'driving') continue;
		if (segment.distanceKm < 1) continue;
		const from = segment.start.createdAt - INSIDE_SLACK_MS;
		const to = segment.end.createdAt + INSIDE_SLACK_MS;
		const inside = charges.filter((charge) => charge.startAt >= from && charge.endAt <= to);
		if (!inside.length) continue;

		const gridKwh = inside.reduce((sum, charge) => sum + charge.gridKwh, 0);
		const intoBattery = inside.reduce((sum, charge) => sum + charge.gridKwh * charge.efficiency, 0);
		const regenKwh = segment.charged - intoBattery;
		// The estimate must fit the BMS counter, otherwise the interval holds something else.
		if (regenKwh < -BATTERY_TOLERANCE_KWH) continue;
		const netKwh = segment.discharged - Math.max(0, regenKwh);
		if (!(netKwh > 0)) continue;

		const values = (field: string) =>
			segment.points
				.map((point) => getValue(point, field))
				.filter((value): value is number => value !== undefined);
		const average = (list: number[]) =>
			list.length ? list.reduce((sum, value) => sum + value, 0) / list.length : undefined;

		trips.push({
			segment,
			estimated: { chargedGridKwh: gridKwh, efficiency: intoBattery / gridKwh },
			distanceKm: segment.distanceKm,
			netKwh,
			consumption: (netKwh / segment.distanceKm) * 100,
			regenKwh: Math.max(0, regenKwh),
			ambientTemp: average(values('ambientTemperature')),
			batteryTemp: average(values('batteryMinTemp'))
		});
	}
	return trips;
}

/** Plain driving trips, with those that held a charge replaced by their recovered version. */
export function mergeTrips(plain: TripEntry[], withCharges: TripEntry[]) {
	const replaced = new Set(withCharges.map((trip) => trip.segment));
	return [...plain.filter((trip) => !replaced.has(trip.segment)), ...withCharges];
}
