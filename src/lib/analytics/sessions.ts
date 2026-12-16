import { getCellStats, getValue, type Snapshot } from './snapshot';
import { chargingCost, nightShareOfInterval, type TariffConfig } from './tariff';

export type SessionKind = 'charging' | 'trip';

/**
 * - `test`: started/finished with the buttons, has BMS snapshots
 * - `manual`: charging entered by hand (no OBD connection)
 * - `auto`: charging detected from automatic snapshots and confirmed with charger kWh
 */
export type SessionSource = 'test' | 'manual' | 'auto';

export const SESSION_FIELDS = [
	'source',
	'startedAt',
	'endedAt',
	'gridKwhStart',
	'gridKwhEnd',
	'gridKwh',
	'gridKwhEstimated',
	'chargeStartedAt',
	'chargeEndedAt',
	'socStart',
	'socEnd',
	'odometer',
	'nightShareOverride',
	'note',
	'location',
	'chargerType',
	'pricePerKwh',
	'totalCost'
] as const;
type SessionField = (typeof SESSION_FIELDS)[number];

export type TestSession = {
	id: string;
	/** Revision time of an explicit local edit. Legacy records can omit it. */
	updatedAt?: number;
	fieldUpdatedAt?: Partial<Record<SessionField, number>>;
	kind: SessionKind;
	/** Undefined for sessions created before sources existed (= `test`). */
	source?: SessionSource;
	start?: Snapshot;
	end?: Snapshot;
	/** Manual entries: start/end time (tests use snapshot times). */
	startedAt?: number;
	endedAt?: number;
	/** Charging: reading of the charger "Energy" counter at start (kWh). */
	gridKwhStart?: number;
	/** Charging: reading of the charger "Energy" counter at the end (kWh). */
	gridKwhEnd?: number;
	/** Charging: energy from the grid entered directly (kWh), takes precedence over start/end. */
	gridKwh?: number;
	/** Charging: `gridKwh` is an estimate (session lost by the charger), not a reading. */
	gridKwhEstimated?: boolean;
	/** Charging: when charging actually stopped (defaults to the end snapshot time). */
	chargeEndedAt?: number;
	/** Charging: actual start time from the charger, if entered. */
	chargeStartedAt?: number;
	/** Charging: manual override of the night share (0–1). */
	nightShareOverride?: number;
	/** Manual entries: displayed SOC before/after and odometer at the end. */
	socStart?: number;
	socEnd?: number;
	odometer?: number;
	note?: string;
	/** Charging: where it happened. Undefined = home. Public charges are priced by the receipt. */
	location?: ChargeLocation;
	/** Charging: AC (type 2) or DC (CCS) — public charges. */
	chargerType?: ChargerType;
	/** Public charging: price per kWh billed by the operator. */
	pricePerKwh?: number;
	/** Public charging: total from the receipt (takes precedence over the price). */
	totalCost?: number;
};

export type ChargeLocation = 'home' | 'public';
export type ChargerType = 'AC' | 'DC';

/**
 * Battery energy ÷ billed energy, used only to estimate the billed kWh of a public charge
 * when the receipt gives a price but no kWh. DC chargers bill at the cable, AC at the meter.
 */
export const PUBLIC_EFFICIENCY: Record<ChargerType, number> = { AC: 0.9, DC: 0.93 };

/** Cost of a public charge from the receipt: the total, or price × billed kWh. */
export function publicChargeCost(session: TestSession, gridKwh: number | undefined) {
	const total =
		session.totalCost ??
		(session.pricePerKwh !== undefined && gridKwh !== undefined
			? session.pricePerKwh * gridKwh
			: undefined);
	if (total === undefined) return undefined;
	return {
		dayKwh: 0,
		nightKwh: 0,
		dayCost: 0,
		nightCost: 0,
		total,
		pricePerKwh: gridKwh ? total / gridKwh : (session.pricePerKwh ?? 0)
	};
}

export const sessionSource = (session: TestSession): SessionSource => session.source ?? 'test';

export const sessionStartAt = (session: TestSession) =>
	session.chargeStartedAt ?? session.start?.createdAt ?? session.startedAt ?? 0;

export const sessionEndAt = (session: TestSession) =>
	session.chargeEndedAt ?? session.end?.createdAt ?? session.endedAt;

