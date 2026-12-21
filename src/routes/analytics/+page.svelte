<script lang="ts">
	import { base } from '$app/paths';
	import {
		analyticsSettings,
		analyticsState,
		loadAnalytics
	} from '$lib/analytics/analytics.store.svelte';
	import {
		buildChargeEntries,
		buildTripEntries,
		measuredEfficiency,
		monthKey,
		periodStats
	} from '$lib/analytics/stats';
	import { buildSegments } from '$lib/analytics/timeline';
	import {
		applyOcppSessions,
		chargesBetweenSnapshots,
		mergeTrips,
		tripsWithCharges
	} from '$lib/analytics/wallbox';
	import { wallboxState } from '$lib/analytics/wallbox.svelte';
	import BatteryTab from '$lib/components/analytics/battery-tab.svelte';
	import CalculatorTab from '$lib/components/analytics/calculator-tab.svelte';
	import ChargesTab from '$lib/components/analytics/charges-tab.svelte';
	import DataTab from '$lib/components/analytics/data-tab.svelte';
	import NowTab from '$lib/components/analytics/now-tab.svelte';
	import PlannerTab from '$lib/components/analytics/planner-tab.svelte';
	import StatsTab from '$lib/components/analytics/stats-tab.svelte';
	import { toast } from '$lib/components/analytics/toast.svelte';
	import TripsTab from '$lib/components/analytics/trips-tab.svelte';
	import ButtonLink from '$lib/components/button-link.svelte';
	import { bluetoothState } from '$lib/bluetooth.store.svelte';
	import { connectAndStartDataReading } from '$lib/connect-scanner';
	import { i18n } from '$lib/i18n/i18n';
	import { onMount } from 'svelte';

	const TABS = [
		{ id: 'now', icon: 'icon-[mdi--car-connected]' },
		{ id: 'charges', icon: 'icon-[mdi--ev-plug-type2]' },
		{ id: 'stats', icon: 'icon-[mdi--chart-bar]' },
		{ id: 'battery', icon: 'icon-[mdi--battery-high]' },
		{ id: 'trips', icon: 'icon-[mdi--road-variant]' },
		{ id: 'plan', icon: 'icon-[mdi--clock-outline]' },
		{ id: 'calc', icon: 'icon-[mdi--calculator-variant-outline]' },
		{ id: 'data', icon: 'icon-[mdi--database-outline]' }
	] as const;
	/** Shown in the bottom bar; the rest live under «Ещё». */
	const MAIN_TABS = TABS.slice(0, 4);
	const MORE_TABS = TABS.slice(4);
	type TabId = (typeof TABS)[number]['id'];
	const tabLabel = (id: TabId) => i18n.t(`analyticsPage.tab_${id}`);

	const initialTab = () => {
		const hash = window.location.hash.slice(1);
		return (TABS.find((tab) => tab.id === hash)?.id ?? 'now') as TabId;
	};
	let tab = $state<TabId>(initialTab());
	let moreOpen = $state(false);
	const selectTab = (id: TabId) => {
		tab = id;
		moreOpen = false;
		history.replaceState(history.state, '', `#${id}`);
	};
	const moreActive = $derived(MORE_TABS.find((item) => item.id === tab));

	const scannerReady = $derived(bluetoothState.elmDeviceStatus === 'ready');
	const scannerBusy = $derived(
		bluetoothState.serialConnectionStatus === 'connecting' ||
			bluetoothState.elmDeviceStatus === 'initializing'
	);

	onMount(() => {
		loadAnalytics();
	});

	const segments = $derived(buildSegments(analyticsState.snapshots));
	const entries = $derived(
		applyOcppSessions(
			buildChargeEntries(
				analyticsState.sessions,
				segments,
				analyticsState.snapshots,
				analyticsSettings
			),
			wallboxState.sessions,
			analyticsSettings.tariff
		)
	);
	/** Trips that also held a charge known from the wallbox or entered by hand. */
	const estimatedTrips = $derived(
		tripsWithCharges(
			segments,
			chargesBetweenSnapshots(
				entries,
				measuredEfficiency(entries) ?? analyticsSettings.defaultChargingEfficiency
			)
		)
	);
	const trips = $derived(
		mergeTrips(buildTripEntries(segments), estimatedTrips).sort(
			(a, b) => b.segment.end.createdAt - a.segment.end.createdAt
		)
	);
	const stats = $derived(
		periodStats(entries, segments, analyticsSettings, monthKey, estimatedTrips)
	);
</script>

