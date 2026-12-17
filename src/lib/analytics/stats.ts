import {
	analyzeCharging,
	nightShareFromSnapshots,
	sessionEndAt,
	sessionSource,
	sessionStartAt,
	type ChargeLocation,
	type ChargerType,
	type ChargingAnalysis,
	type SessionSource,
	type TestSession
} from './sessions';
import { getAgeMs, getCellStats, getValue, STALE_AFTER_MS, type Snapshot } from './snapshot';
import { chargingCost, isNightRate, nightShareOfInterval, type TariffConfig } from './tariff';
import { overlapShare, type Segment } from './timeline';
import type { OcppSession } from './wallbox';

export type StatsSettings = {
	tariff: TariffConfig;
	nominalCapacityKwh: number;
	defaultChargingEfficiency: number;
};

const median = (values: number[]) => {
	if (!values.length) return undefined;
	const sorted = [...values].sort((a, b) => a - b);
	const middle = Math.floor(sorted.length / 2);
	return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};

const avg = (values: (number | undefined)[]) => {
	const defined = values.filter((value): value is number => value !== undefined);
	return defined.length ? defined.reduce((a, b) => a + b, 0) / defined.length : undefined;
};

/* ------------------------------------------------------------------ */
/* Charges                                                             */
/* ------------------------------------------------------------------ */

export type ChargeEntry = {
	id: string;
	/**
	 * `detected` = found in automatic snapshots, charger kWh not entered (estimated);
	 * `ocpp` = known only from the wallbox (no car data).
	 */
	source: SessionSource | 'detected' | 'ocpp';
	/** Where the grid energy comes from. */
	gridSource?: 'ocpp' | 'charger_manual' | 'estimate' | 'receipt';
	/** Wallbox session(s) matched to this charge. */
	ocpp?: OcppSession;
	/** Wallbox-only charges: the wallbox session is over. */
	finished?: boolean;
	/** Undefined = home. */
	location?: ChargeLocation;
	chargerType?: ChargerType;
	/** Why a charge found in car data may have been a public one. */
	publicHint?: 'dc_power' | 'no_wallbox_session';
	startAt: number;
	endAt: number;
	gridKwh?: number;
	gridEstimated: boolean;
	timeSource: 'charger_times_entered' | 'bms_transitions_observed' | 'snapshot_window' | 'wallbox';
	bmsChargingAtLastSnapshot?: boolean;
	batteryKwh?: number;
	efficiency?: number;
	/** Capacity estimate, only when the SOC window is large enough and data is plausible. */
	capacity?: number;
	socStart?: number;
	socEnd?: number;
	odometer?: number;
	nightShare: number;
	nightShareSource: 'manual' | 'snapshots' | 'time';
	cost?: ReturnType<typeof chargingCost>;
	session?: TestSession;
	segment?: Segment;
	analysis?: ChargingAnalysis;
};

const inRange = (snapshots: Snapshot[], from: number, to: number) =>
	snapshots.filter((snapshot) => snapshot.createdAt > from && snapshot.createdAt < to);

/** Median efficiency of charges with a measured (not estimated) grid energy. */
export function measuredEfficiency(entries: ChargeEntry[]) {
	return median(
		entries
			.filter(
				(entry) =>
					!entry.gridEstimated && entry.efficiency !== undefined && entry.location !== 'public'
			)
			.map((entry) => entry.efficiency!)
			.filter((efficiency) => efficiency >= 0.5 && efficiency <= 1)
	);
}

/** Median grid power (kWh from grid / hours) of charges longer than one hour. */
export function measuredPowerKw(entries: ChargeEntry[]) {
	return median(
		entries
			.filter(
				(entry) =>
					!entry.gridEstimated &&
					entry.location !== 'public' &&
					entry.gridKwh &&
					entry.endAt - entry.startAt > 3.6e6
			)
			.map((entry) => entry.gridKwh! / ((entry.endAt - entry.startAt) / 3.6e6))
			.filter((power) => power > 0.5 && power < 25)
	);
}

