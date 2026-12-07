import i18next, { type i18n as I18NType } from 'i18next';
import ru from './locales/ru.json';
import type { ObjectValues } from '$lib/common/types/common.types';
import { createSubscriber } from 'svelte/reactivity';

// This build is Russian-only. Other locale files are kept to ease merging with upstream.
export const LOCALES = {
	RU: 'ru'
} as const;

export type Locales = ObjectValues<typeof LOCALES>;

export type I18NLabel = keyof typeof ru;

const i18nextOptions = {
	lng: LOCALES.RU,
	fallbackLng: LOCALES.RU,
	debug: false,
	resources: {
		ru: {
			translation: ru
		}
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
			this.#i18next.on('languageChanged', () => {
				window.localStorage.setItem('lang', i18next.resolvedLanguage ?? '');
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
}

export const i18n = new ReactiveI18Next();
