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
		snapshotToExportJson,
		type AutoReason
	} from '$lib/analytics/snapshot';
	import { bluetoothState } from '$lib/bluetooth.store.svelte';
	import Button from '$lib/components/button.svelte';
	import { downloadJsonFile, downloadTextFile, fileTimestamp } from '$lib/utils/file.utils';
	import { untrack } from 'svelte';
	import { syncState } from '$lib/analytics/sync.svelte';
	import SessionCard from './session-card.svelte';
	import { flash, runAction } from './toast.svelte';

	let { onOpenData }: { onOpenData?: () => void } = $props();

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
	const cells = $derived(getCellStats(live));

	const active = $derived(getActiveSession());
	const activeLive = $derived(active ? { ...active, end: live } : undefined);

	const lastSnapshot = $derived(analyticsState.snapshots[0]);
	const sinceLast = $derived.by(() => {
		void bluetoothState.heartbeat;
		return lastSnapshot ? Date.now() - lastSnapshot.createdAt : undefined;
	});

	const REASONS: Record<AutoReason, string> = {
		connect: 'подключение',
		interval: 'по расписанию',
		chargingStarted: 'зарядка началась',
		chargingStopped: 'зарядка закончилась',
		hidden: 'приложение свёрнуто'
	};

	let gridKwhStart = $state<number | undefined>(undefined);
	let gridKwhEnd = $state<number | undefined>(undefined);
	let busy = $state(false);

	const run = async (action: () => Promise<unknown>, success?: string) => {
		busy = true;
		await runAction(action, success);
		busy = false;
	};

	const confirmDataQuality = () =>
		problems.ok ||
		confirm(
			'Ключевые параметры отсутствуют или устарели — результат может быть неточным. Продолжить?'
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
			if (done.kind === 'charging' && gridKwhEnd !== undefined)
				await saveSession({ ...done, gridKwhEnd });
			gridKwhEnd = undefined;
		}, 'Тест завершён — результат во вкладке «Зарядки» / «Поездки»');
	};

	const onCancel = () => {
		if (active && confirm('Отменить тест? Снимок «до» останется в истории.'))
			run(() => deleteSession(active.id));
	};

	const kpis = $derived([
		{ label: 'SOC BMS', value: `${fmt(getValue(live, 'socBms'))} %` },
		{ label: 'SOC дисплей', value: `${fmt(getValue(live, 'socDisplay'), 0)} %` },
		{ label: 'SOH', value: `${fmt(getValue(live, 'soh'))} %` },
		{ label: 'Пробег', value: `${fmt(getValue(live, 'odometerKm'), 0)} км` },
		{ label: 'Заряжено всего', value: `${fmt(getValue(live, 'cumulativeEnergyCharged'))} кВт·ч` },
		{
			label: 'Разряжено всего',
			value: `${fmt(getValue(live, 'cumulativeEnergyDischarged'))} кВт·ч`
		},
		{
			label: 'Разброс ячеек',
			value: cells ? `${cells.spreadMv} мВ` : '—',
			hint: cells ? `мин. №${cells.min.no}` : undefined
		},
		{
			label: 'Темп. батареи',
			value: `${fmt(getValue(live, 'batteryMinTemp'), 0)}…${fmt(getValue(live, 'batteryMaxTemp'), 0)} °C`
		},
		{
			label: 'Мощность',
			value: `${fmt((getValue(live, 'batteryPower') ?? NaN) / -1000, 2)} кВт`,
			hint: 'плюс = заряд'
		}
	]);
</script>

