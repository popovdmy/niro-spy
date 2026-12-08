<script lang="ts">
	import { base } from '$app/paths';
	import { analyticsSettings, saveAnalyticsSettings } from '$lib/analytics/analytics.store.svelte';
	import { bluetoothState } from '$lib/bluetooth.store.svelte';
	import ButtonLink from '$lib/components/button-link.svelte';
	import { isInDemoMode, exitDemoMode, enterDemoMode } from '$lib/demo-mode.svelte';
	import { i18n } from '$lib/i18n/i18n';
	import {
		changeGeolocationEnabled,
		settingsStore,
		settingsSaveToLocalStorage
	} from '$lib/settings.store.svelte';

	let geolocationEnabled = $derived(settingsStore.geolocationEnabled);

	let currentGeolocationPermission = $derived(settingsStore.geoLocationPermission);

	const tryChangeGeolocationSetting = (event: Event) => {
		const target = event.target as HTMLInputElement;

		const newValue = target.checked;

		if (!newValue) {
			changeGeolocationEnabled(false);
			return;
		}

		if (currentGeolocationPermission === 'denied') {
			return;
		}

		const options = {
			enableHighAccuracy: true,
			timeout: 5000,
			maximumAge: 0
		};
		navigator.geolocation.getCurrentPosition(
			() => {
				changeGeolocationEnabled(true);
			},
			() => {
				// currentGeolocationPermission = 'denied';
			},
			options
		);
	};

	$effect(settingsSaveToLocalStorage);
	$effect(() => {
		void JSON.stringify(analyticsSettings);
		saveAnalyticsSettings();
	});

	let efficiencyPercent = $state(Math.round(analyticsSettings.defaultChargingEfficiency * 100));
	$effect(() => {
		if (efficiencyPercent > 0 && efficiencyPercent <= 100)
			analyticsSettings.defaultChargingEfficiency = efficiencyPercent / 100;
	});
</script>

