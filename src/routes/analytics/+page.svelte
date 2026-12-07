<script lang="ts">
	import { base } from '$app/paths';
	import {
		analyticsState,
		deleteSession,
		deleteSnapshot,
		exportBackup,
		finishSession,
		getActiveSession,
		importBackup,
		loadAnalytics,
		saveSession,
		saveSnapshot,
		startSession,
		takeLiveSnapshot
	} from '$lib/analytics/analytics.store.svelte';
	import { fmt, fmtDateTime, PARAM_METAS } from '$lib/analytics/format';
	import {
		getCellStats,
		getSnapshotProblems,
		getValue,
		snapshotsToCsv,
		snapshotToExportJson,
		type Snapshot
	} from '$lib/analytics/snapshot';
	import { bluetoothState } from '$lib/bluetooth.store.svelte';
	import SessionCard from '$lib/components/analytics/session-card.svelte';
	import ButtonLink from '$lib/components/button-link.svelte';
	import Button from '$lib/components/button.svelte';
	import { i18n } from '$lib/i18n/i18n';
	import { downloadJsonFile, downloadTextFile, fileTimestamp } from '$lib/utils/file.utils';
	import { onMount, untrack } from 'svelte';

	onMount(() => {
		if (!analyticsState.loaded) loadAnalytics();
	});

	/** Re-taken on every polling cycle so the page stays live. */
	const live = $derived.by(() => {
		void bluetoothState.heartbeat;
		return untrack(() => takeLiveSnapshot());
	});
	const hasData = $derived(Object.keys(live.params).length > 0);
	const problems = $derived(getSnapshotProblems(live));
	const cells = $derived(getCellStats(live));

	const active = $derived(getActiveSession());
	const activeLive = $derived(active ? { ...active, end: live } : undefined);
	const finished = $derived(analyticsState.sessions.filter((session) => session.end));

	let gridKwhStart = $state<number | undefined>(undefined);
	let gridKwhEnd = $state<number | undefined>(undefined);
	let message = $state('');
	let busy = $state(false);

	const flash = (text: string) => {
		message = text;
		setTimeout(() => (message = ''), 3000);
	};

	const confirmDataQuality = () => problems.ok || confirm(i18n.t('analytics.needFreshData'));

	const run = async (action: () => Promise<unknown>) => {
		busy = true;
		try {
			await action();
		} catch (error) {
			alert(String(error));
		} finally {
			busy = false;
		}
	};

	const onSaveSnapshot = () =>
		run(async () => {
			await saveSnapshot(takeLiveSnapshot());
			flash(i18n.t('analytics.snapshotSaved'));
		});

	const exportSnapshotJson = (snapshot: Snapshot) =>
		downloadJsonFile(
			snapshotToExportJson(snapshot, PARAM_METAS),
			`niro_spy_snapshot_${fileTimestamp(new Date(snapshot.createdAt))}.json`
		);

	const exportSnapshotsCsv = (snapshots: Snapshot[]) =>
		downloadTextFile(
			snapshotsToCsv(snapshots, PARAM_METAS),
			`niro_spy_snapshots_${fileTimestamp()}.csv`,
			'text/csv'
		);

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
			if (done.kind === 'charging' && gridKwhEnd !== undefined) {
				await saveSession({ ...done, gridKwhEnd });
			}
			gridKwhEnd = undefined;
		});
	};

	const onCancel = () => {
		if (active && confirm(i18n.t('analytics.confirmCancel'))) run(() => deleteSession(active.id));
	};

	const onBackup = () =>
		downloadJsonFile(exportBackup(), `niro_spy_backup_${fileTimestamp()}.json`);

	let fileInput: HTMLInputElement;
	const onImport = async (event: Event) => {
		const file = (event.target as HTMLInputElement).files?.[0];
		if (!file) return;
		run(async () => {
			const result = await importBackup(JSON.parse(await file.text()));
			flash(i18n.t('analytics.importDone', result));
		});
		fileInput.value = '';
	};

	const kpis = $derived([
		{ label: 'analytics.socBms', value: `${fmt(getValue(live, 'socBms'))} %` },
		{ label: 'analytics.socDisplay', value: `${fmt(getValue(live, 'socDisplay'), 0)} %` },
		{ label: 'analytics.soh', value: `${fmt(getValue(live, 'soh'))} %` },
		{ label: 'analytics.odometer', value: `${fmt(getValue(live, 'odometerKm'), 0)} км` },
		{ label: 'analytics.cec', value: `${fmt(getValue(live, 'cumulativeEnergyCharged'))} кВт·ч` },
		{ label: 'analytics.ced', value: `${fmt(getValue(live, 'cumulativeEnergyDischarged'))} кВт·ч` },
		{
			label: 'analytics.cellSpread',
			value: cells ? `${cells.spreadMv} мВ` : '—',
			hint: cells ? i18n.t('analytics.minCell', { no: cells.min.no }) : undefined
		},
		{
			label: 'analytics.batteryTemp',
			value: `${fmt(getValue(live, 'batteryMinTemp'), 0)}…${fmt(getValue(live, 'batteryMaxTemp'), 0)} °C`
		},
		{ label: 'analytics.acSessions', value: fmt(getValue(live, 'numberOfAcChargingSessions'), 0) }
	]);