<div class="mx-auto flex h-full w-full max-w-2xl flex-col dark:text-neutral-100">
	<header class="flex items-center gap-2 border-b border-neutral-800 px-2 py-1.5">
		<ButtonLink href="{base}/" aria-label={i18n.t('misc.back')} variant="tertiary" size="compact">
			<span class="icon-[mdi--arrow-back]"></span>
		</ButtonLink>
		<h2 class="grow truncate text-base font-bold text-neutral-300">
			{tabLabel(tab)}
		</h2>
		{#if scannerReady}
			<span
				class="flex items-center gap-1 rounded-full bg-lime-900/60 px-3 py-1 text-xs font-bold text-lime-300"
			>
				<span class="icon-[mdi--bluetooth-connect]"></span>{i18n.t('analyticsPage.carConnected')}
			</span>
		{:else}
			<button
				class="flex items-center gap-1 rounded-full bg-sky-700 px-3 py-1.5 text-xs font-bold text-white disabled:opacity-60"
				disabled={scannerBusy}
				onclick={connectAndStartDataReading}
			>
				<span class="icon-[mdi--bluetooth]"></span>{scannerBusy
					? i18n.t('analyticsPage.connecting')
					: i18n.t('analyticsPage.connect')}
			</button>
		{/if}
		<ButtonLink
			href="{base}/settings"
			aria-label={i18n.t('settings')}
			variant="tertiary"
			size="compact"
		>
			<span class="icon-[mdi--settings-outline]"></span>
		</ButtonLink>
	</header>

	<div class="flex grow flex-col gap-4 overflow-auto p-3 pb-6">
		{#if analyticsState.error}
			<p class="text-sm text-red-400">
				{i18n.t('analyticsPage.storageError', { error: analyticsState.error })}
			</p>
		{/if}
		{#if tab === 'now'}
			<NowTab onOpenData={() => selectTab('data')} efficiency={stats.efficiency} />
		{:else if tab === 'charges'}
			<ChargesTab {entries} month={stats.periods[0]} />
		{:else if tab === 'trips'}
			<TripsTab {trips} {segments} efficiency={stats.efficiency} />
		{:else if tab === 'battery'}
			<BatteryTab {entries} {segments} />
		{:else if tab === 'stats'}
			<StatsTab {entries} {trips} {segments} />
		{:else if tab === 'plan'}
			<PlannerTab {entries} {segments} efficiency={stats.efficiency} />
		{:else if tab === 'calc'}
			<CalculatorTab
				{entries}
				efficiency={stats.efficiency}
				consumption={stats.total.consumption}
			/>
		{:else}
			<DataTab />
		{/if}
	</div>

	<nav
		class="grid shrink-0 grid-cols-5 border-t border-neutral-700 bg-neutral-900 pb-[env(safe-area-inset-bottom)]"
	>
		{#each MAIN_TABS as item (item.id)}
			<button
				class={[
					'flex flex-col items-center gap-0.5 py-2 text-[11px] font-bold',
					tab === item.id ? 'text-sky-400' : 'text-neutral-400'
				]}
				onclick={() => selectTab(item.id)}
			>
				<span class={[item.icon, 'text-xl']}></span>{tabLabel(item.id)}
			</button>
		{/each}
		<button
			class={[
				'flex flex-col items-center gap-0.5 py-2 text-[11px] font-bold',
				moreActive || moreOpen ? 'text-sky-400' : 'text-neutral-400'
			]}
			onclick={() => (moreOpen = !moreOpen)}
		>
			<span class={[moreActive?.icon ?? 'icon-[mdi--dots-horizontal]', 'text-xl']}></span>
			{moreActive ? tabLabel(moreActive.id) : i18n.t('analyticsPage.more')}
		</button>
	</nav>

	{#if moreOpen}
		<button
			class="fixed inset-0 z-10 bg-black/50"
			aria-label={i18n.t('analyticsPage.closeMenu')}
			onclick={() => (moreOpen = false)}
		></button>
		<div
			class="fixed right-2 bottom-16 z-20 flex w-48 flex-col overflow-hidden rounded-md border border-neutral-700 bg-neutral-800 shadow-lg"
		>
			{#each MORE_TABS as item (item.id)}
				<button
					class={[
						'flex items-center gap-3 px-4 py-3 text-left text-sm font-bold',
						tab === item.id ? 'bg-neutral-700 text-sky-400' : 'text-neutral-200'
					]}
					onclick={() => selectTab(item.id)}
				>
					<span class={[item.icon, 'text-lg']}></span>{tabLabel(item.id)}
				</button>
			{/each}
		</div>
	{/if}

	{#if toast.message}
		<div
			class={[
				'fixed right-2 bottom-20 left-2 z-30 mx-auto max-w-md rounded-sm border-2 px-4 py-2 text-sm font-bold',
				toast.error ? 'border-red-700 bg-red-950' : 'border-lime-700 bg-lime-950'
			]}
		>
			{toast.message}
		</div>
	{/if}
</div>
