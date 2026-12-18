import { describe, expect, it } from 'vitest';
import {
	chargePrices,
	measuredKwhPerPercent,
	per100Prices,
	rangeKm,
	tableConsumptions,
	windowKwh,
	type CalculatorInput
} from './calculator';
import type { ChargeEntry } from './stats';

const input: CalculatorInput = {
	consumption: 20,
	kwhPerPercent: 0.66,
	efficiency: 0.9,
	dayPrice: 0.15425,
	nightPrice: 0.09192,
	publicPrice: 0.25,
	publicSessionFee: 0.24,
	publicEfficiency: 0.9
};

describe('calculator', () => {
	it('range of a charge window (the reference table: 0.66 kWh per %)', () => {
		expect(Math.round(rangeKm(windowKwh(85, 20, input), 15))).toBe(286);
		expect(Math.round(rangeKm(windowKwh(100, 10, input), 25))).toBe(238);
		expect(Math.round(rangeKm(windowKwh(45, 20, input), 20))).toBe(83);
		expect(windowKwh(20, 80, input)).toBe(0);
	});

	it('what a charge costs: day and night at 90 %, public with one connection', () => {
		const prices = chargePrices(10, input);
		expect(prices.day).toBeCloseTo(1.71, 2);
		expect(prices.night).toBeCloseTo(1.02, 2);
		expect(prices.public).toBeCloseTo(2.78 + 0.24, 2);
		expect(chargePrices(0, input).public).toBe(0);
	});

	it('what 100 km cost', () => {
		const prices = per100Prices(15, { ...input, efficiency: 0.875 });
		expect(prices.night).toBeCloseTo(1.58, 2);
		expect(prices.day).toBeCloseTo(2.64, 2);
		expect(prices.public).toBeCloseTo(4.17, 2);
	});

	it('kWh per % from charges with a large enough SOC window', () => {
		const entry = (socStart: number, socEnd: number, batteryKwh: number) =>
			({ socStart, socEnd, batteryKwh }) as ChargeEntry;
		expect(measuredKwhPerPercent([entry(16, 62.5, 30.9), entry(50, 60, 20)])).toBeCloseTo(
			30.9 / 46.5,
			6
		);
		expect(measuredKwhPerPercent([entry(50, 60, 6)])).toBeUndefined();
	});

	it('table columns add the own consumption', () => {
		expect(tableConsumptions(21.83)).toEqual([15, 20, 21.8, 25]);
		expect(tableConsumptions(20)).toEqual([15, 20, 25]);
	});
});
