/**
 * Fuelio-style report for any period: charges, spending, price per kWh, consumption,
 * cost per km and distance — with the previous period of the same length for comparison.
 */
import { getValue, type Snapshot } from './snapshot';
import { measuredEfficiency, type ChargeEntry, type StatsSettings, type TripEntry } from './stats';
import type { Segment } from './timeline';

const DAY = 24 * 3.6e6;
const AVG_MONTH_DAYS = 30.44;

export type Period = { from: number; to: number };

export type PeriodPreset =
	| 'thisMonth'
	| 'lastMonth'
	| 'last30'
	| 'thisYear'
	| 'lastYear'
	| 'all'
	| 'custom';

export const PRESET_LABELS: Record<PeriodPreset, string> = {
	thisMonth: 'Этот месяц',
	lastMonth: 'Прошлый месяц',
	last30: '30 дней',
	thisYear: 'Этот год',
	lastYear: 'Прошлый год',
	all: 'Всё время',
	custom: 'Свой период'
};

/** Local-time period for a preset (`to` is exclusive). */
export function presetPeriod(
	preset: Exclude<PeriodPreset, 'custom'>,
	now: number,
	firstAt = now
): Period {
	const date = new Date(now);
	const y = date.getFullYear();
	const m = date.getMonth();
	switch (preset) {
		case 'thisMonth':
			return { from: new Date(y, m, 1).getTime(), to: new Date(y, m + 1, 1).getTime() };
		case 'lastMonth':
			return { from: new Date(y, m - 1, 1).getTime(), to: new Date(y, m, 1).getTime() };
		case 'last30':
			return { from: now - 30 * DAY, to: now };
		case 'thisYear':
			return { from: new Date(y, 0, 1).getTime(), to: new Date(y + 1, 0, 1).getTime() };
		case 'lastYear':
			return { from: new Date(y - 1, 0, 1).getTime(), to: new Date(y, 0, 1).getTime() };
		case 'all':
			return { from: Math.min(firstAt, now), to: now + 1 };
	}
}

/**
 * The period right before, of the same length. Calendar months and years stay calendar
 * (December → November, 2026 → 2025), other periods shift by their length.
 */
export function previousPeriod(period: Period): Period {
	const from = new Date(period.from);
	const to = new Date(period.to);
	const isMonthStart = (d: Date) =>
		d.getDate() === 1 && d.getHours() === 0 && d.getMinutes() === 0 && d.getSeconds() === 0;
	if (isMonthStart(from) && isMonthStart(to)) {
		const months = (to.getFullYear() - from.getFullYear()) * 12 + (to.getMonth() - from.getMonth());
		return {
			from: new Date(from.getFullYear(), from.getMonth() - months, 1).getTime(),
			to: period.from
		};
	}
	return { from: period.from - (period.to - period.from), to: period.from };
}

const inPeriod = (ms: number, period: Period) => ms >= period.from && ms < period.to;

const extreme = <T>(items: T[], value: (item: T) => number, pick: 'min' | 'max') =>
	items.reduce<T | undefined>((best, item) => {
		if (!best) return item;
		return pick === 'min'
			? value(item) < value(best)
				? item
				: best
			: value(item) > value(best)
				? item
				: best;
	}, undefined);

/** Error band of an estimated charge (BMS energy ÷ efficiency) and of a recovered trip. */
export const CHARGE_ERROR = 0.1;
export const TRIP_ERROR = 0.03;
export const errorLabel = (error: number) => (error > TRIP_ERROR ? '±5–10 %' : '±2–3 %');

/** How much of a figure rests on estimates rather than measurements. */
export type Accuracy = {
	/** Items behind the figure that are estimates, out of all of them. */
	estimated: number;
	total: number;
	/** Share of the figure's weight (kWh, €, km) that is estimated, 0…1. */
	share: number;
	/** Upper error bound of the estimated items, as a fraction. */
	error?: number;
};

function accuracy<T>(
	items: T[],
	isEstimated: (item: T) => boolean,
	weight: (item: T) => number,
	error: number
): Accuracy {
	const estimated = items.filter(isEstimated);
	const all = items.reduce((sum, item) => sum + weight(item), 0);
	const part = estimated.reduce((sum, item) => sum + weight(item), 0);
	return {
		estimated: estimated.length,
		total: items.length,
		share: all > 0 ? part / all : 0,
		error: estimated.length ? error : undefined
	};
}

