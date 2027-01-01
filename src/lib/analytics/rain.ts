/**
 * Rain warning: the current or the next rain at home, from the Home Assistant weather entity.
 * The add-on computes it and writes it next to the wallbox sessions; the app only shows it,
 * so the phone asks no weather service and sends its location nowhere.
 */

/** One spell of rain. It carries its own validity: outside `from`–`until` there is no rain. */
export type Rain = {
	from: number;
	until: number;
	/** Expected precipitation of the whole spell, mm. */
	mm?: number;
	storm?: boolean;
	/** It starts before the charge going on ends: warn now, however far it is. */
	duringCharge?: boolean;
};

export type ForecastSlot = {
	datetime?: unknown;
	condition?: unknown;
	precipitation?: unknown;
};

const HOUR = 3.6e6;
const WET = new Set(['rainy', 'pouring', 'lightning-rainy', 'snowy-rainy', 'hail']);
const STORM = new Set(['lightning', 'lightning-rainy']);
/** As far as the hourly forecast goes: a slow charge can take most of a day. */
const AHEAD_MS = 48 * HOUR;
/** "Rain soon": warn this long before it starts. */
export const RAIN_SOON_MS = 2 * HOUR;

const floorHour = (ms: number) => Math.floor(ms / HOUR) * HOUR;
const isWet = (condition: unknown) => WET.has(String(condition)) || STORM.has(String(condition));

/** The rain going on now or starting within two days; a dry hour in between does not end it. */
export function findRain(
	condition: unknown,
	forecast: ForecastSlot[],
	now = Date.now()
): Rain | undefined {
	const slots = forecast
		.map((slot) => ({
			at: Date.parse(String(slot.datetime)),
			wet: isWet(slot.condition),
			storm: STORM.has(String(slot.condition)),
			mm: typeof slot.precipitation === 'number' ? slot.precipitation : 0
		}))
		.filter((slot) => Number.isFinite(slot.at) && slot.at + HOUR > now)
		.sort((a, b) => a.at - b.at);
	// The entity knows the weather of this moment better than the hourly forecast. Whole hours
	// keep the result the same from poll to poll.
	const wetNow = isWet(condition);
	if (wetNow)
		slots.unshift({
			at: floorHour(now),
			wet: true,
			storm: STORM.has(String(condition)),
			mm: 0
		});

	let rain: (Rain & { mm: number }) | undefined;
	for (const slot of slots) {
		if (!slot.wet) continue;
		if (!rain) {
			if (slot.at > now + AHEAD_MS) return undefined;
			rain = { from: slot.at, until: slot.at + HOUR, mm: slot.mm };
		} else {
			if (slot.at > rain.until + HOUR) break;
			rain.until = Math.max(rain.until, slot.at + HOUR);
			rain.mm += slot.mm;
		}
		if (slot.storm) rain.storm = true;
	}
	if (!rain) return undefined;
	const { mm, ...rest } = rain;
	return mm > 0 ? { ...rest, mm: Math.round(mm * 10) / 10 } : rest;
}

export type RainPhase = 'now' | 'soon';

/** Whether to warn at this moment. */
export function rainPhase(rain: Rain | undefined, now = Date.now()): RainPhase | undefined {
	if (!rain || now >= rain.until) return undefined;
	if (now >= rain.from) return 'now';
	return rain.duringCharge || rain.from - now <= RAIN_SOON_MS ? 'soon' : undefined;
}

const isTime = (value: unknown): value is number =>
	typeof value === 'number' && Number.isFinite(value);

/** The rain block of the exchange file, if it has a valid one. */
export function parseRain(data: unknown): Rain | undefined {
	const rain = (data as { rain?: Partial<Rain> } | undefined)?.rain;
	if (!rain || !isTime(rain.from) || !isTime(rain.until) || rain.until <= rain.from)
		return undefined;
	return {
		from: rain.from,
		until: rain.until,
		...(isTime(rain.mm) ? { mm: rain.mm } : {}),
		...(rain.storm === true ? { storm: true } : {}),
		...(rain.duringCharge === true ? { duringCharge: true } : {})
	};
}
