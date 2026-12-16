<script lang="ts">
	import {
		analyticsSettings,
		analyticsState,
		deleteSession,
		saveSession
	} from '$lib/analytics/analytics.store.svelte';
	import {
		fmt,
		fmtDateTime,
		fmtDuration,
		fmtPercent,
		toDateTimeLocal
	} from '$lib/analytics/format';
	import { getValue } from '$lib/analytics/snapshot';
	import type { ChargerType, TestSession } from '$lib/analytics/sessions';
	import type { ChargeEntry } from '$lib/analytics/stats';
	import Button from '$lib/components/button.svelte';
	import EChart from './echart.svelte';
	import KvRow from './kv-row.svelte';
	import { runAction } from './toast.svelte';

	let { entry }: { entry: ChargeEntry } = $props();

	const cur = $derived(analyticsSettings.tariff.currency);

	const SOURCE_LABELS: Record<ChargeEntry['source'], string> = {
		test: 'тест',
		manual: 'вручную',
		auto: 'автоснимки',
		detected: 'обнаружена',
		ocpp: 'станция'
	};
	const sourceLabel = $derived(
		entry.source === 'detected'
			? entry.gridSource === 'ocpp'
				? 'обнаружена · станция'
				: entry.gridEstimated
					? 'обнаружена · оценка'
					: 'обнаружена'
			: SOURCE_LABELS[entry.source]
	);

	const WARNINGS: Record<string, string> = {
		counterDecreased: 'Накопительный счётчик уменьшился — возможен сброс или ошибка декодирования.',
		smallSocDelta: 'Маленькое изменение SOC — оценка ёмкости неточная.',
		capacityAboveNominal: 'Ёмкость выше номинала — проверьте исходные данные.',
		implausibleEfficiency: 'Неправдоподобный КПД — проверьте показания зарядного устройства.'
	};

	const NIGHT_SOURCE: Record<ChargeEntry['nightShareSource'], string> = {
		manual: 'задано вручную',
		snapshots: 'по автоснимкам',
		time: 'по времени, мощность считается постоянной'
	};

	/** Snapshots inside the charge for the curve. */
	const curve = $derived(
		analyticsState.snapshots
			.filter(
				(snapshot) =>
					snapshot.createdAt >= entry.startAt - 1000 &&
					snapshot.createdAt <= entry.endAt + 60_000 &&
					getValue(snapshot, 'socBms') !== undefined
			)
			.sort((a, b) => a.createdAt - b.createdAt)
	);

	const chartOption = $derived({
		legend: { top: 0, itemWidth: 12, itemGap: 8, textStyle: { fontSize: 10 } },
		xAxis: { type: 'time', splitNumber: 4, axisLabel: { hideOverlap: true, fontSize: 10 } },
		yAxis: [
			{ type: 'value', name: 'кВт', splitLine: { show: false } },
			{ type: 'value', name: '%', min: 0, max: 100 }
		],
		series: [
			{
				name: 'Мощность заряда, кВт',
				type: 'line',
				showSymbol: false,
				step: 'end',
				data: curve
					.filter((snapshot) => getValue(snapshot, 'batteryPower') !== undefined)
					.map((snapshot) => [
						snapshot.createdAt,
						+Math.max(0, -getValue(snapshot, 'batteryPower')! / 1000).toFixed(2)
					])
			},
			{
				name: 'SOC BMS',
				type: 'line',
				yAxisIndex: 1,
				showSymbol: false,
				data: curve.map((snapshot) => [snapshot.createdAt, getValue(snapshot, 'socBms')])
			},
			{
				name: 'Темп. батареи, °C',
				type: 'line',
				showSymbol: false,
				data: curve
					.filter((snapshot) => getValue(snapshot, 'batteryMaxTemp') !== undefined)
					.map((snapshot) => [snapshot.createdAt, getValue(snapshot, 'batteryMaxTemp')])
			}
		]
	});

	const session = $derived(entry.session);

	const update = (patch: Partial<TestSession>) =>
		runAction(async () => {
			if (!session) return;
			const updated = { ...$state.snapshot(session), ...patch };
			const start = updated.chargeStartedAt ?? updated.start?.createdAt ?? updated.startedAt;
			const end = updated.chargeEndedAt ?? updated.end?.createdAt ?? updated.endedAt;
			if (start !== undefined && end !== undefined && !(start < end))
				throw new Error('Время окончания должно быть позже начала.');
			await saveSession(session, patch);
		});

	const parseNumber = (value: string) => {
		const number = parseFloat(value.replace(',', '.'));
		return Number.isFinite(number) && number >= 0 ? number : undefined;
	};

	let detectedGridKwh = $state<number | undefined>();

	const GRID_LABEL: Record<NonNullable<ChargeEntry['gridSource']>, string> = {
		ocpp: 'станция',
		charger_manual: 'введено',
		estimate: 'оценка',
		receipt: 'по чеку'
	};
	const isPublic = $derived(entry.location === 'public');
	const PUBLIC_HINT: Record<NonNullable<ChargeEntry['publicHint']>, string> = {
		dc_power: 'Мощность была выше 11 кВт — похоже на быструю DC-зарядку.',
		no_wallbox_session: 'Домашняя станция эту зарядку не видела — похоже, заряжались не дома.'
	};

	/* Public charge: receipt data. */
	let publicOpen = $state(false);
	$effect(() => {
		if (entry.publicHint) publicOpen = true;
	});
	let publicType = $state<ChargerType>('AC');
	$effect(() => {
		if (entry.chargerType) publicType = entry.chargerType;
	});
	let publicKwh = $state<number | undefined>();
	let publicPrice = $state<number | undefined>();
	let publicTotal = $state<number | undefined>();
	// Editing a saved public charge: start from what is stored.
	$effect(() => {
		if (session?.location !== 'public') return;
		publicKwh ??= session.gridKwh;
		publicPrice ??= session.pricePerKwh;
		publicTotal ??= session.totalCost;
	});

	const savePublic = () =>
		runAction(async () => {
			if (publicTotal === undefined && publicPrice === undefined)
				throw new Error('Укажите сумму по чеку или цену за кВт·ч.');
			const fields: Partial<TestSession> = {
				location: 'public',
				chargerType: publicType,
				gridKwh: publicKwh,
				pricePerKwh: publicPrice,
				totalCost: publicTotal
			};
			if (session) await saveSession(session, fields);
			else if (entry.segment)
				await saveSession({
					id: entry.id,
					kind: 'charging',
					source: 'auto',
					start: $state.snapshot(entry.segment.start),
					end: $state.snapshot(entry.segment.end),
					...fields
				});
			publicOpen = false;
		}, 'Публичная зарядка сохранена');

	const confirmDetected = () =>
		runAction(async () => {
			const gridKwh = detectedGridKwh;
			if (!entry.segment || gridKwh === undefined || !Number.isFinite(gridKwh) || gridKwh <= 0)
				throw new Error('Введите положительное показание энергии зарядного устройства.');
			await saveSession({
				id: entry.id,
				kind: 'charging',
				source: 'auto',
				start: $state.snapshot(entry.segment.start),
				end: $state.snapshot(entry.segment.end),
				gridKwh
			});
		}, 'Показание зарядного устройства сохранено');

	const remove = () => {
		if (session && confirm('Удалить эту зарядку?')) deleteSession(session.id);
	};

	const fuelio = $derived.by(() => {
		const date = new Date(entry.endAt);
		return [
			['Дата', date.toLocaleDateString('ru-RU')],
			['Время', date.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })],
			['Пробег', entry.odometer !== undefined ? fmt(entry.odometer, 0) : '—'],
			['кВт·ч', fmt(entry.gridKwh, 2)],
			['Цена/кВт·ч', fmt(entry.cost?.pricePerKwh, 4)],
			['Сумма', fmt(entry.cost?.total, 2)],
			['Полный бак', (entry.socEnd ?? 0) >= 100 ? 'Да' : 'Нет']
		];
	});

	const copyFuelio = () =>
		navigator.clipboard?.writeText(fuelio.map(([key, value]) => `${key}: ${value}`).join('\n'));

	const analysis = $derived(entry.analysis?.done ? entry.analysis : undefined);