export const isSessionActive = (session: TestSession) =>
	sessionSource(session) === 'test' && Boolean(session.start) && !session.end;

export function sessionGridKwh(session: TestSession) {
	const energy = session.gridKwh ?? (session.gridKwhEnd ?? NaN) - (session.gridKwhStart ?? NaN);
	return Number.isFinite(energy) && energy > 0 ? energy : undefined;
}

export const delta = (start: Snapshot | undefined, end: Snapshot | undefined, field: string) => {
	const a = getValue(start, field);
	const b = getValue(end, field);
	return a === undefined || b === undefined ? undefined : b - a;
};

export const div = (a: number | undefined, b: number | undefined) =>
	a === undefined || b === undefined || b === 0 ? undefined : a / b;

/**
 * Night share of charged energy using intermediate snapshots: each pair of consecutive
 * snapshots contributes its ΔcumulativeEnergyCharged, split by the tariff time of that pair.
 * Returns undefined if there are fewer than 3 usable points (then it equals the time-based share).
 */
export function nightShareFromSnapshots(points: Snapshot[], tariff: TariffConfig) {
	const usable = points
		.filter((point) => getValue(point, 'cumulativeEnergyCharged') !== undefined)
		.sort((a, b) => a.createdAt - b.createdAt);
	if (usable.length < 3) return undefined;

	let total = 0;
	let night = 0;
	for (let i = 1; i < usable.length; i++) {
		const energy = delta(usable[i - 1], usable[i], 'cumulativeEnergyCharged') ?? 0;
		if (energy <= 0) continue;
		total += energy;
		night += energy * nightShareOfInterval(usable[i - 1].createdAt, usable[i].createdAt, tariff);
	}

	return total > 0 ? night / total : undefined;
}

export type ChargingAnalysis = ReturnType<typeof analyzeCharging>;

/**
 * Charging: compares BMS cumulative counters before/after charging with the energy
 * reported by the charger (from the grid). Manual entries have no BMS data.
 * `intermediate` are automatic snapshots taken during the charging (for a precise day/night split).
 */
export function analyzeCharging(
	session: TestSession,
	tariff: TariffConfig,
	nominalCapacityKwh: number,
	intermediate: Snapshot[] = []
) {
	const { start, end } = session;
	const warnings: string[] = [];
	const startAt = sessionStartAt(session);
	const endAt = sessionEndAt(session);
	if (endAt === undefined) return { warnings, done: false as const };

	const charged = delta(start, end, 'cumulativeEnergyCharged');
	const discharged = delta(start, end, 'cumulativeEnergyDischarged');
	const chargedAh = delta(start, end, 'cumulativeCapacityCharged');
	const dischargedAh = delta(start, end, 'cumulativeCapacityDischarged');

	if ((charged ?? 0) < 0 || (discharged ?? 0) < 0) warnings.push('counterDecreased');

	/** Net energy that stayed in the battery. */
	const batteryKwh =
		charged === undefined || discharged === undefined || charged < 0 || discharged < 0
			? undefined
			: charged - discharged;
	const netAh =
		chargedAh === undefined || dischargedAh === undefined ? undefined : chargedAh - dischargedAh;

	const socBmsDelta = delta(start, end, 'socBms');
	const socDisplayDelta =
		delta(start, end, 'socDisplay') ??
		(session.socStart !== undefined && session.socEnd !== undefined
			? session.socEnd - session.socStart
			: undefined);

	const capacityBms = div(batteryKwh, socBmsDelta === undefined ? undefined : socBmsDelta / 100);
	const capacityDisplay = div(
		batteryKwh,
		socDisplayDelta === undefined ? undefined : socDisplayDelta / 100
	);

	if (start && end && (socBmsDelta ?? 0) < 20) warnings.push('smallSocDelta');
	if (capacityBms !== undefined && capacityBms > nominalCapacityKwh * 1.05)
		warnings.push('capacityAboveNominal');

	const isPublic = session.location === 'public';
	let gridKwh = sessionGridKwh(session);
	let gridEstimated = false;
	if (isPublic && gridKwh === undefined && batteryKwh !== undefined && batteryKwh > 0) {
		// Receipt without kWh: estimate the billed energy from the battery energy.
		gridKwh = batteryKwh / PUBLIC_EFFICIENCY[session.chargerType ?? 'AC'];
		gridEstimated = true;
	} else if (session.gridKwhEstimated && gridKwh !== undefined) {
		gridEstimated = true;
	}
	const efficiency = gridEstimated ? undefined : div(batteryKwh, gridKwh);
	if (efficiency !== undefined && (efficiency > 1 || efficiency < 0.5))
		warnings.push('implausibleEfficiency');

	const timeNightShare = nightShareOfInterval(startAt, endAt, tariff);
	const points = [start, ...intermediate, end].filter(
		(point): point is Snapshot =>
			Boolean(point) && point!.createdAt >= startAt - 1000 && point!.createdAt <= endAt + 60_000
	);
	const snapshotNightShare = nightShareFromSnapshots(points, tariff);
	const autoNightShare = snapshotNightShare ?? timeNightShare;
	const nightShare = session.nightShareOverride ?? autoNightShare;
	const nightShareSource =
		session.nightShareOverride !== undefined
			? ('manual' as const)
			: snapshotNightShare !== undefined
				? ('snapshots' as const)
				: ('time' as const);
	const cost = isPublic
		? publicChargeCost(session, gridKwh)
		: gridKwh !== undefined
			? chargingCost(gridKwh, nightShare, tariff)
			: undefined;

	return {
		done: true as const,
		startAt,
		endAt,
		durationMs: endAt - startAt,
		charged,
		discharged,
		batteryKwh,
		netAh,
		socBmsDelta,
		socDisplayDelta,
		capacityBms,
		capacityDisplay,
		capacityToNominal: div(capacityBms, nominalCapacityKwh),
		gridKwh,
		gridEstimated,
		efficiency,
		lossesKwh: gridKwh !== undefined && batteryKwh !== undefined ? gridKwh - batteryKwh : undefined,
		autoNightShare,
		nightShare,
		nightShareSource,
		cost,
		sessionsDelta: delta(start, end, 'numberOfAcChargingSessions'),
		cellsStart: start ? getCellStats(start) : undefined,
		cellsEnd: end ? getCellStats(end) : undefined,
		warnings
	};
}

