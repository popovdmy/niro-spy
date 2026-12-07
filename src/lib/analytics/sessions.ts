import { getCellStats, getValue, type Snapshot } from './snapshot';
import { chargingCost, nightShareOfInterval, type TariffConfig } from './tariff';

export type SessionKind = 'charging' | 'trip';

export type TestSession = {
	id: string;
	kind: SessionKind;
	start: Snapshot;
	end?: Snapshot;
	/** Charging only: reading of the charger/wallbox "Energy" counter at start (kWh). */
	gridKwhStart?: number;
	/** Charging only: reading of the charger/wallbox "Energy" counter at the end (kWh). */
	gridKwhEnd?: number;
	/** Charging only: when charging actually stopped (defaults to the end snapshot time). */
	chargeEndedAt?: number;
	/** Charging only: manual override of the night share (0–1). */
	nightShareOverride?: number;
	note?: string;
};

const delta = (start: Snapshot, end: Snapshot, field: string) => {
	const a = getValue(start, field);
	const b = getValue(end, field);
	return a === undefined || b === undefined ? undefined : b - a;
};

const div = (a: number | undefined, b: number | undefined) =>
	a === undefined || b === undefined || b === 0 ? undefined : a / b;

export type ChargingAnalysis = ReturnType<typeof analyzeCharging>;

/**
 * Charging test: compares BMS cumulative counters before/after charging
 * with the energy reported by the charger (from the grid).
 */
export function analyzeCharging(
	session: TestSession,
	tariff: TariffConfig,
	nominalCapacityKwh: number
) {
	const { start, end } = session;
	const warnings: string[] = [];
	if (!end) return { warnings, done: false as const };

	const charged = delta(start, end, 'cumulativeEnergyCharged');
	const discharged = delta(start, end, 'cumulativeEnergyDischarged');
	const chargedAh = delta(start, end, 'cumulativeCapacityCharged');
	const dischargedAh = delta(start, end, 'cumulativeCapacityDischarged');

	if ((charged ?? 0) < 0 || (discharged ?? 0) < 0) warnings.push('counterDecreased');

	/** Net energy that stayed in the battery. */
	const batteryKwh =
		charged === undefined || discharged === undefined ? undefined : charged - discharged;
	const netAh =
		chargedAh === undefined || dischargedAh === undefined ? undefined : chargedAh - dischargedAh;

	const socBmsDelta = delta(start, end, 'socBms');
	const socDisplayDelta = delta(start, end, 'socDisplay');

	const capacityBms = div(batteryKwh, socBmsDelta === undefined ? undefined : socBmsDelta / 100);
	const capacityDisplay = div(
		batteryKwh,
		socDisplayDelta === undefined ? undefined : socDisplayDelta / 100
	);

	if ((socBmsDelta ?? 0) < 20) warnings.push('smallSocDelta');
	if (capacityBms !== undefined && capacityBms > nominalCapacityKwh * 1.05)
		warnings.push('capacityAboveNominal');

	const gridKwh =
		session.gridKwhStart !== undefined && session.gridKwhEnd !== undefined
			? session.gridKwhEnd - session.gridKwhStart
			: undefined;

	const efficiency = div(batteryKwh, gridKwh);
	if (efficiency !== undefined && (efficiency > 1 || efficiency < 0.5))
		warnings.push('implausibleEfficiency');

	const chargeEndedAt = session.chargeEndedAt ?? end.createdAt;
	const autoNightShare = nightShareOfInterval(start.createdAt, chargeEndedAt, tariff);
	const nightShare = session.nightShareOverride ?? autoNightShare;
	const cost = gridKwh !== undefined ? chargingCost(gridKwh, nightShare, tariff) : undefined;

	const sessionsDelta = delta(start, end, 'numberOfAcChargingSessions');

	return {
		done: true as const,
		durationMs: chargeEndedAt - start.createdAt,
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
		efficiency,
		lossesKwh: gridKwh !== undefined && batteryKwh !== undefined ? gridKwh - batteryKwh : undefined,
		autoNightShare,
		nightShare,
		cost,
		sessionsDelta,
		cellsStart: getCellStats(start),
		cellsEnd: getCellStats(end),
		warnings
	};
}

export type TripAnalysis = ReturnType<typeof analyzeTrip>;

/**
 * Trip test: real consumption from BMS cumulative counters between two snapshots.
 * Works for parking/idle consumption too (distance ≈ 0).
 */
export function analyzeTrip(session: TestSession, nominalCapacityKwh: number) {
	const { start, end } = session;
	const warnings: string[] = [];
	if (!end) return { warnings, done: false as const };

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