export function buildChargeEntries(
	sessions: TestSession[],
	segments: Segment[],
	snapshots: Snapshot[],
	settings: StatsSettings
): ChargeEntry[] {
	const { tariff, nominalCapacityKwh } = settings;
	const autoSnapshots = snapshots.filter((snapshot) => snapshot.kind === 'auto');

	const recorded: ChargeEntry[] = [];
	for (const session of sessions) {
		if (session.kind !== 'charging') continue;
		const startAt = sessionStartAt(session);
		const endAt = sessionEndAt(session);
		if (endAt === undefined) continue;

		const analysis = analyzeCharging(
			session,
			tariff,
			nominalCapacityKwh,
			inRange(autoSnapshots, startAt, endAt)
		);
		if (!analysis.done) continue;

		const plausibleCapacity =
			analysis.capacityBms !== undefined &&
			(analysis.socBmsDelta ?? 0) >= 20 &&
			!analysis.warnings.includes('capacityAboveNominal') &&
			!analysis.warnings.includes('counterDecreased');

		recorded.push({
			id: session.id,
			source: sessionSource(session),
			startAt,
			endAt,
			gridKwh: analysis.gridKwh,
			gridEstimated: analysis.gridEstimated,
			gridSource:
				session.location === 'public'
					? analysis.gridEstimated
						? 'estimate'
						: 'receipt'
					: analysis.gridKwh !== undefined
						? analysis.gridEstimated
							? 'estimate'
							: 'charger_manual'
						: undefined,
			location: session.location,
			chargerType: session.chargerType,
			timeSource:
				(session.chargeStartedAt !== undefined || !session.start) &&
				(session.chargeEndedAt !== undefined || !session.end)
					? 'charger_times_entered'
					: 'snapshot_window',
			batteryKwh: analysis.batteryKwh,
			efficiency: analysis.efficiency,
			capacity: plausibleCapacity ? analysis.capacityBms : undefined,
			socStart: getValue(session.start, 'socDisplay') ?? session.socStart,
			socEnd: getValue(session.end, 'socDisplay') ?? session.socEnd,
			odometer: getValue(session.end, 'odometerKm') ?? session.odometer,
			nightShare: analysis.nightShare,
			nightShareSource: analysis.nightShareSource,
			cost: analysis.cost,
			session,
			analysis
		});
	}

	const efficiency = measuredEfficiency(recorded) ?? settings.defaultChargingEfficiency;

	const detected: ChargeEntry[] = segments
		.filter((segment) => segment.type === 'charging')
		.filter(
			(segment) =>
				!recorded.some(
					(entry) =>
						overlapShare(
							segment.start.createdAt,
							segment.end.createdAt,
							entry.session?.start?.createdAt ?? entry.startAt,
							entry.session?.end?.createdAt ?? entry.endAt
						) > 0.3
				)
		)
		.map((segment) => {
			const observedStart = segment.points.find((point) => point.reason === 'chargingStarted');
			const observedEnd = segment.points.find((point) => point.reason === 'chargingStopped');
			const observed =
				observedStart && observedEnd && observedStart.createdAt < observedEnd.createdAt;
			const startAt = observed ? observedStart.createdAt : segment.start.createdAt;
			const endAt = observed ? observedEnd.createdAt : segment.end.createdAt;
			const gridKwh = segment.batteryKwh / efficiency;
			const flagAge = getAgeMs(segment.end, 'isBatteryCharging');
			const snapshotShare = nightShareFromSnapshots(segment.points, tariff);
			const nightShare = snapshotShare ?? nightShareOfInterval(startAt, endAt, tariff);
			const socBmsDelta =
				(getValue(segment.end, 'socBms') ?? 0) - (getValue(segment.start, 'socBms') ?? 0);
			const capacity = socBmsDelta >= 20 ? segment.batteryKwh / (socBmsDelta / 100) : undefined;

			// Home sockets give a few kW; more than 11 kW is a DC fast charger.
			const maxChargeKw = Math.max(
				0,
				...segment.points.map((point) => -(getValue(point, 'batteryPower') ?? 0) / 1000)
			);
			const dc = maxChargeKw > 11;

			return {
				id: `detected-${segment.start.id}`,
				source: 'detected' as const,
				chargerType: dc ? ('DC' as const) : undefined,
				publicHint: dc ? ('dc_power' as const) : undefined,
				startAt,
				endAt,
				gridKwh,
				gridEstimated: true,
				timeSource: observed ? ('bms_transitions_observed' as const) : ('snapshot_window' as const),
				batteryKwh: segment.batteryKwh,
				bmsChargingAtLastSnapshot:
					flagAge !== undefined && flagAge >= 0 && flagAge <= STALE_AFTER_MS
						? Boolean(getValue(segment.end, 'isBatteryCharging'))
						: undefined,
				capacity: capacity && capacity <= nominalCapacityKwh * 1.05 ? capacity : undefined,
				socStart: getValue(segment.start, 'socDisplay'),
				socEnd: getValue(segment.end, 'socDisplay'),
				odometer: getValue(segment.end, 'odometerKm'),
				nightShare,
				nightShareSource: snapshotShare !== undefined ? ('snapshots' as const) : ('time' as const),
				cost: chargingCost(gridKwh, nightShare, tariff),
				segment
			};
		});

	return [...recorded, ...detected].sort((a, b) => b.endAt - a.endAt);
}