export type TripAnalysis = ReturnType<typeof analyzeTrip>;

/**
 * Trip / parking: real consumption from BMS cumulative counters between two snapshots.
 */
export function analyzeTrip(
	session: Pick<TestSession, 'start' | 'end'>,
	nominalCapacityKwh: number
) {
	const { start, end } = session;
	const warnings: string[] = [];
	if (!start || !end) return { warnings, done: false as const };

	const distanceKm = delta(start, end, 'odometerKm');
	const discharged = delta(start, end, 'cumulativeEnergyDischarged');
	/** Energy returned to the battery: regeneration (and any charging during the interval). */
	const regenerated = delta(start, end, 'cumulativeEnergyCharged');

	if ((regenerated ?? 0) < 0 || (discharged ?? 0) < 0) warnings.push('counterDecreased');

	const netKwh =
		discharged === undefined || regenerated === undefined ? undefined : discharged - regenerated;

	const socBmsDelta = delta(start, end, 'socBms');
	const socDisplayDelta = delta(start, end, 'socDisplay');

	const consumption =
		netKwh !== undefined && distanceKm !== undefined && distanceKm > 0
			? (netKwh / distanceKm) * 100
			: undefined;

	const capacityBms = div(netKwh, socBmsDelta === undefined ? undefined : -socBmsDelta / 100);

	if (capacityBms !== undefined && capacityBms > nominalCapacityKwh * 1.05)
		warnings.push('capacityAboveNominal');
	if (Math.abs(socBmsDelta ?? 0) < 10) warnings.push('smallSocDelta');

	return {
		done: true as const,
		durationMs: end.createdAt - start.createdAt,
		distanceKm,
		discharged,
		regenerated,
		netKwh,
		regenShare: div(regenerated, discharged),
		consumption,
		socBmsDelta,
		socDisplayDelta,
		capacityBms,
		warnings
	};
}

/** Cost per 100 km at a given consumption (battery energy) and charging efficiency. */
export function costPer100Km(consumptionKwh: number, efficiency: number, pricePerKwh: number) {
	return efficiency > 0 ? (consumptionKwh / efficiency) * pricePerKwh : 0;
}
