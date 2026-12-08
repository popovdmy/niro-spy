<script lang="ts">
	import { base } from '$app/paths';
	import {
		analyticsSettings,
		analyticsState,
		loadAnalytics
	} from '$lib/analytics/analytics.store.svelte';
	import { buildChargeEntries, buildTripEntries, periodStats } from '$lib/analytics/stats';
	import { buildSegments } from '$lib/analytics/timeline';
	import BatteryTab from '$lib/components/analytics/battery-tab.svelte';
	import ChargesTab from '$lib/components/analytics/charges-tab.svelte';
	import DataTab from '$lib/components/analytics/data-tab.svelte';
	import NowTab from '$lib/components/analytics/now-tab.svelte';
	import PlannerTab from '$lib/components/analytics/planner-tab.svelte';
	import StatsTab from '$lib/components/analytics/stats-tab.svelte';
	import { toast } from '$lib/components/analytics/toast.svelte';
	import TripsTab from '$lib/components/analytics/trips-tab.svelte';
	import ButtonLink from '$lib/components/button-link.svelte';
	import { onMount } from 'svelte';

	const TABS = [
		{ id: 'now', label: 'Сейчас', icon: 'icon-[mdi--car-connected]' },
		{ id: 'charges', label: 'Зарядки', icon: 'icon-[mdi--ev-plug-type2]' },
		{ id: 'trips', label: 'Поездки', icon: 'icon-[mdi--road-variant]' },
		{ id: 'battery', label: 'Батарея', icon: 'icon-[mdi--battery-heart-variant-outline]' },
		{ id: 'stats', label: 'Статистика', icon: 'icon-[mdi--chart-bar]' },
		{ id: 'plan', label: 'План', icon: 'icon-[mdi--clock-outline]' },
		{ id: 'data', label: 'Данные', icon: 'icon-[mdi--database-outline]' }
	] as const;
	type TabId = (typeof TABS)[number]['id'];

	const initialTab = () => {
		const hash = window.location.hash.slice(1);
		return (TABS.find((tab) => tab.id === hash)?.id ?? 'now') as TabId;
	};
	let tab = $state<TabId>(initialTab());
	const selectTab = (id: TabId) => {
		tab = id;
		history.replaceState(history.state, '', `#${id}`);
	};

	onMount(() => {
		loadAnalytics();
	});

	const segments = $derived(buildSegments(analyticsState.snapshots));
	const entries = $derived(
		buildChargeEntries(
			analyticsState.sessions,
			segments,
			analyticsState.snapshots,
			analyticsSettings
		)
	);
	const trips = $derived(buildTripEntries(segments));
	const stats = $derived(periodStats(entries, segments, analyticsSettings));
</script>

<div class="mx-auto flex h-full w-full max-w-2xl flex-col dark:text-neutral-100">
	<div class="flex items-start gap-2 p-2">
		<ButtonLink href="{base}/" aria-label="Назад" variant="tertiary" size="compact">
			<span class="icon-[mdi--arrow-back]"></span>
		</ButtonLink>
		<h2 class="flex-grow text-center text-lg font-bold dark:text-neutral-400">Аналитика</h2>
		<ButtonLink href="{base}/settings" aria-label="Настройки" variant="tertiary" size="compact">
			<span class="icon-[mdi--settings-outline]"></span>
		</ButtonLink>
	</div>

	<nav class="flex shrink-0 gap-1 overflow-x-auto border-b border-neutral-700 px-2">
		{#each TABS as item (item.id)}
			<button
				class={[
					'flex shrink-0 items-center gap-1 border-b-2 px-2 py-2 text-sm font-bold',
					tab === item.id
						? 'border-sky-500 text-neutral-100'
						: 'border-transparent text-neutral-400 hover:text-neutral-200'
				]}
				onclick={() => selectTab(item.id)}
			>
				<span class={item.icon}></span>{item.label}
			</button>
		{/each}
	</nav>

	<div class="flex grow flex-col gap-4 overflow-auto p-2 pb-8">
		{#if analyticsState.error}
			<p class="text-sm text-red-400">Ошибка хранилища: {analyticsState.error}</p>
		{/if}
		{#if tab === 'now'}
			<NowTab onOpenData={() => selectTab('data')} />
		{:else if tab === 'charges'}
			<ChargesTab {entries} month={stats.periods[0]} />
		{:else if tab === 'trips'}
			<TripsTab {trips} {segments} efficiency={stats.efficiency} />
		{:else if tab === 'battery'}
			<BatteryTab {entries} {segments} />
		{:else if tab === 'stats'}
			<StatsTab periods={stats.periods} total={stats.total} efficiency={stats.efficiency} />
		{:else if tab === 'plan'}
			<PlannerTab {entries} {segments} efficiency={stats.efficiency} />
		{:else}
			<DataTab />
		{/if}
	</div>

	{#if toast.message}
		<div
			class={[
				'fixed right-2 bottom-12 left-2 z-20 mx-auto max-w-md rounded-sm border-2 px-4 py-2 text-sm font-bold',
				toast.error ? 'border-red-700 bg-red-950' : 'border-lime-700 bg-lime-950'
			]}
		>
			{toast.message}
		</div>
	{/if}
</div>