/* ------------------------------------------------------------------ */
/* Trips                                                               */
/* ------------------------------------------------------------------ */

export type TripEntry = {
	segment: Segment;
	/**
	 * The interval also contained a home charge: the trip is what is left after removing the
	 * wallbox energy × charging efficiency (an estimate, ± a few %).
	 */
	estimated?: { chargedGridKwh: number; efficiency: number };
	distanceKm: number;
	netKwh: number;
	consumption: number;
	regenKwh: number;
	ambientTemp?: number;
	batteryTemp?: number;
};

/** Driving segments with at least `minKm` km, with consumption and temperatures. */
export function buildTripEntries(segments: Segment[], minKm = 1): TripEntry[] {
	return segments
		.filter((segment) => segment.type === 'driving' && segment.distanceKm >= minKm)
		.map((segment) => {
			const netKwh = -segment.batteryKwh;
			return {
				segment,
				distanceKm: segment.distanceKm,
				netKwh,
				consumption: (netKwh / segment.distanceKm) * 100,
				regenKwh: segment.charged,
				ambientTemp: avg(segment.points.map((point) => getValue(point, 'ambientTemperature'))),
				batteryTemp: avg(segment.points.map((point) => getValue(point, 'batteryMinTemp')))
			};
		})
		.sort((a, b) => b.segment.end.createdAt - a.segment.end.createdAt);
}

export const TEMPERATURE_BUCKETS = [
	{ label: 'ниже −5 °C', min: -Infinity, max: -5 },
	{ label: '−5…0 °C', min: -5, max: 0 },
	{ label: '0…10 °C', min: 0, max: 10 },
	{ label: '10…20 °C', min: 10, max: 20 },
	{ label: '20…30 °C', min: 20, max: 30 },
	{ label: 'выше 30 °C', min: 30, max: Infinity }
];

/** Distance-weighted consumption per outside-temperature bucket. */
export function consumptionByTemperature(trips: TripEntry[]) {
	return TEMPERATURE_BUCKETS.map((bucket) => {
		const inBucket = trips.filter(
			(trip) =>
				trip.ambientTemp !== undefined &&
				trip.ambientTemp >= bucket.min &&
				trip.ambientTemp < bucket.max
		);
		const km = inBucket.reduce((sum, trip) => sum + trip.distanceKm, 0);
		const kwh = inBucket.reduce((sum, trip) => sum + trip.netKwh, 0);
		return {
			...bucket,
			trips: inBucket.length,
			km,
			consumption: km > 0 ? (kwh / km) * 100 : undefined
		};
	}).filter((bucket) => bucket.trips > 0);
}

/* ------------------------------------------------------------------ */
/* Monthly statistics                                                  */
/* ------------------------------------------------------------------ */

export const monthKey = (ms: number) => {
	const date = new Date(ms);
	return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
};