<!-- Off-device copy -->
{#if !syncConfigured}
	<section class="rounded-sm border-2 border-amber-700 bg-amber-950/40 p-3 text-sm">
		<div class="flex items-center gap-2 font-bold text-amber-300">
			<span class="icon-[mdi--cellphone-lock]"></span>Данные хранятся только на этом телефоне
		</div>
		<p class="mt-1 text-xs text-neutral-300">
			Сайт статический, своего сервера у него нет. Чтобы каждый снимок сразу копировался в облако
			(приватный GitHub Gist) — один раз вставьте токен. После этого копия отправляется сама через
			несколько секунд после подключения, начала или конца зарядки и при сворачивании приложения.
		</p>
		{#if onOpenData}
			<div class="mt-2">
				<Button variant="secondary" size="compact" onclick={onOpenData}>
					<span class="icon-[mdi--cloud-sync-outline]"></span>Настроить синхронизацию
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
			Отправка в Gist…
		{:else if analyticsMeta.lastSyncError}
			<span class="text-amber-400">Синхронизация не удалась — повторю при следующем изменении.</span
			>
		{:else if sinceSync !== undefined}
			В облаке: {fmtDuration(sinceSync)} назад{syncState.dirty ? ' · есть новые данные' : ''}
		{:else}
			Синхронизация настроена, ещё не отправлялось
		{/if}
	</div>
{/if}

<!-- Auto-save status -->
<section
	class={[
		'rounded-sm border-2 p-3 text-sm',
		connected && analyticsSettings.autoSnapshots
			? 'border-lime-800 bg-lime-950/40'
			: 'border-neutral-700 bg-neutral-800'
	]}
>
	<div class="flex items-center gap-2 font-bold">
		<span
			class={connected && analyticsSettings.autoSnapshots
				? 'icon-[mdi--record-circle-outline] text-lime-400'
				: 'icon-[mdi--pause-circle-outline] text-neutral-400'}
		></span>
		{#if !analyticsSettings.autoSnapshots}
			Автосохранение выключено (Настройки)
		{:else if connected}
			Автосохранение работает · каждые {analyticsSettings.autoSnapshotIntervalMin} мин
		{:else}
			Автосохранение ждёт подключения к сканеру
		{/if}
	</div>
	<div class="mt-1 text-xs text-neutral-400">
		{#if analyticsState.lastAutoSnapshot}
			Последний автоснимок: {fmtDateTime(analyticsState.lastAutoSnapshot.at)} ({REASONS[
				analyticsState.lastAutoSnapshot.reason
			]}).
		{/if}
		{#if lastSnapshot}
			Последний снимок {fmtDuration(sinceLast)} назад · всего {analyticsState.snapshots.length}.
		{:else}
			Снимков пока нет.
		{/if}
		{#if sinceLast !== undefined && sinceLast > 36 * 3.6e6}
			<span class="text-amber-400"
				>Давно не было данных — подключитесь, чтобы не пропустить зарядку.</span
			>
		{/if}
	</div>
	<details class="mt-2">
		<summary class="cursor-pointer text-xs font-bold text-neutral-300"
			>Когда запускать Niro Spy?</summary
		>
		<div class="mt-2 flex flex-col gap-2 text-xs text-neutral-300">
			<p>
				Достаточно открыть приложение и нажать «Подключиться» — снимки сохраняются сами. Каждая пара
				снимков автоматически превращается в поездку, зарядку или стоянку.
			</p>
			<ul class="list-disc pl-4">
				<li>
					<b>Перед тем как поставить на зарядку</b> и <b>после неё</b> (до того как включать печку) —
					зарядка, ёмкость, КПД и стоимость посчитаются сами. Останется ввести кВт·ч из приложения зарядного
					устройства.
				</li>
				<li>
					<b>Если телефон может остаться в машине на зарядке</b> — включите полноэкранный режим (экран
					не гаснет) и оставьте подключённым: будет кривая зарядки и точное деление день/ночь.
				</li>
				<li><b>В начале и в конце поездки</b> — расход по температуре и рекуперация.</li>
				<li>Хотя бы раз в 1–2 дня — потери на стоянке и состояние АКБ 12 В.</li>
			</ul>
			<p class="text-neutral-400">
				Ограничения браузера: подключение каждый раз требует нажатия; когда экран выключен или
				приложение свёрнуто, запись останавливается (при сворачивании сохраняется последний снимок).
			</p>
		</div>
	</details>
</section>

<!-- Live -->
<section>
	<h3 class="mb-2 font-bold text-neutral-400">Сейчас</h3>
	{#if !hasData}
		<p class="text-sm text-neutral-400">
			Нет данных. Подключитесь к сканеру (или включите демо-режим).
		</p>
	{:else}
		<div class="grid grid-cols-3 gap-2">
			{#each kpis as kpi (kpi.label)}
				<div class="rounded-sm bg-neutral-800 p-2">
					<div class="text-xs text-neutral-400">{kpi.label}</div>
					<div class="font-bold">{kpi.value}</div>
					{#if kpi.hint}<div class="text-xs text-neutral-400">{kpi.hint}</div>{/if}
				</div>
			{/each}
		</div>
		<div class="mt-2 flex items-center gap-2 text-xs">
			{#if problems.ok}
				<span class="icon-[mdi--check-circle-outline] text-lime-400"></span>
				<span class="text-neutral-400">Данные актуальны</span>
			{:else}
				<span class="icon-[mdi--alert-outline] text-amber-400"></span>
				<span class="text-amber-400">
					{#if problems.missing.length}Нет: {problems.missing.join(', ')}.{/if}
					{#if problems.stale.length}Устарели (>60 с): {problems.stale.join(', ')}.{/if}
				</span>
			{/if}
		</div>
		<div class="mt-2 flex flex-wrap gap-2">
			<Button
				variant="primary"
				disabled={busy}
				onclick={() => run(() => saveSnapshot(takeLiveSnapshot()), 'Снимок сохранён')}
			>
				<span class="icon-[mdi--camera-outline]"></span>Сохранить снимок
			</Button>
			<Button
				variant="tertiary"
				onclick={() => {
					const snapshot = takeLiveSnapshot();
					downloadJsonFile(
						snapshotToExportJson(snapshot, PARAM_METAS),
						`niro_spy_snapshot_${fileTimestamp()}.json`
					);
					flash('JSON скачан');
				}}
			>
				<span class="icon-[mdi--download]"></span>JSON
			</Button>
			<Button
				variant="tertiary"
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
	{/if}
</section>

<!-- Manual tests -->
<section>
	<h3 class="mb-1 font-bold text-neutral-400">Тест вручную</h3>
	<p class="mb-2 text-xs text-neutral-400">
		Необязательно: зарядки и поездки находятся по автоснимкам. Тест нужен, когда хочется явно
		отметить начало и конец и сразу ввести счётчик зарядного устройства.
	</p>
	{#if active && activeLive}
		<div class="flex flex-col gap-2">
			{#if hasData}
				<SessionCard session={activeLive} live />
			{:else}
				<div class="rounded-sm border-2 border-neutral-700 bg-neutral-800 p-3 text-sm">
					<b>Идёт:</b>
					{active.kind === 'charging' ? 'зарядка' : 'поездка / стоянка'} · начало
					{fmtDateTime(active.start!.createdAt)} · SOC {fmt(getValue(active.start, 'socBms'))} %
				</div>
			{/if}
			{#if active.kind === 'charging'}
				<label class="flex flex-col text-sm text-neutral-400">
					Счётчик зарядного устройства в конце, кВт·ч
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
					<span class="icon-[mdi--flag-checkered]"></span>Завершить
				</Button>
				<Button variant="tertiary" disabled={busy} onclick={onCancel}>Отменить</Button>
			</div>
		</div>
	{:else}
		<div class="flex flex-col gap-2">
			<label class="flex flex-col text-sm text-neutral-400">
				Счётчик зарядного устройства сейчас, кВт·ч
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
					<span class="icon-[mdi--ev-plug-type2]"></span>Начать тест зарядки
				</Button>
				<Button variant="secondary" disabled={busy || !hasData} onclick={() => onStart('trip')}>
					<span class="icon-[mdi--car]"></span>Начать тест поездки
				</Button>
			</div>
		</div>
	{/if}
</section>
