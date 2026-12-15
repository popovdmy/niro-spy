<script lang="ts">
	import { analyticsSettings, analyticsState } from '$lib/analytics/analytics.store.svelte';
	import { fmt, fmtDateTime, fmtDuration, fmtPercent } from '$lib/analytics/format';
	import { getValue } from '$lib/analytics/snapshot';
	import {
		capacityTrend,
		measuredPowerKw,
		planCharge,
		type ChargeEntry
	} from '$lib/analytics/stats';
	import type { Segment } from '$lib/analytics/timeline';
	import { paramsState } from '$lib/params.svelte';

	let {
		entries,
		segments,
		efficiency
	}: { entries: ChargeEntry[]; segments: Segment[]; efficiency: number } = $props();

	const tariff = $derived(analyticsSettings.tariff);
	const cur = $derived(tariff.currency);

	const liveSoc = () => {
		const series = paramsState.values.socDisplay;
		return (
			series?.at(-1)?.value ??
			getValue(
				analyticsState.snapshots.find((s) => getValue(s, 'socDisplay') !== undefined),
				'socDisplay'
			)
		);
	};

	const measuredCapacity = $derived.by(() => {
		const recent = capacityTrend(entries, segments).slice(-3);
		return recent.length
			? recent.reduce((sum, p) => sum + p.capacity, 0) / recent.length
			: undefined;
	});
	const measuredPower = $derived(measuredPowerKw(entries));

	let socNow = $state(Math.round(liveSoc() ?? 20));
	// History loads after the tab opens: take the real SOC once it is known.
	let socFromData = false;
	$effect(() => {
		const soc = liveSoc();
		if (!socFromData && soc !== undefined) {
			socNow = Math.round(soc);
			socFromData = true;
		}
	});
	let socTarget = $state(80);
	let capacityKwh = $state<number>(0);
	let efficiencyPercent = $state<number>(0);
	let powerKw = $state<number>(0);

	// Fill defaults from measurements once they are known.
	$effect(() => {
		if (!capacityKwh)
			capacityKwh = +(measuredCapacity ?? analyticsSettings.nominalCapacityKwh).toFixed(1);
	});
	$effect(() => {
		if (!efficiencyPercent) efficiencyPercent = Math.round(efficiency * 100);
	});
	$effect(() => {
		if (!powerKw) powerKw = +(measuredPower ?? analyticsSettings.defaultChargingPowerKw).toFixed(2);
	});

	let now = $state(Date.now());
	$effect(() => {
		const timer = setInterval(() => (now = Date.now()), 60_000);
		return () => clearInterval(timer);
	});

	const plan = $derived(
		planCharge({
			socNow,
			socTarget,
			capacityKwh,
			efficiency: efficiencyPercent / 100,
			powerKw,
			tariff,
			now
		})
	);

	const time = (ms: number) =>
		new Date(ms).toLocaleString('ru-RU', { weekday: 'short', hour: '2-digit', minute: '2-digit' });
</script>

<section
	class="flex flex-col gap-2 rounded-sm border-2 border-neutral-700 bg-neutral-800 p-3 text-sm"
