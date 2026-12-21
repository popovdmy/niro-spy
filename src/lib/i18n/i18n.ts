import i18next, { type i18n as I18NType } from 'i18next';
import ru from './locales/ru.json';
import bg from './locales/bg.json';
import type { ObjectValues } from '$lib/common/types/common.types';
import { createSubscriber } from 'svelte/reactivity';

// This build speaks Russian and Bulgarian. The uk/en/ko/sk files are kept to ease merging with upstream.
export const LOCALES = {
	RU: 'ru',
	BG: 'bg'
} as const;

export type Locales = ObjectValues<typeof LOCALES>;

export type I18NLabel = keyof typeof ru;

/** Language → flag (flag-icons class) shown in the switcher. Russian keeps the Ukrainian flag. */
export const LOCALE_FLAGS: Record<Locales, string> = {
	ru: 'fi-ua',
	bg: 'fi-bg'
};

/** Language → BCP 47 tag for dates and numbers. */
const DATE_LOCALES: Record<Locales, string> = {
	ru: 'ru-RU',
	bg: 'bg-BG'
};

type Dictionary = { [key: string]: string | Dictionary };

function deepMerge(target: Dictionary, source: Dictionary): Dictionary {
	for (const [key, value] of Object.entries(source)) {
		const existing = target[key];
		target[key] =
			typeof value === 'object' && typeof existing === 'object'
				? deepMerge({ ...existing }, value)
				: value;
	}
	return target;
}

/**
 * Per-area dictionaries live in locales/parts/<area>.<lang>.json and are merged
 * on top of the main file, so a screen's strings can be kept next to each other.
 */
const parts = import.meta.glob<Dictionary>('./locales/parts/*.json', {
	eager: true,
	import: 'default'
});

function dictionary(lang: Locales, base: Dictionary): Dictionary {
	let result: Dictionary = { ...base };
	for (const [path, part] of Object.entries(parts).sort(([a], [b]) => a.localeCompare(b))) {
		if (path.endsWith(`.${lang}.json`)) result = deepMerge(result, part);
	}
	return result;
}

const isLocale = (value: string | null): value is Locales =>
	value !== null && (Object.values(LOCALES) as string[]).includes(value);

// Guarded so pure modules that import this file still load in node-based unit tests.
const hasWindow = typeof window !== 'undefined';
const queryLocale = hasWindow ? new URL(window.location.href).searchParams.get('lang') : null;
const savedLocale = hasWindow ? window.localStorage.getItem('lang') : null;
const initialLocale: Locales = isLocale(queryLocale)
	? queryLocale
	: isLocale(savedLocale)
		? savedLocale
		: LOCALES.RU;

if (hasWindow) {
	document.documentElement.lang = initialLocale;
	// ?lang=bg in a link sticks, like a click on the flag.
	if (isLocale(queryLocale)) window.localStorage.setItem('lang', queryLocale);
}

const i18nextOptions = {
	lng: initialLocale,
	fallbackLng: LOCALES.RU,
	supportedLngs: Object.values(LOCALES),
	debug: false,
	interpolation: { escapeValue: false },
	resources: {
		ru: { translation: dictionary(LOCALES.RU, ru as Dictionary) },
		bg: { translation: dictionary(LOCALES.BG, bg as Dictionary) }
	}
};

export class ReactiveI18Next {
	#subscription;
	#i18next: I18NType;

	constructor() {
		this.#i18next = i18next;
		this.#i18next.init(i18nextOptions);

		this.#subscription = createSubscriber((update) => {
			this.#i18next.on('initialized', update);
			this.#i18next.on('languageChanged', (lang) => {
				if (hasWindow) {
					window.localStorage.setItem('lang', lang);
					document.documentElement.lang = lang;
				}
				update();
			});
		});
	}

	get t() {
		this.#subscription();

		return this.#i18next.t;
	}

	get isInitialized() {
		this.#subscription();

		return this.#i18next.isInitialized;
	}

	get resolvedLanguage() {
		this.#subscription();

		return this.#i18next.resolvedLanguage;
	}

	get changeLanguage() {
		this.#subscription();

		return this.#i18next.changeLanguage;
	}

	/** Current language for toLocaleString & co ('ru-RU' / 'bg-BG'). Reactive. */
	get dateLocale() {
		this.#subscription();

		const lang = this.#i18next.resolvedLanguage;
		return isLocale(lang ?? null) ? DATE_LOCALES[lang as Locales] : DATE_LOCALES.ru;
	}
}

export const i18n = new ReactiveI18Next();
