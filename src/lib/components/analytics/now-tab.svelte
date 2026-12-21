<script lang="ts">
	import {
		analyticsMeta,
		analyticsSettings,
		analyticsState,
		deleteSession,
		finishSession,
		getActiveSession,
		saveSession,
		saveSnapshot,
		startSession,
		takeLiveSnapshot
	} from '$lib/analytics/analytics.store.svelte';
	import { fmt, fmtDateTime, fmtDuration, PARAM_METAS } from '$lib/analytics/format';
	import {
		getCellStats,
		getSnapshotProblems,
		getValue,
		snapshotsToCsv,
		snapshotToExportJson
	} from '$lib/analytics/snapshot';
	import { bluetoothState } from '$lib/bluetooth.store.svelte';
	import Button from '$lib/components/button.svelte';
	import { downloadJsonFile, downloadTextFile, fileTimestamp } from '$lib/utils/file.utils';
	import { untrack } from 'svelte';
	import { syncState } from '$lib/analytics/sync.svelte';
	import LiveChargeCard from './live-charge-card.svelte';
	import SessionCard from './session-card.svelte';
	import { flash, runAction } from './toast.svelte';
	import { i18n } from '$lib/i18n/i18n';

	const t = (key: string, options?: Record<string, unknown>) => i18n.t(`now.${key}`, options);

	let { onOpenData, efficiency }: { onOpenData?: () => void; efficiency?: number } = $props();

	const syncConfigured = $derived(Boolean(analyticsSettings.gistToken.trim()));
	const sinceSync = $derived.by(() => {
		void bluetoothState.heartbeat;
		return analyticsMeta.lastSyncAt ? Date.now() - analyticsMeta.lastSyncAt : undefined;
	});

	/** Re-taken on every polling cycle so the tab stays live. */
	const live = $derived.by(() => {
		void bluetoothState.heartbeat;
		return untrack(() => takeLiveSnapshot());
	});
	const hasData = $derived(Object.keys(live.params).length > 0);
	const connected = $derived(bluetoothState.elmDeviceStatus === 'ready');
	const problems = $derived(getSnapshotProblems(live));

	/** Without a connection show the newest stored snapshot that has the main values. */
	const lastFull = $derived(
		analyticsState.snapshots.find(
			(snapshot) =>
				getValue(snapshot, 'socDisplay') !== undefined &&
				getValue(snapshot, 'odometerKm') !== undefined
		)
	);
	const showingLive = $derived(connected && hasData);
	const shown = $derived(showingLive ? live : lastFull);
	const cells = $derived(shown ? getCellStats(shown) : undefined);
	const shownAge = $derived.by(() => {
		void bluetoothState.heartbeat;
		return !showingLive && lastFull ? Date.now() - lastFull.createdAt : undefined;
	});

	const active = $derived(getActiveSession());
	const activeLive = $derived(active ? { ...active, end: live } : undefined);

	const lastSnapshot = $derived(analyticsState.snapshots[0]);
	const sinceLast = $derived.by(() => {
		void bluetoothState.heartbeat;
		return lastSnapshot ? Date.now() - lastSnapshot.createdAt : undefined;
	});

	let gridKwhStart = $state<number | undefined>(undefined);
	let gridKwhEnd = $state<number | undefined>(undefined);
	let busy = $state(false);

	const run = async (action: () => Promise<unknown>, success?: string) => {
		busy = true;
		await runAction(action, success);
		busy = false;
	};

	const confirmDataQuality = () => problems.ok || confirm(t('confirmDataQuality'));

	const onStart = (kind: 'charging' | 'trip') => {
		if (!confirmDataQuality()) return;
		run(async () => {
			await startSession(kind, kind === 'charging' ? (gridKwhStart ?? 0) : undefined);
			gridKwhStart = undefined;
		});
	};

	const onFinish = () => {
		if (!active || !confirmDataQuality()) return;
		const session = active;
		run(async () => {
			const done = await finishSession(session);
			if (done.kind === 'charging' && gridKwhEnd !== undefined)
				await saveSession(done, { gridKwhEnd });
			gridKwhEnd = undefined;
		}, t('testFinished'));
	};

	const onCancel = () => {
		if (active && confirm(t('confirmCancel'))) run(() => deleteSession(active.id));
	};

	const v = (field: string) => (shown ? getValue(shown, field) : undefined);
	const kpis = $derived([
		{ key: 'soh', label: 'SOH', value: `${fmt(v('soh'))} %` },
		{
			key: 'odometer',
			label: t('kpi.odometer'),
			value: t('kpi.km', { value: fmt(v('odometerKm'), 0) })
		},
		{
			key: 'battery',
			label: t('kpi.battery'),
			value: `${fmt(v('batteryMinTemp'), 0)}…${fmt(v('batteryMaxTemp'), 0)} °C`
		},
		{
			key: 'cells',
			label: t('kpi.cells'),
			value: cells ? t('kpi.mv', { value: cells.spreadMv }) : '—',
			hint: cells && cells.spreadMv > 0 ? t('kpi.spreadMin', { no: cells.min.no }) : t('kpi.spread')
		},
		{ key: 'aux', label: t('kpi.aux'), value: `${fmt(v('auxBatterySoc'), 0)} %` },
		{
			key: 'power',
			label: t('kpi.power'),
			value: showingLive ? t('kpi.kw', { value: fmt((v('batteryPower') ?? NaN) / -1000, 1) }) : '—',
			hint: t('kpi.powerHint')
		}
	]);
