/**
 * Two-rate (day/night) electricity tariff.
 *
 * Defaults match Electrohold (Bulgaria): prices are per kWh incl. grid fees and 20% VAT.
 * Night rate: 22:00–06:00 in winter (November–March), 23:00–07:00 in summer (April–October).
 */
export type TariffConfig = {
	dayPrice: number;
	nightPrice: number;
	currency: string;
	winterNightStartHour: number;
	winterNightEndHour: number;
	summerNightStartHour: number;
	summerNightEndHour: number;
	/** First month (1–12) of the winter schedule. */
	winterFromMonth: number;
	/** Last month (1–12) of the winter schedule. */
	winterToMonth: number;
};

export const DEFAULT_TARIFF: TariffConfig = {
	dayPrice: 0.15425,
	nightPrice: 0.09192,
	currency: '€',
	winterNightStartHour: 22,
	winterNightEndHour: 6,
	summerNightStartHour: 23,
	summerNightEndHour: 7,
	winterFromMonth: 11,
	winterToMonth: 3
};

const isWinterMonth = (month: number, tariff: TariffConfig) =>
	tariff.winterFromMonth <= tariff.winterToMonth
		? month >= tariff.winterFromMonth && month <= tariff.winterToMonth
		: month >= tariff.winterFromMonth || month <= tariff.winterToMonth;

const isInHourWindow = (hour: number, start: number, end: number) =>
	start <= end ? hour >= start && hour < end : hour >= start || hour < end;

/** Whether the given moment (local time) is billed at the night rate. */
export function isNightRate(date: Date, tariff: TariffConfig = DEFAULT_TARIFF) {
	const hour = date.getHours() + date.getMinutes() / 60;
	const winter = isWinterMonth(date.getMonth() + 1, tariff);

	return winter
		? isInHourWindow(hour, tariff.winterNightStartHour, tariff.winterNightEndHour)
		: isInHourWindow(hour, tariff.summerNightStartHour, tariff.summerNightEndHour);
}

/** Share (0–1) of the interval [startMs, endMs) that falls into the night rate. */
export function nightShareOfInterval(
	startMs: number,
	endMs: number,
	tariff: TariffConfig = DEFAULT_TARIFF
) {
	if (!(endMs > startMs)) return 0;

	const STEP_MS = 60_000;
	let nightMs = 0;

	for (let t = startMs; t < endMs; t += STEP_MS) {
		const slice = Math.min(STEP_MS, endMs - t);
		if (isNightRate(new Date(t + slice / 2), tariff)) nightMs += slice;
	}

	return nightMs / (endMs - startMs);
}

export function chargingCost(gridKwh: number, nightShare: number, tariff: TariffConfig) {
	const share = Math.min(1, Math.max(0, nightShare));
	const nightKwh = gridKwh * share;
	const dayKwh = gridKwh - nightKwh;
	const dayCost = dayKwh * tariff.dayPrice;
	const nightCost = nightKwh * tariff.nightPrice;
	const total = dayCost + nightCost;

	return {
		dayKwh,
		nightKwh,
		dayCost,
		nightCost,
		total,
		pricePerKwh: gridKwh > 0 ? total / gridKwh : 0
	};
}