</script>

<article class="rounded-sm border-2 border-neutral-700 bg-neutral-800 p-3 text-sm">
	<header class="mb-2 flex items-start justify-between gap-2">
		<div>
			<div class="flex flex-wrap items-center gap-2 font-bold text-neutral-100">
				<span class="icon-[mdi--ev-plug-type2] text-lime-400"></span>
				Зарядка
				<span
					class={[
						'rounded-xs px-1 text-xs font-normal',
						entry.gridEstimated ? 'bg-amber-800' : 'bg-neutral-600'
					]}>{sourceLabel}</span
				>
				{#if isPublic}
					<span class="rounded-xs bg-sky-800 px-1 text-xs font-normal"
						>публичная{entry.chargerType ? ` · ${entry.chargerType}` : ''}</span
					>
				{/if}
			</div>
			<div class="text-xs text-neutral-400">
				{fmtDateTime(entry.startAt)} → {fmtDateTime(entry.endAt)}
			</div>
		</div>
		{#if session}
			<Button variant="tertiary" size="compact" aria-label="Удалить" onclick={remove}>
				<span class="icon-[mdi--delete-outline]"></span>
			</Button>
		{/if}
	</header>

	{#if entry.source === 'detected' && entry.gridEstimated && !isPublic}
		<div class="mb-3 rounded-sm border border-amber-700/60 bg-amber-950/30 p-2">
			{#if entry.publicHint}
				<p class="mb-2 text-xs text-sky-300">{PUBLIC_HINT[entry.publicHint]}</p>
			{/if}
			<label class="flex flex-col text-xs text-amber-200" for="grid-{entry.id}">
				Сколько кВт·ч показала станция за эту зарядку?
			</label>
			<div class="mt-1 flex gap-2">
				<input
					id="grid-{entry.id}"
					type="number"
					min="0"
					step="0.01"
					inputmode="decimal"
					placeholder="например 21.4"
					class="w-full bg-neutral-700 p-2 text-base text-neutral-100"
					bind:value={detectedGridKwh}
				/>
				<Button variant="primary" size="compact" onclick={confirmDetected}>Сохранить</Button>
			</div>
			<p class="mt-1 text-[11px] text-neutral-400">
				Пока энергия из сети и стоимость — оценка по КПД.
			</p>
			{#if !publicOpen}
				<button
					class="mt-2 text-xs font-bold text-sky-400 underline"
					onclick={() => (publicOpen = true)}
				>
					Это была публичная зарядка
				</button>
			{/if}
		</div>
	{/if}

	{#snippet publicForm()}
		<div class="flex flex-col gap-2 text-xs text-neutral-400">
			<div class="flex gap-1">
				{#each ['AC', 'DC'] as const as type (type)}
					<button
						class={[
							'grow rounded-sm px-2 py-1 font-bold',
							publicType === type ? 'bg-sky-600 text-white' : 'bg-neutral-700 text-neutral-200'
						]}
						onclick={() => (publicType = type)}
						>{type === 'AC' ? 'AC (Type 2)' : 'DC (быстрая)'}</button
					>
				{/each}
			</div>
			<div class="grid grid-cols-3 gap-2">
				<label class="flex flex-col">
					кВт·ч по чеку
					<input
						type="number"
						min="0"
						step="0.01"
						inputmode="decimal"
						class="mt-1 bg-neutral-700 p-1 text-base text-neutral-100"
						bind:value={publicKwh}
					/>
				</label>
				<label class="flex flex-col">
					Цена за кВт·ч
					<input
						type="number"
						min="0"
						step="0.001"
						inputmode="decimal"
						class="mt-1 bg-neutral-700 p-1 text-base text-neutral-100"
						bind:value={publicPrice}
					/>
				</label>
				<label class="flex flex-col">
					Сумма, {cur}
					<input
						type="number"
						min="0"
						step="0.01"
						inputmode="decimal"
						class="mt-1 bg-neutral-700 p-1 text-base text-neutral-100"
						bind:value={publicTotal}
					/>
				</label>
			</div>
			<p class="text-[11px]">
				Достаточно суммы или цены. Без кВт·ч энергия оценивается по батарее. Публичные зарядки не
				входят в домашнюю статистику (средняя цена, экономия ночью).
			</p>
			<Button variant="primary" size="compact" onclick={savePublic}>Сохранить как публичную</Button>
		</div>
	{/snippet}

	{#if publicOpen && !isPublic}
		<div class="mb-3 rounded-sm border border-sky-700/60 bg-sky-950/30 p-2">
			<div class="mb-2 text-xs font-bold text-sky-200">Публичная зарядка</div>
			{@render publicForm()}
		</div>
	{/if}

	<div class="grid grid-cols-3 gap-2">
		<div class="rounded-sm bg-neutral-900/60 p-2">
			<div class="text-[11px] text-neutral-400">Стоимость</div>
			<div class="text-lg leading-tight font-bold">
				{entry.cost ? `${entry.gridEstimated ? '≈' : ''}${fmt(entry.cost.total, 2)}` : '—'}
				<span class="text-xs text-neutral-400">{cur}</span>
			</div>
			<div class="text-[11px] text-neutral-500">
				{entry.cost ? `${fmt(entry.cost.pricePerKwh, 3)} ${cur}/кВт·ч` : ''}
			</div>
		</div>
		<div class="rounded-sm bg-neutral-900/60 p-2">
			<div class="text-[11px] text-neutral-400">Из сети</div>
			<div class="text-lg leading-tight font-bold">
				{entry.gridKwh === undefined
					? '—'
					: `${entry.gridEstimated ? '≈' : ''}${fmt(entry.gridKwh, 1)}`}
				<span class="text-xs text-neutral-400">кВт·ч</span>
			</div>
			<div class="text-[11px] text-neutral-500">
				{entry.gridSource ? GRID_LABEL[entry.gridSource] : ''}{isPublic
					? ''
					: ` · ночью ${fmtPercent(entry.nightShare, 0)}`}
			</div>
		</div>
		<div class="rounded-sm bg-neutral-900/60 p-2">
			<div class="text-[11px] text-neutral-400">Заряд</div>
			<div class="text-lg leading-tight font-bold">
				{entry.socStart !== undefined || entry.socEnd !== undefined
					? `${fmt(entry.socStart, 0)}→${fmt(entry.socEnd, 0)}`
					: '—'}<span class="text-xs text-neutral-400">%</span>
			</div>
			<div class="text-[11px] text-neutral-500">
				{entry.efficiency !== undefined ? `КПД ${fmtPercent(entry.efficiency, 0)}` : ''}
			</div>
		</div>
	</div>
	{#if entry.bmsChargingAtLastSnapshot}
		<p class="mt-2 text-xs text-amber-400">На последнем снимке зарядка ещё шла.</p>
	{/if}

	{#if curve.length >= 3}
		<div class="mt-2">
			<EChart option={chartOption} height={170} />
		</div>
	{/if}

	<details class="mt-2">
		<summary class="cursor-pointer text-xs text-neutral-400">Подробнее</summary>
		<div class="mt-1">
			<KvRow
				label="Длительность"
				value={fmtDuration(entry.endAt - entry.startAt)}
				hint={entry.timeSource === 'wallbox'
					? 'по станции — точное время'
					: entry.timeSource === 'snapshot_window'
						? 'между снимками — точное время неизвестно'
						: entry.timeSource === 'bms_transitions_observed'
							? 'по смене статуса BMS'
							: 'введено вручную'}
			/>
			<KvRow
				label={entry.gridEstimated ? 'Из сети (оценка)' : 'Из сети (станция)'}
				value={entry.gridKwh === undefined ? 'нет показания' : `${fmt(entry.gridKwh, 2)} кВт·ч`}
			/>
			{#if entry.batteryKwh !== undefined}
				<KvRow label="В батарею (BMS)" value="{fmt(entry.batteryKwh, 2)} кВт·ч" />
			{/if}
			{#if entry.efficiency !== undefined}
				<KvRow
					label="КПД / потери"
					value="{fmtPercent(entry.efficiency)} / {fmt(analysis?.lossesKwh, 2)} кВт·ч"
				/>
			{/if}
			{#if entry.capacity !== undefined}
				<KvRow
					label="Ёмкость батареи (оценка)"
					value="{fmt(entry.capacity)} кВт·ч"
					hint="{fmtPercent(
						entry.capacity / analyticsSettings.nominalCapacityKwh
					)} от {analyticsSettings.nominalCapacityKwh} кВт·ч"
				/>
			{/if}
			<KvRow
				label="Ночной тариф"
				value={fmtPercent(entry.nightShare, 0)}
				hint={NIGHT_SOURCE[entry.nightShareSource]}
			/>
			{#if entry.cost}
				<KvRow
					label="День / ночь"
					value="{fmt(entry.cost.dayKwh, 1)} / {fmt(entry.cost.nightKwh, 1)} кВт·ч"
				/>
			{/if}
			{#if analysis?.cellsEnd}
				<KvRow
					label="Разброс ячеек до / после"
					value="{analysis.cellsStart?.spreadMv ?? '—'} / {analysis.cellsEnd.spreadMv} мВ"
				/>
			{/if}
		</div>
	</details>
	{#if session}
		<details class="mt-2">
			<summary class="cursor-pointer text-xs text-neutral-400">Изменить</summary>
			<div class="mt-2 flex gap-1 text-xs">
				<button
					class={[
						'grow rounded-sm px-2 py-1 font-bold',
						!isPublic ? 'bg-neutral-600 text-white' : 'bg-neutral-800 text-neutral-400'
					]}
					onclick={() =>
						isPublic &&
						update({
							location: 'home',
							chargerType: undefined,
							pricePerKwh: undefined,
							totalCost: undefined
						})}>Дома</button
				>
				<button
					class={[
						'grow rounded-sm px-2 py-1 font-bold',
						isPublic ? 'bg-sky-700 text-white' : 'bg-neutral-800 text-neutral-400'
					]}
					onclick={() => (publicOpen = true)}>Публичная</button
				>
			</div>
			{#if publicOpen || isPublic}
				<div class="mt-2">{@render publicForm()}</div>
			{/if}
			<div class="mt-2 grid grid-cols-2 gap-2 text-xs text-neutral-400">
				{#if session.gridKwhStart !== undefined || session.gridKwhEnd !== undefined}
					<label class="flex flex-col">
						Счётчик в начале, кВт·ч
						<input
							type="number"
							min="0"
							step="0.01"
							inputmode="decimal"
							class="mt-1 bg-neutral-700 p-1 text-base text-neutral-100"
							value={session.gridKwhStart ?? ''}
							onchange={(e) => update({ gridKwhStart: parseNumber(e.currentTarget.value) })}
						/>
					</label>
					<label class="flex flex-col">
						Счётчик в конце, кВт·ч
						<input
							type="number"
							min="0"
							step="0.01"
							inputmode="decimal"
							class="mt-1 bg-neutral-700 p-1 text-base text-neutral-100"
							value={session.gridKwhEnd ?? ''}
							onchange={(e) => update({ gridKwhEnd: parseNumber(e.currentTarget.value) })}
						/>
					</label>
				{:else}
					<label class="col-span-2 flex flex-col">
						Из сети, кВт·ч
						<input
							type="number"
							min="0"
							step="0.01"
							inputmode="decimal"
							class="mt-1 bg-neutral-700 p-1 text-base text-neutral-100"
							value={session.gridKwh ?? ''}
							onchange={(e) =>
								update({
									gridKwh: parseNumber(e.currentTarget.value),
									gridKwhEstimated: undefined
								})}
						/>
					</label>
				{/if}
				<label class="col-span-2 flex flex-col">
					Начало по зарядному устройству
					<input
						type="datetime-local"
						class="mt-1 bg-neutral-700 p-1 text-base text-neutral-100"
						value={session.chargeStartedAt === undefined
							? ''
							: toDateTimeLocal(session.chargeStartedAt)}
						onchange={(e) =>
							update({
								chargeStartedAt: e.currentTarget.value
									? new Date(e.currentTarget.value).getTime()
									: undefined
							})}
					/>
				</label>
				<label class="col-span-2 flex flex-col">
					Окончание по зарядному устройству
					<input
						type="datetime-local"
						class="mt-1 bg-neutral-700 p-1 text-base text-neutral-100"
						value={session.chargeEndedAt === undefined
							? ''
							: toDateTimeLocal(session.chargeEndedAt)}
						onchange={(e) =>
							update({
								chargeEndedAt: e.currentTarget.value
									? new Date(e.currentTarget.value).getTime()
									: undefined
							})}
					/>
				</label>
				{#if !isPublic}
					<label class="col-span-2 flex flex-col">
						<span class="flex justify-between">
							<span
								>Доля ночного тарифа: <b class="text-neutral-100"
									>{fmtPercent(entry.nightShare, 0)}</b
								></span
							>
							<button class="underline" onclick={() => update({ nightShareOverride: undefined })}>
								авто: {fmtPercent(analysis?.autoNightShare, 0)}
							</button>
						</span>
						<input
							type="range"
							min="0"
							max="100"
							value={Math.round(entry.nightShare * 100)}
							onchange={(e) => update({ nightShareOverride: Number(e.currentTarget.value) / 100 })}
						/>
					</label>
				{/if}
			</div>
		</details>
	{/if}

	{#if entry.cost}
		<details class="mt-2">
			<summary class="cursor-pointer text-xs text-neutral-400">Для Fuelio</summary>
			<div class="mt-2 grid grid-cols-2 gap-x-4 text-xs">
				{#each fuelio as [key, value] (key)}
					<span class="text-neutral-400">{key}</span><span class="font-bold">{value}</span>
				{/each}
			</div>
			<Button variant="tertiary" size="compact" onclick={copyFuelio}>
				<span class="icon-[mdi--content-copy]"></span>Скопировать
			</Button>
		</details>
	{/if}

	{#each analysis?.warnings ?? [] as warning (warning)}
		<div class="mt-2 flex items-start gap-2 text-xs text-amber-400">
			<span class="icon-[mdi--alert-outline] shrink-0 text-base"></span>
			{WARNINGS[warning] ?? warning}
		</div>
	{/each}
</article>
