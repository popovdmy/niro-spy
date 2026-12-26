import type { ChargeEntry, TripEntry } from './stats';
import { getValue, type Snapshot } from './snapshot';

/** Where the owner's part of the car's life begins. Synced between devices, never published. */
export type Ownership = {
	/** Odometer when the car was bought. */
	odometerKm?: number;
	/** Assumed consumption from the purchase to the first OBD snapshot, kWh/100 km. */
	kwhPer100: number;
	/** Last edit; the newest one wins when devices sync. */
	updatedAt?: number;
};

export const DEFAULT_OWNERSHIP: Ownership = { kwhPer100: 15 };

/** Reads ownership from a backup's settings; undefined unless it was ever edited and is valid. */
export function readOwnership(settings: unknown): Ownership | undefined {
	const value = (settings as { ownership?: Partial<Ownership> } | undefined)?.ownership;
	if (!value || !Number.isFinite(value.updatedAt)) return undefined;
	if (!(typeof value.kwhPer100 === 'number' && value.kwhPer100 > 0 && value.kwhPer100 <= 100))
		return undefined;
	const { odometerKm } = value;
	if (odometerKm !== undefined && !(Number.isFinite(odometerKm) && odometerKm >= 0))
		return undefined;
	return { odometerKm, kwhPer100: value.kwhPer100, updatedAt: value.updatedAt };
}

/** The most recently edited of two. */
export const newerOwnership = (a: Ownership | undefined, b: Ownership | undefined) =>
	(b?.updatedAt ?? 0) > (a?.updatedAt ?? 0) ? b : a;

export type OwnershipStats = {
	/** Driven since the purchase. */
	km: number;
	/** Driven before the first snapshot: only the odometer is known. */
	untrackedKm: number;
	/** Assumed battery energy of those km. */
	untrackedKwh: number;
	firstOdometerKm: number;
	/** Consumption since the purchase: assumed before the first snapshot, measured after it. */
	kwhPer100?: number;
	/** Paid for all recorded charges. */
	spent: number;
	spentPer100?: number;
};

export function ownershipStats(
	ownership: Ownership,
	snapshots: Snapshot[],
	trips: TripEntry[],
	entries: ChargeEntry[]
): OwnershipStats | undefined {
	const bought = ownership.odometerKm;
	const readings = snapshots
		.map((snapshot) => getValue(snapshot, 'odometerKm'))
		.filter((km): km is number => km !== undefined && km > 0);
	if (bought === undefined || !readings.length) return undefined;
	const first = readings.reduce((a, b) => Math.min(a, b));
	const last = readings.reduce((a, b) => Math.max(a, b));
	// Bought later than the first snapshot: the snapshots would include someone else's km.
	if (bought > first) return undefined;

	const km = last - bought;
	const untrackedKm = first - bought;
	const untrackedKwh = (untrackedKm * ownership.kwhPer100) / 100;
	const tripKm = trips.reduce((sum, trip) => sum + trip.distanceKm, 0);
	const tripKwh = trips.reduce((sum, trip) => sum + trip.netKwh, 0);
	const knownKm = untrackedKm + tripKm;
	const spent = entries.reduce((sum, entry) => sum + (entry.cost?.total ?? 0), 0);
	return {
		km,
		untrackedKm,
		untrackedKwh,
		firstOdometerKm: first,
		kwhPer100: knownKm > 0 ? ((untrackedKwh + tripKwh) / knownKm) * 100 : undefined,
		spent,
		spentPer100: km > 0 ? (spent / km) * 100 : undefined
	};
}
