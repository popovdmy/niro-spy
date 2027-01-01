<script lang="ts">
	import { rainPhase } from '$lib/analytics/rain';
	import { wallboxState } from '$lib/analytics/wallbox.svelte';
	import { i18n } from '$lib/i18n/i18n';
	import { onMount } from 'svelte';

	/** Hidden by hand until this moment: the forecast end of the rain it was hidden for. */
	const HIDDEN_KEY = 'niroSpyRainHiddenUntil';

	const t = (key: string, options?: Record<string, unknown>) =>
		i18n.t(`rain.${key}`, options) as string;

	let now = $state(Date.now());
	let hiddenUntil = $state(Number(localStorage.getItem(HIDDEN_KEY)) || 0);
	onMount(() => {
		const timer = setInterval(() => (now = Date.now()), 30_000);
		return () => clearInterval(timer);
	});

	const rain = $derived(wallboxState.rain);
	const phase = $derived(now < hiddenUntil ? undefined : rainPhase(rain, now));
	const time = (ms: number) =>
		new Date(ms).toLocaleString(i18n.dateLocale, {
			...(new Date(ms).toDateString() === new Date(now).toDateString()
				? {}
				: { day: 'numeric', month: 'short' }),
			hour: '2-digit',
			minute: '2-digit'
		});

	function hide() {
		hiddenUntil = rain?.until ?? 0;
		localStorage.setItem(HIDDEN_KEY, String(hiddenUntil));
	}
</script>

{#if rain && phase}
	<div
		class="flex shrink-0 items-center gap-2 bg-blue-900 px-3 py-1.5 text-xs text-blue-50"
		role="alert"
	>
		<span
			class={[
				'shrink-0 text-lg',
				rain.storm ? 'icon-[mdi--weather-lightning-rainy]' : 'icon-[mdi--weather-pouring]'
			]}
		></span>
		<div class="min-w-0 grow">
			<div class="font-bold">
				{phase === 'now' ? t(rain.storm ? 'storm' : 'now') : t(rain.storm ? 'stormSoon' : 'soon')}
				{phase === 'now'
					? t('until', { time: time(rain.until) })
					: t('from', { time: time(rain.from) })}
			</div>
			<div>{t('advice')}</div>
		</div>
		<button
			class="flex shrink-0 rounded-sm bg-black/30 p-2 text-base"
			onclick={hide}
			aria-label={t('hide')}><span class="icon-[mdi--close]"></span></button
		>
	</div>
{/if}
