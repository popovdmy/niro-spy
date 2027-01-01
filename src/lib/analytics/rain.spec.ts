import { describe, expect, it } from 'vitest';
import { findRain, parseRain, rainPhase } from './rain';

const HOUR = 3.6e6;
const at = (hour: number, minute = 0) => Date.UTC(2027, 0, 1, hour, minute);
const slots = (from: number, ...conditions: string[]) =>
	conditions.map((condition, i) => ({
		datetime: new Date(at(from + i)).toISOString(),
		condition,
		precipitation: condition === 'rainy' ? 1.2 : 0
	}));

describe('rain warning', () => {
	it('joins the rain of this moment with the forecast', () => {
		const rain = findRain('rainy', slots(19, 'rainy', 'rainy', 'cloudy', 'cloudy'), at(18, 42));
		expect(rain).toEqual({ from: at(18), until: at(21), mm: 2.4 });
		expect(rainPhase(rain, at(18, 42))).toBe('now');
		expect(rainPhase(rain, at(21))).toBeUndefined();
	});

	it('is the same from poll to poll within an hour', () => {
		const forecast = slots(19, 'rainy', 'cloudy');
		expect(findRain('rainy', forecast, at(18, 10))).toEqual(
			findRain('rainy', forecast, at(18, 50))
		);
	});

	it('warns two hours ahead, not earlier', () => {
		const rain = findRain('cloudy', slots(18, 'cloudy', 'cloudy', 'cloudy', 'rainy'), at(18));
		expect(rain).toMatchObject({ from: at(21), until: at(22) });
		expect(rainPhase(rain, at(18))).toBeUndefined();
		expect(rainPhase(rain, at(19))).toBe('soon');
	});

	it('a dry hour does not split the rain, two do', () => {
		const until = (...c: string[]) => findRain('rainy', slots(18, ...c), at(18))!.until;
		expect(until('rainy', 'cloudy', 'rainy', 'cloudy')).toBe(at(21));
		expect(until('rainy', 'cloudy', 'cloudy', 'rainy')).toBe(at(19));
	});

	it('rain before the end of the charge is announced at once', () => {
		const rain = { from: at(33), until: at(35), duringCharge: true };
		expect(rainPhase(rain, at(18))).toBe('soon');
		expect(rainPhase({ ...rain, duringCharge: undefined }, at(18))).toBeUndefined();
		expect(parseRain({ rain })).toEqual(rain);
	});

	it('no rain, dry snow or rain in three days: nothing', () => {
		expect(findRain('cloudy', slots(18, 'cloudy', 'snowy'), at(18))).toBeUndefined();
		expect(
			findRain('cloudy', [{ datetime: new Date(at(18 + 60)), condition: 'rainy' }], at(18))
		).toBeUndefined();
	});

	it('works without a forecast and marks a storm', () => {
		expect(findRain('lightning-rainy', [], at(18, 5))).toEqual({
			from: at(18),
			until: at(19),
			storm: true
		});
	});

	it('reads only a valid block', () => {
		const rain = { from: at(18), until: at(18) + HOUR, mm: 1 };
		expect(parseRain({ rain })).toEqual(rain);
		expect(parseRain({ rain: { from: 'x', until: 2 } })).toBeUndefined();
		expect(parseRain({ rain: { from: 2, until: 1 } })).toBeUndefined();
		expect(parseRain({})).toBeUndefined();
	});
});