export type PeriodStats = {
	key: string;
	charges: number;
	estimatedCharges: number;
	/** Grid kWh / € of charges whose grid energy is an estimate (no wallbox or manual reading). */
	estimatedKwh: number;
	estimatedCost: number;
	/** Driving km of trips recovered from intervals with a charge (estimates). */
	estimatedTripKm: number;
	gridKwh: number;
	nightKwh: number;
	/** Everything spent on charging, home and public. */
	cost: number;
	/** Home charging only (grid kWh, night share and average price are home only). */
	homeCost: number;
	publicCharges: number;
	publicKwh: number;
	publicCost: number;
	/** How much cheaper than charging everything at the day rate (home). */
	savings: number;
	avgPrice?: number;
	km: number;
	drivingKm: number;
	drivingKwh: number;
	consumption?: number;
	/** Consumption-based: kWh/100 km ÷ efficiency × average price. */
	costPer100?: number;
};

function emptyPeriod(key: string): PeriodStats {
	return {
		key,
		charges: 0,
		estimatedCharges: 0,
		estimatedKwh: 0,
		estimatedCost: 0,
		estimatedTripKm: 0,
		gridKwh: 0,
		nightKwh: 0,
		cost: 0,
		homeCost: 0,
		publicCharges: 0,
		publicKwh: 0,
		publicCost: 0,
		savings: 0,
		km: 0,
		drivingKm: 0,
		drivingKwh: 0
	};
}

function finalizePeriod(period: PeriodStats, efficiency: number, tariff: TariffConfig) {
	period.avgPrice = period.gridKwh > 0 ? period.homeCost / period.gridKwh : undefined;
	period.consumption =
		period.drivingKm > 0 ? (period.drivingKwh / period.drivingKm) * 100 : undefined;
	const price = period.avgPrice ?? (tariff.dayPrice + tariff.nightPrice) / 2;
	period.costPer100 =
		period.consumption !== undefined ? (period.consumption / efficiency) * price : undefined;
	return period;
}

export function periodStats(
	entries: ChargeEntry[],
	segments: Segment[],
	settings: StatsSettings,
	keyOf: (ms: number) => string = monthKey,
	/** Trips recovered from intervals that also contained a charge (see `tripsWithCharges`). */
	estimatedTrips: TripEntry[] = []
) {
	const efficiency = measuredEfficiency(entries) ?? settings.defaultChargingEfficiency;
	const periods = new Map<string, PeriodStats>();
	const total = emptyPeriod('total');
	const get = (key: string) => {
		if (!periods.has(key)) periods.set(key, emptyPeriod(key));
		return periods.get(key)!;
	};

	for (const entry of entries) {
		if (entry.gridKwh === undefined || !entry.cost) continue;
		for (const period of [get(keyOf(entry.endAt)), total]) {
			period.charges += 1;
			if (entry.gridEstimated) {
				period.estimatedCharges += 1;
				period.estimatedKwh += entry.gridKwh;
				period.estimatedCost += entry.cost.total;
			}
			period.cost += entry.cost.total;
			if (entry.location === 'public') {
				period.publicCharges += 1;
				period.publicKwh += entry.gridKwh;
				period.publicCost += entry.cost.total;
				continue;
			}
			period.gridKwh += entry.gridKwh;
			period.nightKwh += entry.cost.nightKwh;
			period.homeCost += entry.cost.total;
			period.savings += entry.gridKwh * settings.tariff.dayPrice - entry.cost.total;
		}
	}

	const recovered = new Set(estimatedTrips.map((trip) => trip.segment));
	for (const segment of segments) {
		if (segment.type !== 'driving' && segment.type !== 'mixed') continue;
		for (const period of [get(keyOf(segment.end.createdAt)), total]) {
			period.km += segment.distanceKm;
			if (segment.type === 'driving' && !recovered.has(segment)) {
				period.drivingKm += segment.distanceKm;
				period.drivingKwh += -segment.batteryKwh;
			}
		}
	}
	for (const trip of estimatedTrips) {
		for (const period of [get(keyOf(trip.segment.end.createdAt)), total]) {
			period.drivingKm += trip.distanceKm;
			period.drivingKwh += trip.netKwh;
			period.estimatedTripKm += trip.distanceKm;
		}
	}

	return {
		efficiency,
		periods: [...periods.values()]
			.map((period) => finalizePeriod(period, efficiency, settings.tariff))
			.sort((a, b) => b.key.localeCompare(a.key)),
		total: finalizePeriod(total, efficiency, settings.tariff)
	};
}