</script>

{#if !showingLive}
	<LiveChargeCard efficiency={efficiency ?? analyticsSettings.defaultChargingEfficiency} />
{/if}

<!-- Car -->
<section class="rounded-md bg-neutral-800 p-3">
	{#if shown}
		<div class="flex items-end justify-between gap-2">
			<div>
				<div class="text-xs text-neutral-400">{t('charge')}</div>
				<div class="text-4xl leading-none font-bold">
					{fmt(v('socDisplay'), 0)}<span class="text-xl text-neutral-400">%</span>
				</div>
				<div class="mt-1 text-xs text-neutral-400">BMS {fmt(v('socBms'))} %</div>
			</div>
			<div class="text-end text-xs">
				{#if showingLive}
					<span class="flex items-center gap-1 font-bold text-lime-400"
						><span class="icon-[mdi--circle] text-[8px]"></span>{t('now')}</span
					>
				{:else}
					<span class="text-neutral-400">{t('data')}</span>
					<div class="font-bold text-neutral-200">
						{t('ago', { duration: fmtDuration(shownAge) })}
					</div>
				{/if}
			</div>
		</div>
		<div class="mt-3 grid grid-cols-3 gap-2">
			{#each kpis as kpi (kpi.key)}
				<div class="rounded-sm bg-neutral-900/60 p-2">
					<div class="text-[11px] text-neutral-400">{kpi.label}</div>
					<div class="text-sm font-bold">{kpi.value}</div>
					{#if kpi.hint}<div class="text-[11px] text-neutral-500">{kpi.hint}</div>{/if}
				</div>
			{/each}
		</div>
		{#if showingLive}
			{#if !problems.ok}
				<div class="mt-2 flex items-center gap-2 text-xs text-amber-400">
					<span class="icon-[mdi--alert-outline]"></span>
					{t('notAllData')}
				</div>
			{/if}
			<div class="mt-3 flex flex-wrap gap-2">
				<Button
					variant="primary"
					size="compact"
					disabled={busy}
					onclick={() => run(() => saveSnapshot(takeLiveSnapshot()), t('snapshotSaved'))}
				>
					<span class="icon-[mdi--camera-outline]"></span>{t('saveSnapshot')}
				</Button>
				<Button
					variant="tertiary"
					size="compact"
					onclick={() => {
						const snapshot = takeLiveSnapshot();
						downloadJsonFile(
							snapshotToExportJson(snapshot, PARAM_METAS),
							`niro_spy_snapshot_${fileTimestamp()}.json`
						);
						flash(t('jsonDownloaded'));
					}}
				>
					<span class="icon-[mdi--download]"></span>JSON
				</Button>
				<Button
					variant="tertiary"
					size="compact"
					onclick={() =>
						downloadTextFile(
							snapshotsToCsv([takeLiveSnapshot()], PARAM_METAS),
							`niro_spy_snapshot_${fileTimestamp()}.csv`,
							'text/csv'
						)}
				>
					<span class="icon-[mdi--download]"></span>CSV
				</Button>
			</div>
		{:else}
			<p class="mt-3 text-xs text-neutral-400">
				{t('connectHint')}
			</p>
		{/if}
	{:else}
		<p class="text-sm text-neutral-300">
			{t('noData')}
		</p>
	{/if}
</section>

<!-- Off-device copy -->
{#if !syncConfigured}
	<section class="rounded-sm border-2 border-amber-700 bg-amber-950/40 p-3 text-sm">
		<div class="flex items-center gap-2 font-bold text-amber-300">
			<span class="icon-[mdi--cellphone-lock]"></span>{t('localOnly')}
		</div>
		<p class="mt-1 text-xs text-neutral-300">
			{t('localOnlyText')}
		</p>
		{#if onOpenData}
			<div class="mt-2">
				<Button variant="secondary" size="compact" onclick={onOpenData}>
					<span class="icon-[mdi--cloud-sync-outline]"></span>{t('setupSync')}
				</Button>
			</div>
		{/if}
	</section>
{:else}
	<div class="flex items-center gap-2 text-xs text-neutral-400">
		<span
			class={analyticsMeta.lastSyncError
				? 'icon-[mdi--cloud-alert-outline] text-amber-400'
				: syncState.busy
					? 'icon-[mdi--cloud-sync-outline] text-sky-400'
					: 'icon-[mdi--cloud-check-outline] text-lime-400'}
		></span>
		{#if syncState.busy}
			{t('syncing')}
		{:else if analyticsMeta.lastSyncError}
			<span class="text-amber-400">{t('syncFailed')}</span>
		{:else if sinceSync !== undefined}
			{t('inCloud', { duration: fmtDuration(sinceSync) })}{syncState.dirty ? t('hasNewData') : ''}
		{:else}
			{t('syncNotYet')}
		{/if}
	</div>
{/if}

<!-- Auto-save status -->
<section class="text-sm">
	<div class="flex items-center gap-2 text-xs">
		<span
			class={connected && analyticsSettings.autoSnapshots
				? 'icon-[mdi--record-circle-outline] text-lime-400'
				: 'icon-[mdi--pause-circle-outline] text-neutral-500'}
		></span>
		<span class="text-neutral-300">
			{#if !analyticsSettings.autoSnapshots}
				{t('autoSaveOff')}
			{:else if connected}
				{t('autoSaveOn', { minutes: analyticsSettings.autoSnapshotIntervalMin })}
			{:else}
				{t('autoSaveAfterConnect')}
			{/if}
		</span>
		<span class="ms-auto text-neutral-500"
			>{t('total', { count: analyticsState.snapshots.length })}</span
		>
	</div>
	{#if sinceLast !== undefined && sinceLast > 36 * 3.6e6}
		<div class="mt-1 text-xs text-amber-400">
			{t('staleData')}
		</div>
	{/if}
	<details class="mt-2">
		<summary class="cursor-pointer text-xs font-bold text-neutral-300">{t('whenTitle')}</summary>
		<div class="mt-2 flex flex-col gap-2 text-xs text-neutral-300">
			<p>
				{t('whenIntro')}
			</p>
			<ul class="list-disc pl-4">
				<li>
					<b>{t('whenCharge')}</b>
					{t('whenChargeText')}
				</li>
				<li>
					<b>{t('whenPhone')}</b>
					{t('whenPhoneText')}
				</li>
				<li><b>{t('whenTrip')}</b> {t('whenTripText')}</li>
				<li>{t('whenDaily')}</li>
			</ul>
			<p class="text-neutral-400">
				{t('browserLimits')}
			</p>
		</div>
	</details>
</section>

<!-- Manual tests -->
<details class="rounded-md border border-neutral-800 p-3" open={Boolean(active)}>
	<summary class="cursor-pointer text-sm font-bold text-neutral-300">
		{t('manualTest')}
		{#if active}<span class="text-lime-400">{t('running')}</span>{/if}
	</summary>
	<p class="mt-2 mb-2 text-xs text-neutral-400">
		{t('manualTestHint')}
	</p>
	{#if active && activeLive}
		<div class="flex flex-col gap-2">
			{#if hasData}
				<SessionCard session={activeLive} live />
			{:else}
				<div class="rounded-sm border-2 border-neutral-700 bg-neutral-800 p-3 text-sm">
					<b>{t('activeLabel')}</b>
					{active.kind === 'charging' ? t('activeCharging') : t('activeTrip')} · {t('activeStart')}
					{fmtDateTime(active.start!.createdAt)} · SOC {fmt(getValue(active.start, 'socBms'))} %
				</div>
			{/if}
			{#if active.kind === 'charging'}
				<label class="flex flex-col text-sm text-neutral-400">
					{t('meterEnd')}
					<input
						type="number"
						step="0.01"
						inputmode="decimal"
						class="mt-1 bg-neutral-700 p-2 text-neutral-100"
						bind:value={gridKwhEnd}
					/>
				</label>
			{/if}
			<div class="flex gap-2">
				<Button variant="primary" disabled={busy || !hasData} onclick={onFinish}>
					<span class="icon-[mdi--flag-checkered]"></span>{t('finish')}
				</Button>
				<Button variant="tertiary" disabled={busy} onclick={onCancel}>{t('cancel')}</Button>
			</div>
		</div>
	{:else}
		<div class="flex flex-col gap-2">
			<label class="flex flex-col text-sm text-neutral-400">
				{t('meterStart')}
				<input
					type="number"
					step="0.01"
					inputmode="decimal"
					placeholder="0"
					class="mt-1 bg-neutral-700 p-2 text-neutral-100"
					bind:value={gridKwhStart}
				/>
			</label>
			<div class="flex flex-wrap gap-2">
				<Button variant="secondary" disabled={busy || !hasData} onclick={() => onStart('charging')}>
					<span class="icon-[mdi--ev-plug-type2]"></span>{t('startCharging')}
				</Button>
				<Button variant="secondary" disabled={busy || !hasData} onclick={() => onStart('trip')}>
					<span class="icon-[mdi--car]"></span>{t('startTrip')}
				</Button>
			</div>
		</div>
	{/if}
</details>
