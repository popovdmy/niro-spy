/**
 * Charging sessions of the wallbox, reconstructed from Home Assistant history of the
 * OCPP integration (lbbrhzn/ocpp): transaction id + session energy (+ connector status).
 *
 * The wallbox measures energy from the grid, so these sessions give the real kWh and an
 * exact day/night split (energy increments are attributed to the tariff at their time).
 */
import type { Rain } from './rain';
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
	/**
	 * The wallbox lost its connection to Home Assistant while it was charging and the session
	 * ended unseen: its energy is only what came in before (a lower bound, not the total).
	 */
	connectionLost?: boolean;
	/** When the wallbox came back after that loss (the charge may have run until then). */
	connectionLostUntil?: number;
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

/** Shorter connection losses (an HA restart, a Wi-Fi blip) lose no energy: the session goes on. */
export const CONNECTION_LOST_MS = 15 * 60_000;
/** Energy readings may come every 10 min (the watchdog asks for them): the last one before a loss. */
const LAST_READING_BEFORE_LOSS_MS = 15 * 60_000;
/**
 * The car stopped taking current (SuspendedEV: full, or its own limit reached) for this long:
 * the charge is over. Should it take current again, the session reopens and grows.
 */
export const SUSPENDED_EV_FINISH_MS = 60_000;
/** A last energy reading may arrive this long after the status changed. */
const READING_LAG_MS = 2 * 60_000;

/** Since when the connector is in SuspendedEV without a break, if it is now. */
function suspendedEvSince(status: HistorySample[] | undefined): number | undefined {
	const valid = (status ?? []).filter((sample) => isValue(sample.state));
	let since: number | undefined;
	for (let i = valid.length - 1; i >= 0 && valid[i].state === 'SuspendedEV'; i--)
		since = valid[i].t;
	return since;
}

/** The car has been full for a minute and no energy came in after it stopped. */
const carStoppedTaking = (endAt: number, since: number | undefined, now: number) =>
	since !== undefined && now - since >= SUSPENDED_EV_FINISH_MS && endAt <= since + READING_LAG_MS;

/** A session waiting for its wallbox to come back is closed after this anyway. */
const LOST_WAIT_MS = 24 * 3.6e6;

export type ChargingOutage = {
	/** When the wallbox went unavailable while charging. */
	from: number;
	/** When it came back; undefined while it is still away. */
	to?: number;
};

/**
 * Times the wallbox went unavailable in the middle of a charge for at least CONNECTION_LOST_MS.
 * Its OCPP client can hang while the wallbox keeps charging: the rest of that session never
 * reaches Home Assistant (it reports PowerLoss without energy once it is restarted).
 */
export function chargingOutages(
	status: HistorySample[] | undefined,
	now = Date.now()
): ChargingOutage[] {
	const outages: ChargingOutage[] = [];
	let lastValue: string | undefined;
	let open: ChargingOutage | undefined;
	for (const sample of status ?? []) {
		if (isValue(sample.state)) {
			if (open) {
				open.to = sample.t;
				outages.push(open);
				open = undefined;
			}
			lastValue = sample.state;
		} else if (sample.state === 'unavailable' && !open && lastValue === 'Charging') {
			open = { from: sample.t };
		}
	}
	if (open) outages.push(open);
	return outages.filter((outage) => (outage.to ?? now) - outage.from >= CONNECTION_LOST_MS);
}

/** The outage right after a session's last energy reading, if the session ended in one. */
function outageAfter(endAt: number, outages: ChargingOutage[]) {
	return outages.find(
		(outage) => outage.from >= endAt && outage.from - endAt <= LAST_READING_BEFORE_LOSS_MS
	);
}

/** The wallbox is away right now in the middle of a charge: since when, else undefined. */
export function ongoingChargingOutage(status: HistorySample[] | undefined, now = Date.now()) {
	const last = chargingOutages(status, now).at(-1);
	return last && last.to === undefined ? last.from : undefined;
}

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

/**
 * A session cut off by a lost connection stays open while the wallbox is away (it may still
 * be charging), and is over once the wallbox is back or after a day.
 */
const lostFields = (outage: ChargingOutage | undefined) =>
	outage
		? {
				connectionLost: true as const,
				...(outage.to !== undefined ? { connectionLostUntil: outage.to } : {})
			}
		: {};

