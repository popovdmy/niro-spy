<script lang="ts">
	import { analyticsSettings, analyticsState } from '$lib/analytics/analytics.store.svelte';
	import { fmt, fmtDateTime, fmtDuration } from '$lib/analytics/format';
	import { chargingNow, estimateSoc } from '$lib/analytics/live-charge';
	import { wallboxState } from '$lib/analytics/wallbox.svelte';
	import { i18n } from '$lib/i18n/i18n';
	import { onMount } from 'svelte';

	const t = (key: string, options?: Record<string, unknown>) =>
		i18n.t(`now.liveCharge.${key}`, options);

	let { efficiency }: { efficiency: number } = $props();

	/** Live state older than this is not "now" any more (the add-on writes it every 10 min). */
	const LIVE_FRESH_MS = 25 * 60_000;

	let now = $state(Date.now());
	onMount(() => {
		const timer = setInterval(() => (now = Date.now()), 30_000);
		return () => clearInterval(timer);
	});

	const estimate = $derived(
		estimateSoc(
			analyticsState.snapshots,
			wallboxState.sessions,
			efficiency,
			analyticsSettings.nominalCapacityKwh,
			now
		)
	);
	const live = $derived(
		wallboxState.live && now - wallboxState.live.at < LIVE_FRESH_MS ? wallboxState.live : undefined
	);
	const charging = $derived(
		chargingNow(
			wallboxState.sessions,
			live,
			estimate,
			analyticsSettings.tariff,
			analyticsSettings.nominalCapacityKwh,
			now
		)
	);
	/** Worth showing: something was charged after the last snapshot, or a charge is on. */
	const show = $derived(Boolean(charging || (estimate && estimate.gridKwh >= 0.1)));
	const time = (ms: number) =>
		new Date(ms).toLocaleTimeString(i18n.dateLocale, { hour: '2-digit', minute: '2-digit' });
	const cur = $derived(analyticsSettings.tariff.currency);
</script>

{#if show}
	<section class="rounded-md border border-sky-800/60 bg-sky-950/30 p-3">
		<div class="flex items-end justify-between gap-2">
			{#if estimate}
				<div>
					<div class="text-xs text-neutral-400">{t('estimate')}</div>
					<div class="text-4xl leading-none font-bold">
						≈{fmt(estimate.soc, 0)}<span class="text-xl text-neutral-400">%</span>
					</div>
				</div>
			{:else}
				<div class="text-sm font-bold text-neutral-200">{t('title')}</div>
			{/if}
			{#if charging}
				<div class="text-end text-xs">
					<span
						class={[
							'flex items-center justify-end gap-1 font-bold',
							charging.state === 'charging' ? 'text-lime-400' : 'text-amber-300'
						]}><span class="icon-[mdi--ev-station]"></span>{t(`state.${charging.state}`)}</span
					>
					{#if live}
						<div class="text-neutral-400">{t('wallboxAt', { time: time(live.at) })}</div>
					{/if}
				</div>
			{/if}
		</div>

		{#if charging}
			<div class="mt-3 grid grid-cols-3 gap-2">
				<div class="rounded-sm bg-neutral-900/60 p-2">
					<div class="text-[11px] text-neutral-400">{t('current')}</div>
					<div class="text-sm font-bold">
						{charging.currentA !== undefined ? `${fmt(charging.currentA, 1)} A` : '—'}
					</div>
					<div class="text-[11px] text-neutral-500">
						{charging.powerKw !== undefined ? t('kw', { value: fmt(charging.powerKw, 2) }) : ''}
					</div>
				</div>
				<div class="rounded-sm bg-neutral-900/60 p-2">
					<div class="text-[11px] text-neutral-400">{t('delivered')}</div>
					<div class="text-sm font-bold">{t('kwh', { value: fmt(charging.gridKwh, 2) })}</div>
					<div class="text-[11px] text-neutral-500">{fmt(charging.cost, 2)} {cur}</div>
				</div>
				<div class="rounded-sm bg-neutral-900/60 p-2">
					<div class="text-[11px] text-neutral-400">{t('running')}</div>
					<div class="text-sm font-bold">{fmtDuration(charging.durationMs)}</div>
					<div class="text-[11px] text-neutral-500">
						{t('since', { time: time(charging.startAt) })}
					</div>
				</div>
			</div>
			{#if charging.at80 || charging.at100}
				<div class="mt-2 flex flex-wrap gap-x-4 text-xs text-neutral-300">
					{#if charging.at80}<span>{t('at80', { time: time(charging.at80) })}</span>{/if}
					{#if charging.at100}<span>{t('at100', { time: time(charging.at100) })}</span>{/if}
				</div>
			{/if}
		{/if}

		{#if estimate}
			<p class="mt-2 text-[11px] text-neutral-400">
				{t('basis', {
					soc: fmt(estimate.baseSoc, 0),
					at: fmtDateTime(estimate.baseAt),
					kwh: fmt(estimate.gridKwh, 1),
					efficiency: fmt(estimate.efficiency * 100, 0)
				})}
			</p>
			{#if estimate.rough}
				<p class="mt-1 flex gap-1 text-[11px] text-amber-300">
					<span class="icon-[mdi--wifi-off] mt-0.5 shrink-0"></span>{t('rough')}
				</p>
			{/if}
		{/if}
	</section>
{/if}