/** A figure computed from two others (e.g. cost per km = consumption × price). */
function combine(a: Accuracy, b: Accuracy): Accuracy {
	return {
		estimated: a.estimated + b.estimated,
		total: a.total + b.total,
		share: Math.max(a.share, b.share),
		error:
			a.error === undefined ? b.error : b.error === undefined ? a.error : Math.max(a.error, b.error)
	};
}

export type Report = {
	period: Period;
	/** Days covered so far (a current month counts only elapsed days). */
	days: number;
	charges: {
		count: number;
		home: number;
		public: number;
		estimated: number;
		gridKwh: number;
		batteryKwh: number;
		smallest?: ChargeEntry;
		largest?: ChargeEntry;
		/** Home charging: share of energy at the night rate. */
		nightShare?: number;
	};
	spend: {
		total: number;
		home: number;
		public: number;
		/** Saved by night charging compared to the day rate (home). */
		savings: number;
		cheapest?: ChargeEntry;
		priciest?: ChargeEntry;
		perDay?: number;
		perMonth?: number;
	};
	price: {
		/** Average paid per kWh from the grid at home. */
		home?: number;
		public?: number;
		best?: ChargeEntry;
		worst?: ChargeEntry;
	};
	consumption: {
		/** Distance-weighted kWh/100 km over driving in the period. */
		avg?: number;
		best?: TripEntry;
		worst?: TripEntry;
		trips: number;
		/** Charging efficiency used for costs (measured in the period, else overall). */
		efficiency: number;
	};
	costPerKm: { avg?: number; best?: number; worst?: number };
	distance: {
		km: number;
		odometer?: number;
		perDay?: number;
		perMonth?: number;
	};
	/** Which figures rest on estimates. */
	accuracy: {
		/** Grid kWh. */
		charges: Accuracy;
		spend: Accuracy;
		/** Average home price per kWh. */
		price: Accuracy;
		consumption: Accuracy;
		costPerKm: Accuracy;
	};
};

export type ReportInput = {
	entries: ChargeEntry[];
	trips: TripEntry[];
	segments: Segment[];
	snapshots: Snapshot[];
	settings: StatsSettings;
	now?: number;
};

/** Trips shorter than this make "best/worst consumption" meaningless. */
const MIN_TRIP_KM_FOR_EXTREMES = 5;