const lostSessionFinished = (outage: ChargingOutage, now: number) =>
	outage.to !== undefined || now - outage.from > LOST_WAIT_MS;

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
	const outages = chargingOutages(status, now);
	const suspendedSince = suspendedEvSince(status);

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
		const lost = outageAfter(endAt, outages);
		const finished = lost
			? lostSessionFinished(lost, now)
			: (interval.closed && (!interval.byNewTransaction || idleFor > SESSION_GROUP_GAP_MS)) ||
				(latestStatus !== undefined &&
					!ACTIVE_STATUSES.has(latestStatus) &&
					idleFor > IDLE_FINISH_MS) ||
				carStoppedTaking(endAt, suspendedSince, now) ||
				idleFor > SILENT_FINISH_MS;

		sessions.push({
			id: interval.id,
			startAt: interval.start,
			endAt,
			energyKwh: +energyKwh.toFixed(3),
			nightKwh: +nightKwh.toFixed(3),
			finished,
			...lostFields(lost)
		});
	}
	return sessions;
}

/** Home Assistant stamps the state carried into a history window with the window's start. */
const WINDOW_EDGE_MS = 1000;
const sameReading = (a: number, b: number) => Math.abs(a - b) <= 0.0015;

/**
 * Drops sessions that add-on versions up to 0.3.11 made of a repeated meter reading: no
 * duration, and exactly the energy of an earlier charge.
 */
export function dropRepeatedReadings(sessions: OcppSession[]) {
	return sessions.filter(
		(session) =>
			!(
				session.id.startsWith(METER_SESSION_PREFIX) &&
				session.startAt === session.endAt &&
				sessions.some(
					(other) =>
						other.startAt < session.startAt &&
						other.endAt > other.startAt &&
						sameReading(other.energyKwh, session.energyKwh)
				)
			)
	);
}

/**
 * Charges the wallbox ran in a transaction Home Assistant did not know: its StartTransaction
 * was lost while HA restarted (a power cut takes down both). The wallbox then sends no
 * periodic values, the add-on asks for them (TriggerMessage), and lbbrhzn/ocpp files them
 * in the energy meter sensor instead of the session energy. On Rheidon wallboxes that meter
 * counts the energy of the current session, so a session runs until the reading drops.
 * The energy before the first reading is spread over the time since the connector started
 * charging, which keeps the night share right for a steady home charge.
 *
 * The meter keeps its last value for days after a charge. Home Assistant repeats that value at
 * the start of every history window (`windowStart`) and after a restart: such a reading is
 * where counting begins, not energy of a new charge.
 */
export function buildRegisterSessions(
	register: HistorySample[],
	status: HistorySample[] | undefined,
	known: OcppSession[],
	tariff: TariffConfig,
	now = Date.now(),
	windowStart = -Infinity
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
	const outages = chargingOutages(status, now);
	const suspendedSince = suspendedEvSince(status);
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

		const repeated =
			!earlier &&
			(first.t <= windowStart + WINDOW_EDGE_MS ||
				known.some(
					(session) => session.endAt < first.t && sameReading(session.energyKwh, first.v)
				));
		if (repeated) startAt = first.t;

		let previous = { t: startAt, v: repeated ? first.v : 0 };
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
		const lost = outageAfter(endAt, outages);
		sessions.push({
			id: earlier?.id ?? `${METER_SESSION_PREFIX}${Math.round(startAt / 1000)}`,
			startAt,
			endAt,
			energyKwh: +energyKwh.toFixed(3),
			nightKwh: +nightKwh.toFixed(3),
			finished: lost
				? lostSessionFinished(lost, now)
				: (latestStatus !== undefined &&
						!ACTIVE_STATUSES.has(latestStatus) &&
						idleFor > IDLE_FINISH_MS) ||
					carStoppedTaking(endAt, suspendedSince, now) ||
					idleFor > SILENT_FINISH_MS,
			...lostFields(lost)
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
				? {
						...known,
						finished: session.finished || known.finished,
						// Found later from the status history: the stored session learns it too.
						...lostOf(session, known)
					}
				: { ...session, ...lostOf(session, known) }
		);
	}
	return dropRepeatedReadings([...byId.values()])
		.sort((a, b) => a.startAt - b.startAt)
		.slice(-limit);
}

/** Connection-loss fields of a session merged with what an earlier run knew. */
function lostOf(fresh: OcppSession, known: OcppSession | undefined) {
	const until = fresh.connectionLostUntil ?? known?.connectionLostUntil;
	return fresh.connectionLost || known?.connectionLost
		? {
				connectionLost: true as const,
				...(until !== undefined ? { connectionLostUntil: until } : {})
			}
		: {};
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
				finished: session.finished,
				...lostOf(session, last)
			};
		} else {
			groups.push({ ...session });
		}
	}
	return groups;
}