/* ------------------------------------------------------------------ */
/* Battery health                                                      */
/* ------------------------------------------------------------------ */

export type CapacityPoint = { t: number; capacity: number; source: 'charging' | 'trip' };

export function capacityTrend(entries: ChargeEntry[], segments: Segment[]): CapacityPoint[] {
	const fromCharges = entries
		.filter((entry) => entry.capacity !== undefined)
		.map((entry) => ({ t: entry.endAt, capacity: entry.capacity!, source: 'charging' as const }));

	const fromTrips: CapacityPoint[] = [];
	for (const segment of segments) {
		if (segment.type !== 'driving') continue;
		const socDelta =
			(getValue(segment.start, 'socBms') ?? NaN) - (getValue(segment.end, 'socBms') ?? NaN);
		const capacity = -segment.batteryKwh / (socDelta / 100);
		if (socDelta >= 20 && capacity > 0)
			fromTrips.push({ t: segment.end.createdAt, capacity, source: 'trip' });
	}

	return [...fromCharges, ...fromTrips].sort((a, b) => a.t - b.t);
}

/** Cell spread (mV) per snapshot: from all cell voltages, or max − min cell voltage fields. */
export function cellSpreadSeries(snapshots: Snapshot[]) {
	return snapshots
		.map((snapshot) => {
			const stats = getCellStats(snapshot);
			const max = getValue(snapshot, 'batteryMaxCellVoltage');
			const min = getValue(snapshot, 'batteryMinCellVoltage');
			const spreadMv =
				stats?.spreadMv ??
				(max !== undefined && min !== undefined ? Math.round((max - min) * 1000) : undefined);
			return spreadMv === undefined
				? undefined
				: {
						t: snapshot.createdAt,
						spreadMv,
						minCellNo: stats?.min.no ?? getValue(snapshot, 'batteryMinCellVoltageNo'),
						soc: getValue(snapshot, 'socBms')
					};
		})
		.filter((point) => point !== undefined)
		.sort((a, b) => a.t - b.t);
}

/** How often each cell was reported as the minimum one (only when cells actually differ). */
export function minCellFrequency(snapshots: Snapshot[], top = 5) {
	const counts = new Map<number, number>();
	let total = 0;
	for (const point of cellSpreadSeries(snapshots)) {
		// With zero spread all cells are equal and the BMS just names cell 1.
		if (point.minCellNo === undefined || point.spreadMv <= 0) continue;
		counts.set(point.minCellNo, (counts.get(point.minCellNo) ?? 0) + 1);
		total += 1;
	}
	return {
		total,
		cells: [...counts.entries()]
			.map(([no, count]) => ({ no, count, share: count / total }))
			.sort((a, b) => b.count - a.count)
			.slice(0, top)
	};
}

/** Series of a param over all snapshots (one point per snapshot that has it). */
export function paramSeries(snapshots: Snapshot[], field: string) {
	return snapshots
		.filter((snapshot) => getValue(snapshot, field) !== undefined)
		.map((snapshot) => ({ t: snapshot.createdAt, v: getValue(snapshot, field)! }))
		.sort((a, b) => a.t - b.t);
}

/* ------------------------------------------------------------------ */
/* Parking / idle drain                                                */
/* ------------------------------------------------------------------ */