export function buildReport(input: ReportInput, period: Period): Report {
	const { entries, trips, segments, snapshots, settings } = input;
	const now = input.now ?? Date.now();
	const days = Math.max(0, (Math.min(period.to, now) - period.from) / DAY);

	const charges = entries.filter(
		(entry) => inPeriod(entry.endAt, period) && entry.gridKwh !== undefined
	);
	const homeCharges = charges.filter((entry) => entry.location !== 'public');
	const publicCharges = charges.filter((entry) => entry.location === 'public');
	const priced = charges.filter((entry) => entry.cost);

	const sum = (items: ChargeEntry[], value: (entry: ChargeEntry) => number | undefined) =>
		items.reduce((total, entry) => total + (value(entry) ?? 0), 0);

	const homeKwh = sum(homeCharges, (entry) => entry.gridKwh);
	const homeNightKwh = sum(homeCharges, (entry) => entry.cost?.nightKwh);
	const homeCost = sum(homeCharges, (entry) => entry.cost?.total);
	const publicKwh = sum(publicCharges, (entry) => entry.gridKwh);
	const publicCost = sum(publicCharges, (entry) => entry.cost?.total);
	const total = homeCost + publicCost;

	const periodTrips = trips.filter((trip) => inPeriod(trip.segment.end.createdAt, period));
	const tripKm = periodTrips.reduce((km, trip) => km + trip.distanceKm, 0);
	const tripKwh = periodTrips.reduce((kwh, trip) => kwh + trip.netKwh, 0);
	const avgConsumption = tripKm > 0 ? (tripKwh / tripKm) * 100 : undefined;
	const longTrips = periodTrips.filter((trip) => trip.distanceKm >= MIN_TRIP_KM_FOR_EXTREMES);

	const efficiency =
		measuredEfficiency(charges) ??
		measuredEfficiency(entries) ??
		settings.defaultChargingEfficiency;
	const homePrice = homeKwh > 0 ? homeCost / homeKwh : undefined;
	const allKwh = homeKwh + publicKwh;
	const paidPrice =
		allKwh > 0 ? total / allKwh : (settings.tariff.dayPrice + settings.tariff.nightPrice) / 2;
	const perKm = (consumption?: number) =>
		consumption !== undefined ? (consumption / 100 / efficiency) * paidPrice : undefined;

	const best = extreme(longTrips, (trip) => trip.consumption, 'min');
	const worst = extreme(longTrips, (trip) => trip.consumption, 'max');

	const km = segments
		.filter(
			(segment) =>
				(segment.type === 'driving' || segment.type === 'mixed') &&
				inPeriod(segment.end.createdAt, period)
		)
		.reduce((total, segment) => total + segment.distanceKm, 0);
	const odometer = snapshots
		.filter(
			(snapshot) => snapshot.createdAt < period.to && getValue(snapshot, 'odometerKm') !== undefined
		)
		.reduce<
			Snapshot | undefined
		>((latest, snapshot) => (!latest || snapshot.createdAt > latest.createdAt ? snapshot : latest), undefined);

	const isEstimatedCharge = (entry: ChargeEntry) => entry.gridEstimated;
	const chargesAccuracy = accuracy(
		charges,
		isEstimatedCharge,
		(entry) => entry.gridKwh ?? 0,
		CHARGE_ERROR
	);
	const consumptionAccuracy = accuracy(
		periodTrips,
		(trip) => trip.estimated !== undefined,
		(trip) => trip.distanceKm,
		TRIP_ERROR
	);
	const spendAccuracy = accuracy(
		priced,
		isEstimatedCharge,
		(entry) => entry.cost?.total ?? 0,
		CHARGE_ERROR
	);

	const perDay = (value: number) => (days >= 1 ? value / days : undefined);
	const perMonth = (value: number) => {
		const daily = perDay(value);
		return daily !== undefined ? daily * AVG_MONTH_DAYS : undefined;
	};

	return {
		period,
		days,
		charges: {
			count: charges.length,
			home: homeCharges.length,
			public: publicCharges.length,
			estimated: charges.filter((entry) => entry.gridEstimated).length,
			gridKwh: homeKwh + publicKwh,
			batteryKwh: sum(charges, (entry) => entry.batteryKwh),
			smallest: extreme(charges, (entry) => entry.gridKwh!, 'min'),
			largest: extreme(charges, (entry) => entry.gridKwh!, 'max'),
			nightShare: homeKwh > 0 ? homeNightKwh / homeKwh : undefined
		},
		spend: {
			total,
			home: homeCost,
			public: publicCost,
			savings: homeKwh * settings.tariff.dayPrice - homeCost,
			cheapest: extreme(priced, (entry) => entry.cost!.total, 'min'),
			priciest: extreme(priced, (entry) => entry.cost!.total, 'max'),
			perDay: perDay(total),
			perMonth: perMonth(total)
		},
		price: {
			home: homePrice,
			public: publicKwh > 0 ? publicCost / publicKwh : undefined,
			best: extreme(priced, (entry) => entry.cost!.pricePerKwh, 'min'),
			worst: extreme(priced, (entry) => entry.cost!.pricePerKwh, 'max')
		},
		consumption: {
			avg: avgConsumption,
			best,
			worst,
			trips: periodTrips.length,
			efficiency
		},
		costPerKm: {
			avg: perKm(avgConsumption),
			best: perKm(best?.consumption),
			worst: perKm(worst?.consumption)
		},
		distance: {
			km,
			odometer: odometer ? getValue(odometer, 'odometerKm') : undefined,
			perDay: perDay(km),
			perMonth: perMonth(km)
		},
		accuracy: {
			charges: chargesAccuracy,
			spend: spendAccuracy,
			price: accuracy(homeCharges, isEstimatedCharge, (entry) => entry.gridKwh ?? 0, CHARGE_ERROR),
			consumption: consumptionAccuracy,
			costPerKm: combine(consumptionAccuracy, spendAccuracy)
		}
	};
}

/** Relative change, for comparison arrows. Undefined when there is nothing to compare. */
export function change(current: number | undefined, previous: number | undefined) {
	if (current === undefined || previous === undefined || previous === 0) return undefined;
	return (current - previous) / Math.abs(previous);
}

export type JournalItem =
	| { kind: 'charge'; at: number; charge: ChargeEntry }
	| { kind: 'trip'; at: number; trip: TripEntry };

/** Charges and trips of the period in one feed, newest first (like Fuelio's log). */
export function buildJournal(
	entries: ChargeEntry[],
	trips: TripEntry[],
	period: Period
): JournalItem[] {
	return [
		...entries
			.filter((charge) => inPeriod(charge.endAt, period))
			.map((charge) => ({ kind: 'charge' as const, at: charge.endAt, charge })),
		...trips
			.filter((trip) => inPeriod(trip.segment.end.createdAt, period))
			.map((trip) => ({ kind: 'trip' as const, at: trip.segment.end.createdAt, trip }))
	].sort((a, b) => b.at - a.at);
}