/** Several wallbox sessions of one charge as one. */
function combineSessions(parts: OcppSession[]): OcppSession {
	if (parts.length === 1) return parts[0];
	const sorted = [...parts].sort((a, b) => a.startAt - b.startAt);
	return {
		id: sorted.map((part) => part.id).join('+'),
		startAt: sorted[0].startAt,
		endAt: Math.max(...sorted.map((part) => part.endAt)),
		energyKwh: +sorted.reduce((sum, part) => sum + part.energyKwh, 0).toFixed(3),
		nightKwh: +sorted.reduce((sum, part) => sum + part.nightKwh, 0).toFixed(3),
		finished: sorted.every((part) => part.finished),
		...sorted.reduce<object>((acc, part) => ({ ...acc, ...lostOf(part, undefined) }), {})
	};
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
		const candidates = sessions
			.filter((session) => !used.has(session.id))
			.map((session) => ({
				session,
				inside: overlapShare(session.startAt, session.endAt, charge.startAt, charge.endAt),
				overlap: Math.max(
					overlapShare(session.startAt, session.endAt, charge.startAt, charge.endAt),
					overlapShare(charge.startAt, charge.endAt, session.startAt, session.endAt)
				)
			}))
			.filter((candidate) => candidate.overlap > 0.2)
			.sort((a, b) => b.overlap - a.overlap);
		// Snapshots far apart can bracket several wallbox sessions (the wallbox was restarted in
		// between): all of them that lie inside the charge are its energy.
		const inside = candidates.filter((candidate) => candidate.inside > 0.5);
		const parts = (inside.length > 1 ? inside : candidates.slice(0, 1)).map((c) => c.session);
		if (!parts.length) {
			// The wallbox reports every home charge: a charge in car data without one was elsewhere.
			const awayFromHome =
				charge.source === 'detected' &&
				charge.startAt >= coveredFrom &&
				charge.endAt < Date.now() - 30 * 60_000;
			return awayFromHome && !base.publicHint
				? { ...base, publicHint: 'no_wallbox_session' }
				: base;
		}

		for (const part of parts) used.add(part.id);
		const match = combineSessions(parts);

		if (match.connectionLost) {
			// The wallbox energy is only what arrived before it went away. A reading typed in
			// from the wallbox app wins; otherwise the car data estimate, never below the meter.
			const manual = base.gridSource === 'charger_manual' && base.gridKwh !== undefined;
			const gridKwh = manual ? base.gridKwh! : Math.max(base.gridKwh ?? 0, match.energyKwh);
			return {
				...base,
				startAt: Math.min(base.startAt, match.startAt),
				endAt: Math.max(base.endAt, match.endAt),
				gridKwh,
				gridEstimated: !manual,
				gridSource: manual ? 'charger_manual' : 'estimate',
				cost: chargingCost(gridKwh, base.nightShare, tariff),
				ocpp: match
			};
		}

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
			// Cut off by a lost connection: a lower bound until car data or a reading completes it.
			gridEstimated: Boolean(session.connectionLost),
			gridSource: session.connectionLost ? 'estimate' : 'ocpp',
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

export function serializeChargerSessions(
	sessions: OcppSession[],
	now = Date.now(),
	live?: ChargerLive,
	rain?: Rain
) {
	return {
		format: CHARGER_FORMAT,
		version: 1,
		updatedAt: new Date(now).toISOString(),
		sessions,
		...(live ? { live } : {}),
		...(rain ? { rain } : {})
	};
}

const isNumber = (value: unknown): value is number =>
	typeof value === 'number' && Number.isFinite(value);

/** Validates the exchange file; invalid sessions are dropped, a foreign file is rejected. */
export function parseChargerSessions(data: unknown): OcppSession[] {
	const file = data as { format?: unknown; version?: unknown; sessions?: unknown };
	if (file?.format !== CHARGER_FORMAT || file.version !== 1 || !Array.isArray(file.sessions))
		throw new Error('Неизвестный формат файла станции.');
	const sessions = file.sessions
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
		.map(
			({
				id,
				startAt,
				endAt,
				energyKwh,
				nightKwh,
				finished,
				connectionLost,
				connectionLostUntil
			}) => ({
				id,
				startAt,
				endAt,
				energyKwh,
				nightKwh,
				finished,
				...(connectionLost === true ? { connectionLost: true } : {}),
				...(connectionLost === true && isNumber(connectionLostUntil) ? { connectionLostUntil } : {})
			})
		);
	return dropRepeatedReadings(sessions);
}

/** Live state of the wallbox written by the add-on next to the sessions. */
export type ChargerLive = {
	/** When the add-on read it. */
	at: number;
	/** OCPP connector status (Charging, SuspendedEV, …) or 'unavailable'. */
	status: string;
	currentA?: number;
	powerKw?: number;
};

/** The live block of the exchange file, if it has a valid one. */
export function parseChargerLive(data: unknown): ChargerLive | undefined {
	const live = (data as { live?: Partial<ChargerLive> } | undefined)?.live;
	if (!live || !isNumber(live.at) || typeof live.status !== 'string') return undefined;
	return {
		at: live.at,
		status: live.status,
		...(isNumber(live.currentA) ? { currentA: live.currentA } : {}),
		...(isNumber(live.powerKw) ? { powerKw: live.powerKw } : {})
	};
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