</script>

<div
	class="mx-auto flex h-full w-full max-w-2xl flex-col gap-4 overflow-auto p-2 pb-8 dark:text-neutral-100"
>
	<div class="flex items-start gap-2 py-2">
		<ButtonLink href="{base}/" aria-label="Назад" variant="tertiary" size="compact">
			<span class="icon-[mdi--arrow-back]"></span>
		</ButtonLink>
		<h2 class="flex-grow text-center text-lg font-bold dark:text-neutral-400">
			{i18n.t('analytics.title')}
		</h2>
		<ButtonLink href="{base}/settings" aria-label="Настройки" variant="tertiary" size="compact">
			<span class="icon-[mdi--settings-outline]"></span>
		</ButtonLink>
	</div>

	{#if message}
		<div
			class="fixed right-2 bottom-12 z-20 rounded-sm border-2 border-lime-700 bg-lime-950 px-4 py-2 font-bold"
		>
			{message}
		</div>
	{/if}

	<!-- Live snapshot -->
	<section>
		<h3 class="mb-2 font-bold text-neutral-400">{i18n.t('analytics.now')}</h3>
		{#if !hasData}
			<p class="text-sm text-neutral-400">{i18n.t('analytics.noData')}</p>
		{:else}
			<div class="grid grid-cols-3 gap-2">
				{#each kpis as kpi (kpi.label)}
					<div class="rounded-sm bg-neutral-800 p-2">
						<div class="text-xs text-neutral-400">{i18n.t(kpi.label)}</div>
						<div class="font-bold">{kpi.value}</div>
						{#if kpi.hint}<div class="text-xs text-neutral-400">{kpi.hint}</div>{/if}
					</div>
				{/each}
			</div>
			<div class="mt-2 flex items-center gap-2 text-xs">
				{#if problems.ok}
					<span class="icon-[mdi--check-circle-outline] text-lime-400"></span>
					<span class="text-neutral-400">{i18n.t('analytics.dataFresh')}</span>
				{:else}
					<span class="icon-[mdi--alert-outline] text-amber-400"></span>
					<span class="text-amber-400">
						{#if problems.missing.length}{i18n.t('analytics.dataMissing', {
								fields: problems.missing.join(', ')
							})}{/if}
						{#if problems.stale.length}{i18n.t('analytics.dataStale', {
								fields: problems.stale.join(', ')
							})}{/if}
					</span>
				{/if}
			</div>
			<div class="mt-2 flex gap-2">
				<Button variant="primary" disabled={busy} onclick={onSaveSnapshot}>
					<span class="icon-[mdi--camera-outline]"></span>
					{i18n.t('analytics.saveSnapshot')}
				</Button>
				<Button variant="tertiary" onclick={() => exportSnapshotJson(takeLiveSnapshot())}>
					<span class="icon-[mdi--download]"></span>{i18n.t('analytics.exportJson')}
				</Button>
				<Button variant="tertiary" onclick={() => exportSnapshotsCsv([takeLiveSnapshot()])}>
					<span class="icon-[mdi--download]"></span>{i18n.t('analytics.exportCsv')}
				</Button>
			</div>
		{/if}
	</section>

	<!-- Charging / trip tests -->
	<section>
		<h3 class="mb-2 font-bold text-neutral-400">{i18n.t('analytics.tests')}</h3>
		{#if active && activeLive}
			<div class="flex flex-col gap-2">
				{#if hasData}
					<SessionCard session={activeLive} live />
				{:else}
					<div class="rounded-sm border-2 border-neutral-700 bg-neutral-800 p-3 text-sm">
						<b>{i18n.t('analytics.active')}:</b>
						{active.kind === 'charging' ? i18n.t('analytics.charging') : i18n.t('analytics.trip')}
						· {i18n.t('analytics.started')}
						{fmtDateTime(active.start.createdAt, i18n.resolvedLanguage)}
						· SOC {fmt(getValue(active.start, 'socBms'))} %
					</div>
				{/if}
				{#if active.kind === 'charging'}
					<label class="flex flex-col text-sm text-neutral-400">
						{i18n.t('analytics.gridKwhEndLabel')}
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
						<span class="icon-[mdi--flag-checkered]"></span>{i18n.t('analytics.finish')}
					</Button>
					<Button variant="tertiary" disabled={busy} onclick={onCancel}
						>{i18n.t('analytics.cancel')}</Button
					>
				</div>
			</div>
		{:else}
			<div class="flex flex-col gap-2">
				<label class="flex flex-col text-sm text-neutral-400">
					{i18n.t('analytics.gridKwhStartLabel')}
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
					<Button
						variant="secondary"
						disabled={busy || !hasData}
						onclick={() => onStart('charging')}
					>
						<span class="icon-[mdi--ev-plug-type2]"></span>{i18n.t('analytics.startCharging')}
					</Button>
					<Button variant="secondary" disabled={busy || !hasData} onclick={() => onStart('trip')}>
						<span class="icon-[mdi--car]"></span>{i18n.t('analytics.startTrip')}
					</Button>
				</div>
				<p class="text-xs text-neutral-400">{i18n.t('analytics.startHint')}</p>
			</div>
		{/if}
	</section>

	<!-- History -->
	<section>
		<h3 class="mb-2 font-bold text-neutral-400">{i18n.t('analytics.history')}</h3>
		{#if !finished.length}
			<p class="text-sm text-neutral-400">{i18n.t('analytics.noSessions')}</p>
		{/if}
		<div class="flex flex-col gap-2">
			{#each finished as session (session.id)}
				<SessionCard {session} />
			{/each}
		</div>
	</section>

	<!-- Snapshots & backup -->
	<section>
		<details>
			<summary class="cursor-pointer font-bold text-neutral-400">
				{i18n.t('analytics.snapshots')} ({analyticsState.snapshots.length})
			</summary>
			<div class="mt-2 flex flex-col">
				{#each analyticsState.snapshots as snapshot (snapshot.id)}
					<div
						class="flex items-center justify-between gap-2 border-b border-neutral-700 py-1 text-sm"
					>
						<div>
							<div>{fmtDateTime(snapshot.createdAt, i18n.resolvedLanguage)}</div>
							<div class="text-xs text-neutral-400">
								{i18n.t(`analytics.kind_${snapshot.kind}`)} · SOC {fmt(
									getValue(snapshot, 'socBms')
								)} % ·
								{fmt(getValue(snapshot, 'odometerKm'), 0)} км
							</div>
						</div>
						<div class="flex gap-1">
							<Button
								variant="tertiary"
								size="compact"
								aria-label="JSON"
								onclick={() => exportSnapshotJson(snapshot)}
							>
								<span class="icon-[mdi--download]"></span>
							</Button>
							<Button
								variant="tertiary"
								size="compact"
								aria-label={i18n.t('analytics.delete')}
								onclick={() =>
									confirm(i18n.t('analytics.confirmDelete')) && deleteSnapshot(snapshot.id)}
							>
								<span class="icon-[mdi--delete-outline]"></span>
							</Button>
						</div>
					</div>
				{/each}
			</div>
		</details>
		<div class="mt-4 flex flex-wrap gap-2">
			<Button
				variant="tertiary"
				size="compact"
				disabled={!analyticsState.snapshots.length}
				onclick={() => exportSnapshotsCsv([...analyticsState.snapshots].reverse())}
			>
				<span class="icon-[mdi--file-delimited-outline]"></span>{i18n.t('analytics.allCsv')}
			</Button>
			<Button variant="tertiary" size="compact" onclick={onBackup}>
				<span class="icon-[mdi--database-export-outline]"></span>{i18n.t('analytics.backup')}
			</Button>
			<Button variant="tertiary" size="compact" onclick={() => fileInput.click()}>
				<span class="icon-[mdi--database-import-outline]"></span>{i18n.t('analytics.importBackup')}
			</Button>
			<input
				bind:this={fileInput}
				type="file"
				accept="application/json,.json"
				class="hidden"
				onchange={onImport}
			/>
		</div>
	</section>
</div>
