/**
 * What 100 km and a year of driving cost on electricity, petrol and LPG.
 *
 * Electric consumption is what the car takes from its battery (as OBD and the dashboard show
 * it); the grid gives more, by the charging efficiency.
 */
import type { TariffConfig } from './tariff';

export type ComparisonSettings = {
	yearlyKm: number;
	/** kWh/100 km from the battery. */
	summerKwhPer100: number;
	winterKwhPer100: number;
	/** What a petrol car costs per 100 km. */
	petrolSummerPer100: number;
	petrolWinterPer100: number;
	lpgLitresPer100: number;
	lpgPricePerLitre: number;
	publicPricePerKwh: number;
	/** Per charge, whatever the energy. */
	publicSessionFee: number;
	/** Typical energy of one public charge, kWh: spreads the fee. */
	publicSessionKwh: number;
	/** Public chargers are not measured: a usual AC value. */
	publicEfficiency: number;
};

export const DEFAULT_COMPARISON: ComparisonSettings = {
	yearlyKm: 15000,
	summerKwhPer100: 15,
	winterKwhPer100: 22,
	petrolSummerPer100: 17,
	petrolWinterPer100: 18.5,
	lpgLitresPer100: 9,
	lpgPricePerLitre: 0.8,
	publicPricePerKwh: 0.25,
	publicSessionFee: 0.24,
	publicSessionKwh: 30,
	publicEfficiency: 0.9
};

export type ComparisonRow = {
	key: 'homeNight' | 'homeMix' | 'homeDay' | 'public' | 'lpg' | 'petrol';
	label: string;
	electric: boolean;
	summer: number;
	winter: number;
	yearly: number;
};

/** Months (of 12) in the winter schedule of the tariff. */
export function winterMonths(tariff: TariffConfig) {
	const { winterFromMonth: from, winterToMonth: to } = tariff;
	return from <= to ? to - from + 1 : 12 - from + 1 + to;
}

export function compareCosts(
	settings: ComparisonSettings,
	tariff: TariffConfig,
	/** Home charging efficiency (measured). */
	homeEfficiency: number,
	/** Average paid per grid kWh at home, if measured: the real day/night mix. */
	homePricePerKwh?: number
): ComparisonRow[] {
	const winterShare = winterMonths(tariff) / 12;
	const yearly = (summer: number, winter: number) =>
		(settings.yearlyKm / 100) * (summer * (1 - winterShare) + winter * winterShare);
	const row = (
		key: ComparisonRow['key'],
		label: string,
		electric: boolean,
		summer: number,
		winter: number
	): ComparisonRow => ({ key, label, electric, summer, winter, yearly: yearly(summer, winter) });
	const home = (price: number) => (kwh: number) => (kwh / homeEfficiency) * price;
	const publicCost = (kwh: number) => {
		const grid = kwh / settings.publicEfficiency;
		const fee =
			settings.publicSessionKwh > 0
				? (grid / settings.publicSessionKwh) * settings.publicSessionFee
				: 0;
		return grid * settings.publicPricePerKwh + fee;
	};
	const lpg = settings.lpgLitresPer100 * settings.lpgPricePerLitre;
	const { summerKwhPer100: summer, winterKwhPer100: winter } = settings;

	const rows = [
		row(
			'homeNight',
			'Дома ночью',
			true,
			home(tariff.nightPrice)(summer),
			home(tariff.nightPrice)(winter)
		)
	];
	if (homePricePerKwh !== undefined)
		rows.push(
			row(
				'homeMix',
				'Дома, как вы заряжаете',
				true,
				home(homePricePerKwh)(summer),
				home(homePricePerKwh)(winter)
			)
		);
	rows.push(
		row('homeDay', 'Дома днём', true, home(tariff.dayPrice)(summer), home(tariff.dayPrice)(winter)),
		row('public', 'Публичная станция', true, publicCost(summer), publicCost(winter)),
		row('lpg', 'Газ', false, lpg, lpg),
		row('petrol', 'Бензин', false, settings.petrolSummerPer100, settings.petrolWinterPer100)
	);
	return rows;
}