>
	<div class="grid grid-cols-2 gap-2 text-xs text-neutral-400">
		<label class="flex flex-col">
			Сейчас, %
			<div class="mt-1 flex gap-1">
				<input
					type="number"
					min="0"
					max="100"
					class="w-full bg-neutral-700 p-1 text-base text-neutral-100"
					bind:value={socNow}
				/>
				<button
					class="rounded-sm bg-neutral-600 px-2 text-neutral-100"
					title="Взять из машины"
					aria-label="Взять SOC из машины"
					onclick={() => (socNow = Math.round(liveSoc() ?? socNow))}
				>
					<span class="icon-[mdi--car-connected]"></span>
				</button>
			</div>
		</label>
		<label class="flex flex-col">
			Цель, %
			<input
				type="number"
				min="0"
				max="100"
				class="mt-1 bg-neutral-700 p-1 text-base text-neutral-100"
				bind:value={socTarget}
			/>
		</label>
	</div>
	<div class="flex gap-1">
		{#each [80, 85, 90, 100] as target (target)}
			<button
				class={[
					'grow rounded-sm px-2 py-1 font-bold',
					socTarget === target ? 'bg-sky-600' : 'bg-neutral-600'
				]}
				onclick={() => (socTarget = target)}>{target}%</button
			>
		{/each}
	</div>
	<details>
		<summary class="cursor-pointer text-xs text-neutral-400">
			Параметры: {fmt(capacityKwh)} кВт·ч · КПД {efficiencyPercent}% · {fmt(powerKw, 2)} кВт
		</summary>
		<div class="mt-2 grid grid-cols-3 gap-2 text-xs text-neutral-400">
			<label class="flex flex-col">
				Ёмкость, кВт·ч
				<input
					type="number"
					step="0.1"
					class="mt-1 bg-neutral-700 p-1 text-base text-neutral-100"
					bind:value={capacityKwh}
				/>
				<span>{measuredCapacity ? 'измерено' : 'номинал'}</span>
			</label>
			<label class="flex flex-col">
				КПД, %
				<input
					type="number"
					class="mt-1 bg-neutral-700 p-1 text-base text-neutral-100"
					bind:value={efficiencyPercent}
				/>
			</label>
			<label class="flex flex-col">
				Мощность, кВт
				<input
					type="number"
					step="0.01"
					class="mt-1 bg-neutral-700 p-1 text-base text-neutral-100"
					bind:value={powerKw}
				/>
				<span>{measuredPower ? 'измерено' : 'по умолчанию'}</span>
			</label>
		</div>
	</details>
</section>

<section class="grid grid-cols-2 gap-2">
	<div class="rounded-sm bg-neutral-800 p-2">
		<div class="text-xs text-neutral-400">Нужно из сети</div>
		<div class="font-bold">{fmt(plan.gridKwh, 1)} кВт·ч</div>
		<div class="text-xs text-neutral-400">{fmt(plan.batteryKwh, 1)} кВт·ч в батарею</div>
	</div>
	<div class="rounded-sm bg-neutral-800 p-2">
		<div class="text-xs text-neutral-400">Время зарядки</div>
		<div class="font-bold">{fmtDuration(plan.durationMs)}</div>
		<div class="text-xs text-neutral-400">при {fmt(powerKw, 2)} кВт</div>
	</div>
</section>

<section class="flex flex-col gap-2 text-sm">
	<div class="rounded-sm border-2 border-neutral-700 bg-neutral-800 p-3">
		<div class="font-bold">Начать сейчас</div>
		<div class="text-neutral-300">
			до {time(plan.startNow.endAt)} · <b>{fmt(plan.startNow.cost.total, 2)} {cur}</b>
			<span class="text-xs text-neutral-400"
				>(ночью {fmtPercent(plan.startNow.cost.nightKwh / (plan.gridKwh || 1), 0)})</span
			>
		</div>
	</div>
	<div class="rounded-sm border-2 border-lime-800 bg-neutral-800 p-3">
		<div class="font-bold">
			{plan.isNightNow
				? `Сейчас ночной тариф — до ${time(plan.startAtNight.startAt + plan.remainingNightMs)}`
				: `Начать в ${time(plan.startAtNight.startAt)}`}
		</div>
		<div class="text-neutral-300">
			до {time(plan.startAtNight.endAt)} · <b>{fmt(plan.startAtNight.cost.total, 2)} {cur}</b>
			{#if plan.startNow.cost.total - plan.startAtNight.cost.total > 0.01}
				<span class="text-lime-400"
					>−{fmt(plan.startNow.cost.total - plan.startAtNight.cost.total, 2)} {cur}</span
				>
			{/if}
		</div>
		{#if plan.durationMs > plan.remainingNightMs}
			<div class="text-xs text-amber-400">
				Не помещается в одну ночь ({fmtDuration(plan.nightLengthMs)}) — часть уйдёт по дневному
				тарифу.
			</div>
		{/if}
	</div>
	<div class="rounded-sm border-2 border-neutral-700 bg-neutral-800 p-3">
		<div class="font-bold">Только ночью</div>
		<div class="text-neutral-300">
			{plan.nights ?? '—'} ноч. · <b>{fmt(plan.nightOnlyCost, 2)} {cur}</b>
			<span class="text-xs text-neutral-400">(днём было бы {fmt(plan.dayOnlyCost, 2)} {cur})</span>
		</div>
		<div class="text-xs text-neutral-400">
			Одна ночь ({fmtDuration(plan.nightLengthMs)}) даёт до {fmt(plan.oneNightSoc, 0)} %. Расписание
			зарядки в машине: {String(tariff.winterNightStartHour).padStart(2, '0')}:00–{String(
				tariff.winterNightEndHour
			).padStart(2, '0')}:00 зимой, {String(tariff.summerNightStartHour).padStart(
				2,
				'0'
			)}:00–{String(tariff.summerNightEndHour).padStart(2, '0')}:00 летом.
		</div>
	</div>
	<p class="text-xs text-neutral-500">
		Сейчас {fmtDateTime(now)}. Под конец зарядки (выше ~90 %) мощность падает, поэтому реальное
		время до 100 % может быть немного больше.
	</p>
</section>
