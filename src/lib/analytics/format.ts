import { PARAMS_CONFIG } from '$lib/common/constants/common-params.constants';
import en from '$lib/i18n/locales/en.json';
import { i18n } from '$lib/i18n/i18n';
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
	return hours
		? i18n.t('format.hoursMinutes', { hours, minutes })
		: i18n.t('format.minutes', { minutes });
}

export const fmtDateTime = (ms: number, locale: string = i18n.dateLocale) =>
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

/**
 * Counted noun in the current language: count('charges', 2) → '2 зарядки' / '2 зареждания'.
 * Forms live under `count.<noun>_one|_few|_many|_other` in the locale files (i18next plurals).
 */
export const count = (noun: string, n: number) => i18n.t(`count.${noun}`, { count: n });
