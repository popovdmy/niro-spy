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
	import { createId, getValue } from '$lib/analytics/snapshot';
	import type { TestSession } from '$lib/analytics/sessions';
	import type { ChargeEntry } from '$lib/analytics/stats';
	import Button from '$lib/components/button.svelte';
	import EChart from './echart.svelte';
	import KvRow from './kv-row.svelte';

	let { entry }: { entry: ChargeEntry } = $props();

	const cur = $derived(analyticsSettings.tariff.currency);

	const SOURCE_LABELS: Record<ChargeEntry['source'], string> = {
		test: 'тест',
		manual: 'вручную',
		auto: 'автоснимки',
		detected: 'обнаружена · оценка'
	};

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
		legend: { top: 0, textStyle: { fontSize: 10 } },
		xAxis: { type: 'time' },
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
		session && saveSession({ ...$state.snapshot(session), ...patch });

	const parseNumber = (value: string) => {
		const number = parseFloat(value.replace(',', '.'));
		return Number.isFinite(number) ? number : undefined;
	};

	let detectedGridKwh = $state('');

	/** Turns a detected charge into a confirmed one with the real charger kWh. */
	const confirmDetected = () => {
		const gridKwh = parseNumber(detectedGridKwh);
		if (!entry.segment || gridKwh === undefined) return;
		saveSession({
			id: createId(),
			kind: 'charging',
			source: 'auto',
			start: $state.snapshot(entry.segment.start),
			end: $state.snapshot(entry.segment.end),
			gridKwh
		});
	};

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
					]}>{SOURCE_LABELS[entry.source]}</span
				>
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

	<KvRow label="Длительность" value={fmtDuration(entry.endAt - entry.startAt)} />
	{#if entry.socStart !== undefined || entry.socEnd !== undefined}
		<KvRow label="SOC (дисплей)" value="{fmt(entry.socStart, 0)} → {fmt(entry.socEnd, 0)} %" />
	{/if}
	<KvRow
		label="Из сети"
		value="{fmt(entry.gridKwh, 2)} кВт·ч"
		hint={entry.gridEstimated
			? 'оценка по КПД — введите показание зарядного устройства'
			: undefined}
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
			label="Ёмкость батареи"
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
			label="Стоимость"
			value="{fmt(entry.cost.total, 2)} {cur}"
			hint="день {fmt(entry.cost.dayKwh, 1)} · ночь {fmt(entry.cost.nightKwh, 1)} кВт·ч · {fmt(
				entry.cost.pricePerKwh,
				4
			)} {cur}/кВт·ч"
		/>
	{/if}
	{#if analysis?.cellsEnd}
		<KvRow
			label="Разброс ячеек до / после"
			value="{analysis.cellsStart?.spreadMv ?? '—'} / {analysis.cellsEnd.spreadMv} мВ"
			hint="мин. №{analysis.cellsEnd.min.no}"
		/>
	{/if}

	{#if curve.length >= 3}
		<div class="mt-2">
			<EChart option={chartOption} height={180} />
		</div>
	{/if}

	{#if entry.source === 'detected'}
		<div class="mt-2 flex items-end gap-2">
			<label class="flex grow flex-col text-xs text-neutral-400">
				кВт·ч по зарядному устройству за эту зарядку
				<input
					type="number"
					step="0.01"
					inputmode="decimal"
					class="mt-1 bg-neutral-700 p-2 text-base text-neutral-100"
					bind:value={detectedGridKwh}
				/>
			</label>
			<Button variant="primary" size="compact" onclick={confirmDetected}>Сохранить</Button>
		</div>
	{/if}

	{#if session}
		<details class="mt-2">
			<summary class="cursor-pointer text-xs text-neutral-400">Изменить</summary>
			<div class="mt-2 grid grid-cols-2 gap-2 text-xs text-neutral-400">
				{#if session.gridKwhStart !== undefined || session.gridKwhEnd !== undefined}
					<label class="flex flex-col">
						Счётчик в начале, кВт·ч
						<input
							type="number"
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
							step="0.01"
							inputmode="decimal"
							class="mt-1 bg-neutral-700 p-1 text-base text-neutral-100"
							value={session.gridKwh ?? ''}
							onchange={(e) => update({ gridKwh: parseNumber(e.currentTarget.value) })}
						/>
					</label>
				{/if}
				<label class="col-span-2 flex flex-col">
					Зарядка закончилась в
					<input
						type="datetime-local"
						class="mt-1 bg-neutral-700 p-1 text-base text-neutral-100"
						value={toDateTimeLocal(entry.endAt)}
						onchange={(e) =>
							update({
								chargeEndedAt: e.currentTarget.value
									? new Date(e.currentTarget.value).getTime()
									: undefined
							})}
					/>
				</label>
				<label class="col-span-2 flex flex-col">
					<span class="flex justify-between">
						<span
							>Доля ночного тарифа: <b class="text-neutral-100">{fmtPercent(entry.nightShare, 0)}</b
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
