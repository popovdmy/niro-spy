/**
 * What the car has now and how the current charge goes, without a fresh OBD snapshot:
 * the last snapshot plus the wallbox energy that came in after it.
 *
 * Shared by the app and the Home Assistant add-on (no i18n here: the add-on bundles it).
 */
import { getValue, type Snapshot } from './snapshot';
import { chargingCost, type TariffConfig } from './tariff';
import { ACTIVE_STATUSES, type ChargerLive, type OcppSession } from './wallbox';

export type SocEstimate = {
	/** Estimated displayed state of charge, %. */
	soc: number;
	/** The snapshot it starts from. */
	baseSoc: number;
	baseAt: number;
	/** Grid kWh from the wallbox after the snapshot (incl. a gap filled in, see `rough`). */
	gridKwh: number;
	/** gridKwh × efficiency. */
	batteryKwh: number;
	efficiency: number;
	/**
	 * Part of it is a guess: the wallbox lost its connection while charging, and the charge is
	 * assumed to have gone on at the same power until the wallbox was back.
	 */
	rough: boolean;
};

/** Shorter sessions give no reliable power to extend a lost one with. */
const MIN_POWER_WINDOW_MS = 10 * 60_000;

/** Grid kWh of a session after `from`; spread evenly over the session when it started before. */
function energyAfter(session: OcppSession, from: number, now: number) {
	let { startAt, endAt, energyKwh } = session;
	let extrapolated = false;
	if (session.connectionLost) {
		// The wallbox charged on unseen: assume the last known power until it came back.
		const until = session.connectionLostUntil ?? now;
		const window = Math.max(endAt - startAt, MIN_POWER_WINDOW_MS);
		const powerKw = energyKwh / (window / 3.6e6);
		if (until > endAt && powerKw > 0) {
			energyKwh += (powerKw * (until - endAt)) / 3.6e6;
			endAt = until;
			extrapolated = true;
		}
	}
	if (endAt <= from) return { kwh: 0, extrapolated: false };
	if (startAt >= from) return { kwh: energyKwh, extrapolated };
	const share = endAt > startAt ? (endAt - from) / (endAt - startAt) : 0;
	return { kwh: energyKwh * share, extrapolated };
}

/**
 * The newest snapshot with a displayed SOC plus wallbox energy after it. Trips after the
 * snapshot are unknown to the wallbox: the estimate is for a car that stood at home.
 */
export function estimateSoc(
	snapshots: Snapshot[],
	sessions: OcppSession[],
	efficiency: number,
	capacityKwh: number,
	now = Date.now(),
	/** Fresher energy of the running session than in `sessions` (read live from the wallbox). */
	liveSessionKwh?: number
): SocEstimate | undefined {
	const base = snapshots
		.filter((snapshot) => getValue(snapshot, 'socDisplay') !== undefined)
		.reduce<
			Snapshot | undefined
		>((best, snapshot) => (!best || snapshot.createdAt > best.createdAt ? snapshot : best), undefined);
	if (!base || capacityKwh <= 0) return undefined;
	const baseSoc = getValue(base, 'socDisplay')!;

	let gridKwh = 0;
	let rough = false;
	const running = runningSession(sessions);
	for (const session of sessions) {
		const fresh =
			session === running && liveSessionKwh !== undefined
				? withLiveEnergy(session, liveSessionKwh, now)
				: session;
		const part = energyAfter(fresh, base.createdAt, now);
		gridKwh += part.kwh;
		rough ||= part.extrapolated;
	}
	const batteryKwh = gridKwh * efficiency;
	return {
		soc: Math.min(100, baseSoc + (batteryKwh / capacityKwh) * 100),
		baseSoc,
		baseAt: base.createdAt,
		gridKwh: +gridKwh.toFixed(3),
		batteryKwh: +batteryKwh.toFixed(3),
		efficiency,
		rough
	};
}

/** The session still going on, if any (the newest unfinished one). */
export function runningSession(sessions: OcppSession[]) {
	return [...sessions].sort((a, b) => b.startAt - a.startAt).find((session) => !session.finished);
}

/** A live reading of the session energy newer than the stored session (never shrinks it). */
function withLiveEnergy(session: OcppSession, liveKwh: number, now: number): OcppSession {
	// A value restored after a restart can belong to an older session: accept only a plausible step.
	if (!(liveKwh > session.energyKwh) || liveKwh - session.energyKwh > 3) return session;
	const added = liveKwh - session.energyKwh;
	const share = session.energyKwh > 0 ? session.nightKwh / session.energyKwh : 0;
	return {
		...session,
		energyKwh: liveKwh,
		nightKwh: session.nightKwh + added * share,
		endAt: now
	};
}

export type ChargingState = 'charging' | 'carPaused' | 'wallboxPaused' | 'plugged' | 'offline';

/** Connector status → what it means for the driver. */
export function chargingState(status: string | undefined): ChargingState | undefined {
	switch (status) {
		case 'Charging':
			return 'charging';
		case 'SuspendedEV':
			return 'carPaused';
		case 'SuspendedEVSE':
			return 'wallboxPaused';
		case 'Preparing':
		case 'Finishing':
			return 'plugged';
		case 'unavailable':
			return 'offline';
		default:
			return undefined;
	}
}

export type ChargingNow = {
	state: ChargingState;
	session: OcppSession;
	startAt: number;
	durationMs: number;
	gridKwh: number;
	cost: number;
	currentA?: number;
	powerKw?: number;
	/** When the battery reaches 80 % / 100 % at the current power (if below and charging). */
	at80?: number;
	at100?: number;
};

/** The charge going on now: the running wallbox session with live current and power. */
export function chargingNow(
	sessions: OcppSession[],
	live: ChargerLive | undefined,
	estimate: SocEstimate | undefined,
	tariff: TariffConfig,
	capacityKwh: number,
	now = Date.now(),
	liveSessionKwh?: number
): ChargingNow | undefined {
	const stored = runningSession(sessions);
	const state = chargingState(live?.status);
	if (!stored || !state) return undefined;
	const session =
		liveSessionKwh !== undefined ? withLiveEnergy(stored, liveSessionKwh, now) : stored;
	const nightShare = session.energyKwh > 0 ? session.nightKwh / session.energyKwh : 0;
	const powerKw = live?.powerKw;
	const eta = (target: number) => {
		if (!estimate || state !== 'charging' || !powerKw || powerKw < 0.3) return undefined;
		if (estimate.soc >= target) return undefined;
		const batteryKwh = ((target - estimate.soc) / 100) * capacityKwh;
		return now + (batteryKwh / (powerKw * estimate.efficiency)) * 3.6e6;
	};
	return {
		state,
		session,
		startAt: session.startAt,
		durationMs: Math.max(0, now - session.startAt),
		gridKwh: session.energyKwh,
		cost: chargingCost(session.energyKwh, nightShare, tariff).total,
		...(live?.currentA !== undefined ? { currentA: live.currentA } : {}),
		...(powerKw !== undefined ? { powerKw } : {}),
		at80: eta(80),
		at100: eta(100)
	};
}

/** Statuses during which the add-on refreshes the live sensors every minute. */
export const LIVE_STATUSES = ACTIVE_STATUSES;
