import { delta } from './sessions';
import { getAgeMs, STALE_AFTER_MS, type Snapshot } from './snapshot';

/**
 * - `driving`: odometer moved, battery lost energy
 * - `charging`: car stood still and the battery gained energy
 * - `parking`: car stood still, no charging (idle drain, heater, 12 V top-up)
 * - `mixed`: odometer moved but the battery gained energy (drive + charge between two snapshots)
 */
export type SegmentType = 'driving' | 'charging' | 'parking' | 'mixed';

export type Segment = {
	type: SegmentType;
	start: Snapshot;
	end: Snapshot;
	/** All snapshots inside the segment (including start and end). */
	points: Snapshot[];
	distanceKm: number;
	/** ΔcumulativeEnergyCharged (regen + charging), kWh */
	charged: number;
	/** ΔcumulativeEnergyDischarged, kWh */
	discharged: number;
	/** Energy that stayed in the battery (charged − discharged), kWh. Negative when consuming. */
	batteryKwh: number;
	durationMs: number;
};

/** Minimum energy gain while standing still to call it charging, kWh. */
export const CHARGING_THRESHOLD_KWH = 0.3;

const usable = (snapshot: Snapshot) =>
	['cumulativeEnergyCharged', 'cumulativeEnergyDischarged', 'odometerKm'].every((field) => {
		const age = getAgeMs(snapshot, field);
		return age !== undefined && age >= 0 && age <= STALE_AFTER_MS;
	});

function classify(start: Snapshot, end: Snapshot): SegmentType | undefined {
	const km = delta(start, end, 'odometerKm')!;
	const charged = delta(start, end, 'cumulativeEnergyCharged')!;
	const discharged = delta(start, end, 'cumulativeEnergyDischarged')!;

	// Counter reset / decoding glitch: break the timeline here.
	if (charged < 0 || discharged < 0 || km < 0) return undefined;

	const gained = charged - discharged;
	if (km >= 1) return gained > CHARGING_THRESHOLD_KWH ? 'mixed' : 'driving';
	return gained > CHARGING_THRESHOLD_KWH ? 'charging' : 'parking';
}

function makeSegment(type: SegmentType, points: Snapshot[]): Segment {
	const start = points[0];
	const end = points[points.length - 1];
	const charged = delta(start, end, 'cumulativeEnergyCharged') ?? 0;
	const discharged = delta(start, end, 'cumulativeEnergyDischarged') ?? 0;

	return {
		type,
		start,
		end,
		points,
		distanceKm: delta(start, end, 'odometerKm') ?? 0,
		charged,
		discharged,
		batteryKwh: charged - discharged,
		durationMs: end.createdAt - start.createdAt
	};
}

/**
 * Splits the snapshot history into driving / charging / parking segments.
 * Consecutive intervals of the same type are merged.
 */
export function buildSegments(snapshots: Snapshot[]): Segment[] {
	const sorted = snapshots
		.filter(usable)
		.sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
	const segments: Segment[] = [];

	let currentType: SegmentType | undefined;
	let currentPoints: Snapshot[] = [];

	const flush = () => {
		if (currentType && currentPoints.length >= 2)
			segments.push(makeSegment(currentType, currentPoints));
		currentType = undefined;
		currentPoints = [];
	};

	for (let i = 1; i < sorted.length; i++) {
		const previous = sorted[i - 1];
		const next = sorted[i];
		const type = classify(previous, next);

		if (!type) {
			flush();
			continue;
		}

		// A known stop is a boundary even if each side of the stop gained
		// energy (e.g. two back-to-back charges without a parking snapshot).
		if (type !== currentType || (type === 'charging' && previous.reason === 'chargingStopped')) {
			flush();
			currentType = type;
			currentPoints = [previous];
		}
		currentPoints.push(next);
	}
	flush();

	return segments;
}

/** Overlap of [aStart, aEnd] with [bStart, bEnd] as a share of the first interval. */
export function overlapShare(aStart: number, aEnd: number, bStart: number, bEnd: number) {
	const length = aEnd - aStart;
	if (length <= 0) return aStart >= bStart && aStart <= bEnd ? 1 : 0;
	return Math.max(0, Math.min(aEnd, bEnd) - Math.max(aStart, bStart)) / length;
}