export function idleDrain(segments: Segment[], minHours = 3) {
	const items = segments
		.filter((segment) => segment.type === 'parking' && segment.durationMs >= minHours * 3.6e6)
		.map((segment) => {
			const hours = segment.durationMs / 3.6e6;
			const lossKwh = -segment.batteryKwh;
			return {
				segment,
				hours,
				lossKwh,
				perDayKwh: lossKwh / (hours / 24),
				socDelta:
					(getValue(segment.end, 'socDisplay') ?? NaN) -
					(getValue(segment.start, 'socDisplay') ?? NaN),
				aux12vStart: getValue(segment.start, 'auxBatterySoc'),
				aux12vEnd: getValue(segment.end, 'auxBatterySoc')
			};
		})
		.sort((a, b) => b.segment.end.createdAt - a.segment.end.createdAt);

	const totalHours = items.reduce((sum, item) => sum + item.hours, 0);
	const totalLoss = items.reduce((sum, item) => sum + item.lossKwh, 0);

	return { items, avgPerDayKwh: totalHours > 0 ? totalLoss / (totalHours / 24) : undefined };
}

/* ------------------------------------------------------------------ */
/* Charging planner                                                    */
/* ------------------------------------------------------------------ */

/** Next moment (≥ from) when the night rate starts; `from` itself if already night. */
export function nextNightStart(from: number, tariff: TariffConfig) {
	const STEP = 60_000;
	let t = Math.ceil(from / STEP) * STEP;
	if (isNightRate(new Date(from), tariff)) return from;
	for (let i = 0; i < 48 * 60; i++, t += STEP) {
		if (isNightRate(new Date(t), tariff)) return t;
	}
	return from;
}

/** First moment after `from` when the night rate ends. */
export function nightEndAfter(from: number, tariff: TariffConfig) {
	let t = from;
	while (isNightRate(new Date(t), tariff) && t - from < 24 * 3.6e6) t += 60_000;
	return t;
}

/** Full length of the night window (ms) in the season of `at`. */
export function nightLengthMs(at: number, tariff: TariffConfig) {
	const start = nextNightStart(at, tariff);
	// Walk back to the real start of the window if `at` is already inside it.
	let windowStart = start;
	while (isNightRate(new Date(windowStart - 60_000), tariff) && start - windowStart < 24 * 3.6e6)
		windowStart -= 60_000;
	return nightEndAfter(windowStart, tariff) - windowStart;
}

export type ChargePlanInput = {
	socNow: number;
	socTarget: number;
	capacityKwh: number;
	efficiency: number;
	powerKw: number;
	tariff: TariffConfig;
	now: number;
};

export function planCharge(input: ChargePlanInput) {
	const { socNow, socTarget, capacityKwh, efficiency, powerKw, tariff, now } = input;
	const batteryKwh = Math.max(0, ((socTarget - socNow) / 100) * capacityKwh);
	const gridKwh = efficiency > 0 ? batteryKwh / efficiency : 0;
	const durationMs = powerKw > 0 ? (gridKwh / powerKw) * 3.6e6 : 0;

	const startNow = {
		startAt: now,
		endAt: now + durationMs,
		cost: chargingCost(gridKwh, nightShareOfInterval(now, now + durationMs, tariff), tariff)
	};

	const nightStart = nextNightStart(now, tariff);
	const nightLength = nightLengthMs(nightStart, tariff);
	/** Night time left after starting at `nightStart` (less than a full night if it is night now). */
	const remainingNightMs = nightEndAfter(nightStart, tariff) - nightStart;
	const startAtNight = {
		startAt: nightStart,
		endAt: nightStart + durationMs,
		cost: chargingCost(
			gridKwh,
			nightShareOfInterval(nightStart, nightStart + durationMs, tariff),
			tariff
		)
	};

	/** Charging only during night hours, possibly over several nights. */
	const nights = nightLength > 0 ? Math.ceil(durationMs / nightLength) : undefined;
	const nightOnlyCost = gridKwh * tariff.nightPrice;
	/** How far one night gets you from the current SOC. */
	const oneNightSoc = Math.min(
		100,
		socNow + ((nightLength / 3.6e6) * powerKw * efficiency * 100) / capacityKwh
	);

	return {
		batteryKwh,
		gridKwh,
		durationMs,
		startNow,
		startAtNight,
		isNightNow: nightStart === now,
		remainingNightMs,
		nightLengthMs: nightLength,
		nights,
		nightOnlyCost,
		oneNightSoc,
		dayOnlyCost: gridKwh * tariff.dayPrice
	};
}
