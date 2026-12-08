import { PARAMS_CONFIG } from '$lib/common/constants/common-params.constants';
import en from '$lib/i18n/locales/en.json';
import type { ParamMeta } from './snapshot';

export const fmt = (value: number | undefined, digits = 1) =>
	value === undefined || !Number.isFinite(value) ? '—' : value.toFixed(digits);

export const fmtPercent = (ratio: number | undefined, digits = 1) =>
	ratio === undefined || !Number.isFinite(ratio) ? '—' : `${(ratio * 100).toFixed(digits)}%`;

export const fmtSigned = (value: number | undefined, digits = 1) =>
	value === undefined || !Number.isFinite(value)
		? '—'
		: `${value > 0 ? '+' : ''}${value.toFixed(digits)}`;

export function fmtDuration(ms: number | undefined) {
	if (ms === undefined || !Number.isFinite(ms) || ms < 0) return '—';
	const totalMinutes = Math.round(ms / 60_000);
	const hours = Math.floor(totalMinutes / 60);
	const minutes = totalMinutes % 60;
	return hours ? `${hours} ч ${minutes} мин` : `${minutes} мин`;
}

export const fmtDateTime = (ms: number, locale?: string) =>
	new Date(ms).toLocaleString(locale, {
		day: '2-digit',
		month: '2-digit',
		year: 'numeric',
		hour: '2-digit',
		minute: '2-digit'
	});

/** Value for <input type="datetime-local"> in local time. */
export const toDateTimeLocal = (ms: number) => {
	const date = new Date(ms);
	const pad = (n: number) => String(n).padStart(2, '0');
	return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
};

/** Field → human-readable unit (English labels, stable for exports). */
export const PARAM_METAS: ParamMeta[] = PARAMS_CONFIG.map((config) => ({
	field: config.field,
	unit: config.unit ? (((en as Record<string, unknown>)[config.unit] as string) ?? config.unit) : ''
}));

/** Russian plural: plural(2, ['зарядка', 'зарядки', 'зарядок']) → '2 зарядки'. */
export function plural(n: number, forms: [string, string, string]) {
	const abs = Math.abs(n) % 100;
	const last = abs % 10;
	const form =
		abs > 10 && abs < 20
			? forms[2]
			: last === 1
				? forms[0]
				: last >= 2 && last <= 4
					? forms[1]
					: forms[2];
	return `${n} ${form}`;
}