<div class="h-full w-full p-2 dark:text-neutral-100">
	<div class="flex items-start gap-2 py-2">
		<ButtonLink href="{base}/" aria-label="Назад" variant="tertiary" size="compact">
			<span class="icon-[mdi--arrow-back]"></span>
		</ButtonLink>
		<h2 class="flex-grow text-center text-lg font-bold dark:text-neutral-400">
			{i18n.t('settings')}
		</h2>
	</div>

	<div>
		<div class="flex items-center justify-between gap-2 border-b-1 border-neutral-600 p-2">
			<div>
				<div><strong>{i18n.t('useGeolocation')}</strong></div>
				{#if currentGeolocationPermission === 'granted' && !geolocationEnabled}
					{i18n.t('clickOnCheckboxToUseGeolocation')}
				{:else if currentGeolocationPermission === 'not available'}
					{i18n.t('notAvailable')}
				{:else if currentGeolocationPermission === 'denied'}
					{i18n.t('geolocationUseDenied')}
				{/if}
			</div>
			<div class="basis-24 border-l-1 border-neutral-600 p-2 text-center">
				<input
					type="checkbox"
					class="h-4 w-4"
					checked={geolocationEnabled}
					onclick={tryChangeGeolocationSetting}
					disabled={currentGeolocationPermission === 'denied'}
				/>
			</div>
		</div>
		<div class="flex items-center justify-between gap-2 border-b-1 border-neutral-600 p-2">
			<div>{i18n.t('pricePerKwh')}</div>
			<div class="flex basis-24 justify-end border-l-1 border-neutral-600">
				<input
					type="number"
					step="0.00001"
					class="w-24 p-2"
					bind:value={settingsStore.priceOfKwh}
				/>
			</div>
		</div>
		<div class="flex items-center justify-between gap-2 border-b-1 border-neutral-600 p-2">
			<div>{i18n.t('defaultScannerName')}</div>
			<div class="flex basis-24 justify-end border-l-1 border-neutral-600">
				<input type="text" class="w-18 p-2" bind:value={settingsStore.defaultScannerName} />
			</div>
		</div>
		<div class="flex items-center justify-between gap-2 border-b-1 border-neutral-600 p-2">
			<div>{i18n.t('askAbountSavingDefaultScanner')}</div>
			<div class="basis-24 border-l-1 border-neutral-600 p-2 text-center">
				<input
					type="checkbox"
					class="h-4 w-4"
					bind:checked={settingsStore.askAboutSavingDefaultScanner}
				/>
			</div>
		</div>
	</div>
	<h3 class="mt-6 px-2 font-bold dark:text-neutral-400">Автосохранение</h3>
	<div>
		<div class="flex items-center justify-between gap-2 border-b-1 border-neutral-600 p-2">
			<div>
				<div>Автоснимки при подключении</div>
				<div class="text-xs text-neutral-400">
					При подключении, каждые N минут, при старте/остановке зарядки и при сворачивании
				</div>
			</div>
			<div class="basis-28 border-l-1 border-neutral-600 p-2 text-center">
				<input type="checkbox" class="h-4 w-4" bind:checked={analyticsSettings.autoSnapshots} />
			</div>
		</div>
		<div class="flex items-center justify-between gap-2 border-b-1 border-neutral-600 p-2">
			<div>Интервал автоснимков, мин</div>
			<div class="flex basis-28 justify-end border-l-1 border-neutral-600">
				<input
					type="number"
					min="1"
					max="120"
					class="w-24 p-2"
					bind:value={analyticsSettings.autoSnapshotIntervalMin}
				/>
			</div>
		</div>
	</div>
	<h3 class="mt-6 px-2 font-bold dark:text-neutral-400">{i18n.t('analytics.tariffSettings')}</h3>
	<div>
		{#snippet numberRow(
			label: string,
			getter: () => number,
			setter: (v: number) => void,
			step = '0.00001'
		)}
			<div class="flex items-center justify-between gap-2 border-b-1 border-neutral-600 p-2">
				<div>{label}</div>
				<div class="flex basis-28 justify-end border-l-1 border-neutral-600">
					<input
						type="number"
						{step}
						inputmode="decimal"
						class="w-24 p-2"
						value={getter()}
						onchange={(event) => {
							const value = parseFloat((event.target as HTMLInputElement).value);
							if (Number.isFinite(value)) setter(value);
						}}
					/>
				</div>
			</div>
		{/snippet}
		{#snippet rangeRow(
			label: string,
			from: () => number,
			to: () => number,
			setFrom: (v: number) => void,
			setTo: (v: number) => void,
			max: number,
			min = 0
		)}
			<div class="flex items-center justify-between gap-2 border-b-1 border-neutral-600 p-2">
				<div>{label}</div>
				<div class="flex basis-28 items-center justify-end gap-1 border-l-1 border-neutral-600">
					<input
						type="number"
						{min}
						{max}
						class="w-12 p-2"
						value={from()}
						onchange={(e) => setFrom(Number((e.target as HTMLInputElement).value))}
					/>
					–
					<input
						type="number"
						{min}
						{max}
						class="w-12 p-2"
						value={to()}
						onchange={(e) => setTo(Number((e.target as HTMLInputElement).value))}
					/>
				</div>
			</div>
		{/snippet}
		{@render numberRow(
			i18n.t('analytics.dayPrice'),
			() => analyticsSettings.tariff.dayPrice,
			(v) => (analyticsSettings.tariff.dayPrice = v)
		)}
		{@render numberRow(
			i18n.t('analytics.nightPrice'),
			() => analyticsSettings.tariff.nightPrice,
			(v) => (analyticsSettings.tariff.nightPrice = v)
		)}
		<div class="flex items-center justify-between gap-2 border-b-1 border-neutral-600 p-2">
			<div>{i18n.t('analytics.currency')}</div>
			<div class="flex basis-28 justify-end border-l-1 border-neutral-600">
				<input type="text" class="w-24 p-2" bind:value={analyticsSettings.tariff.currency} />
			</div>
		</div>
		{@render rangeRow(
			i18n.t('analytics.winterNight'),
			() => analyticsSettings.tariff.winterNightStartHour,
			() => analyticsSettings.tariff.winterNightEndHour,
			(v) => (analyticsSettings.tariff.winterNightStartHour = v),
			(v) => (analyticsSettings.tariff.winterNightEndHour = v),
			23
		)}
		{@render rangeRow(
			i18n.t('analytics.summerNight'),
			() => analyticsSettings.tariff.summerNightStartHour,
			() => analyticsSettings.tariff.summerNightEndHour,
			(v) => (analyticsSettings.tariff.summerNightStartHour = v),
			(v) => (analyticsSettings.tariff.summerNightEndHour = v),
			23
		)}
		{@render rangeRow(
			i18n.t('analytics.winterMonths'),
			() => analyticsSettings.tariff.winterFromMonth,
			() => analyticsSettings.tariff.winterToMonth,
			(v) => (analyticsSettings.tariff.winterFromMonth = v),
			(v) => (analyticsSettings.tariff.winterToMonth = v),
			12,
			1
		)}
		{@render numberRow(
			i18n.t('analytics.nominalCapacity'),
			() => analyticsSettings.nominalCapacityKwh,
			(v) => (analyticsSettings.nominalCapacityKwh = v),
			'0.1'
		)}
		<div class="flex items-center justify-between gap-2 border-b-1 border-neutral-600 p-2">
			<div>{i18n.t('analytics.defaultEfficiency')}</div>
			<div class="flex basis-28 justify-end border-l-1 border-neutral-600">
				<input type="number" min="1" max="100" class="w-24 p-2" bind:value={efficiencyPercent} />
			</div>
		</div>
	</div>
	<div class="mt-8 flex flex-col items-center justify-center gap-2">
		<ButtonLink
			href="{base}/debugger"
			onclick={() => (bluetoothState.isElmDebuggerEnabled = true)}
			variant="secondary">{i18n.t('debugger')}</ButtonLink
		>
		<ButtonLink
			href="{base}/settings"
			variant="tertiary"
			onclick={isInDemoMode ? exitDemoMode : enterDemoMode}
		>
			{#if isInDemoMode}
				{i18n.t('exitDemoMode')}
			{:else}
				{i18n.t('demoMode')}
			{/if}</ButtonLink
		>
	</div>
</div>
