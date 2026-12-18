/**
 * Range and cost calculator: what a charge window gives in kilometres and money.
 *
 * Consumption is what the car takes from the battery (kWh/100 km, as OBD and the dashboard
 * show it); the grid gives more, by the charging efficiency.
 */
import type { ChargeEntry } from './stats';

export type CalculatorInput = {
	/** kWh/100 km from the battery. */
	consumption: number;
	/** Battery kWh per 1 % of charge. */
	kwhPerPercent: number;
	/** Home charging efficiency, 0–1. */
	efficiency: number;
	dayPrice: number;
	nightPrice: number;
	publicPrice: number;
	publicSessionFee: number;
	publicEfficiency: number;
};

export type Prices = { night: number; day: number; public: number };

/** Battery kWh per 1 % of charge, from charges that moved the SOC by at least `minPercent`. */
export function measuredKwhPerPercent(entries: ChargeEntry[], minPercent = 20) {
	let kwh = 0;
	let percent = 0;
	for (const entry of entries) {
		if (
			entry.batteryKwh === undefined ||
			entry.socStart === undefined ||
			entry.socEnd === undefined
		)
			continue;
		const delta = entry.socEnd - entry.socStart;
		if (delta < minPercent || entry.batteryKwh <= 0) continue;
		kwh += entry.batteryKwh;
		percent += delta;
	}
	return percent > 0 ? kwh / percent : undefined;
}

export const rangeKm = (batteryKwh: number, consumption: number) =>
	consumption > 0 ? (batteryKwh / consumption) * 100 : 0;

export const windowKwh = (socFrom: number, socTo: number, input: CalculatorInput) =>
	Math.max(0, socFrom - socTo) * input.kwhPerPercent;

/** What putting `batteryKwh` into the battery costs; the public price includes one connection. */
export function chargePrices(batteryKwh: number, input: CalculatorInput): Prices {
	const grid = batteryKwh / input.efficiency;
	return {
		night: grid * input.nightPrice,
		day: grid * input.dayPrice,
		public:
			batteryKwh > 0
				? (batteryKwh / input.publicEfficiency) * input.publicPrice + input.publicSessionFee
				: 0
	};
}

/** What 100 km cost (public: price per kWh only, the connection fee is per charge). */
export function per100Prices(consumption: number, input: CalculatorInput): Prices {
	return {
		night: (consumption / input.efficiency) * input.nightPrice,
		day: (consumption / input.efficiency) * input.dayPrice,
		public: (consumption / input.publicEfficiency) * input.publicPrice
	};
}

/** Consumption columns of the reference tables: 15/20/25 and the user's own, sorted. */
export function tableConsumptions(own: number, base = [15, 20, 25]) {
	const rounded = Math.round(own * 10) / 10;
	return [...new Set([...base, ...(rounded > 0 ? [rounded] : [])])].sort((a, b) => a - b);
}

export const SOC_TO_20 = [85, 80, 75, 65, 55, 45];
export const SOC_TO_10 = [100, 85, 80, 75, 65, 55, 45];
export const ADDED_KWH = [5, 10, 15, 20, 25, 30];
