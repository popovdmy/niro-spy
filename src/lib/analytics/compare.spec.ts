import { describe, expect, it } from 'vitest';
import { compareCosts, DEFAULT_COMPARISON, winterMonths } from './compare';
import { DEFAULT_TARIFF } from './tariff';

describe('compareCosts', () => {
	const rows = compareCosts(DEFAULT_COMPARISON, DEFAULT_TARIFF, 0.875);
	const by = (key: string) => rows.find((row) => row.key === key)!;

	it('home charging at the night and day rates (Electrohold, 87.5 % measured)', () => {
		expect(by('homeNight').summer).toBeCloseTo(1.58, 2);
		expect(by('homeNight').winter).toBeCloseTo(2.31, 2);
		expect(by('homeDay').summer).toBeCloseTo(2.64, 2);
		expect(by('homeDay').winter).toBeCloseTo(3.88, 2);
	});

	it('public charger: price plus the connection fee spread over a 30 kWh charge', () => {
		expect(by('public').summer).toBeCloseTo(4.17 + 0.13, 2);
		expect(by('public').winter).toBeCloseTo(6.11 + 0.2, 2);
	});

	it('LPG and petrol per 100 km', () => {
		expect(by('lpg').winter).toBeCloseTo(7.2, 6);
		expect(by('petrol').winter).toBe(18.5);
	});

	it('a year weighs winter by the months of the winter tariff', () => {
		expect(winterMonths(DEFAULT_TARIFF)).toBe(5);
		expect(by('petrol').yearly).toBeCloseTo((150 * (17 * 7 + 18.5 * 5)) / 12, 6);
		expect(by('lpg').yearly).toBeCloseTo(1080, 6);
	});

	it('the measured day/night mix is shown only when known', () => {
		expect(rows.some((row) => row.key === 'homeMix')).toBe(false);
		const mix = compareCosts(DEFAULT_COMPARISON, DEFAULT_TARIFF, 0.875, 0.12);
		expect(mix.find((row) => row.key === 'homeMix')!.winter).toBeCloseTo((22 / 0.875) * 0.12, 6);
	});
});
