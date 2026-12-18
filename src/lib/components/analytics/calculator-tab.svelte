<script lang="ts">
	import { analyticsSettings } from '$lib/analytics/analytics.store.svelte';
	import {
		ADDED_KWH,
		chargePrices,
		measuredKwhPerPercent,
		per100Prices,
		rangeKm,
		SOC_TO_10,
		SOC_TO_20,
		tableConsumptions,
		windowKwh,
		type CalculatorInput,
		type Prices
	} from '$lib/analytics/calculator';
	import { fmt } from '$lib/analytics/format';
	import type { ChargeEntry } from '$lib/analytics/stats';

	let {
		entries,
		efficiency,
		consumption: measuredConsumption
	}: { entries: ChargeEntry[]; efficiency: number; consumption?: number } = $props();

	const cur = $derived(analyticsSettings.tariff.currency);
	const measuredPerPercent = $derived(measuredKwhPerPercent(entries));

	// Starting values: measurements where they exist, settings otherwise. Editing changes only
	// this calculator, never the tariff or the settings.
	const defaults = () => ({
		consumption: +(measuredConsumption ?? 20).toFixed(1),
		kwhPerPercent: +(measuredPerPercent ?? analyticsSettings.nominalCapacityKwh / 100).toFixed(3),
		efficiencyPercent: Math.round(efficiency * 100),
		dayPrice: analyticsSettings.tariff.dayPrice,
		nightPrice: analyticsSettings.tariff.nightPrice,
		publicPrice: analyticsSettings.comparison.publicPricePerKwh,
		publicSessionFee: analyticsSettings.comparison.publicSessionFee,
		publicEfficiencyPercent: Math.round(analyticsSettings.comparison.publicEfficiency * 100)
	});
	let values = $state(defaults());
	let touched = $state(false);
	// Measurements load after the tab opens: follow them until the user edits something.
	$effect(() => {
		const fresh = defaults();
		if (!touched) values = fresh;
	});
	const reset = () => {
		touched = false;
		values = defaults();
	};

	let socFrom = $state(80);
	let socTo = $state(20);
	let tripKm = $state(100);

	const input = $derived<CalculatorInput>({
		consumption: values.consumption,
		kwhPerPercent: values.kwhPerPercent,
		efficiency: Math.max(1, values.efficiencyPercent) / 100,
		dayPrice: values.dayPrice,
		nightPrice: values.nightPrice,
		publicPrice: values.publicPrice,
		publicSessionFee: values.publicSessionFee,
		publicEfficiency: Math.max(1, values.publicEfficiencyPercent) / 100
	});

	const windowBattery = $derived(windowKwh(socFrom, socTo, input));
	const windowRange = $derived(rangeKm(windowBattery, input.consumption));
	const windowPrices = $derived(chargePrices(windowBattery, input));
	const per100 = $derived(per100Prices(input.consumption, input));
	const tripKwh = $derived((tripKm * input.consumption) / 100);
	const tripPercent = $derived(input.kwhPerPercent > 0 ? tripKwh / input.kwhPerPercent : 0);
	const tripPrices = $derived(chargePrices(tripKwh, input));
	const seasons = $derived([
		{
			label: 'Лето',
			consumption: analyticsSettings.comparison.summerKwhPer100
		},
		{
			label: 'Зима',
			consumption: analyticsSettings.comparison.winterKwhPer100
		}
	]);
	const columns = $derived(tableConsumptions(input.consumption));

	type Field = {
		key: keyof ReturnType<typeof defaults>;
		label: string;
		step: string;
		hint?: string;
	};
	const PARAMS: Field[] = $derived([
		{
			key: 'kwhPerPercent',
			label: 'кВт·ч на 1 % заряда',
			step: '0.01',
			hint: measuredPerPercent ? 'по вашим зарядкам' : 'номинал'
		},
		{ key: 'efficiencyPercent', label: 'КПД дома, %', step: '1' },
		{ key: 'nightPrice', label: `Ночь, ${cur}/кВт·ч`, step: '0.001' },
		{ key: 'dayPrice', label: `День, ${cur}/кВт·ч`, step: '0.001' },
		{ key: 'publicPrice', label: `Публичная, ${cur}/кВт·ч`, step: '0.01' },
		{ key: 'publicSessionFee', label: `Подключение, ${cur}`, step: '0.01' },
		{ key: 'publicEfficiencyPercent', label: 'КПД публичной, %', step: '1' }
	]);
	const set = (key: Field['key'], raw: string) => {
		const number = Number(raw.replace(',', '.'));
		if (!Number.isFinite(number) || number < 0) return;
		touched = true;
		values = { ...values, [key]: number };
	};
	const money = (value: number) => `${fmt(value, 2)} ${cur}`;
	const fmtConsumption = (value: number) => fmt(value, Number.isInteger(value) ? 0 : 1);
	const isOwn = (value: number) => Math.abs(value - input.consumption) < 0.05;
</script>

{#snippet number(label: string, value: number, oninput: (raw: string) => void, step = '1')}
	<label class="flex flex-col text-[11px] text-neutral-400">
		{label}
		<input
			type="number"
			min="0"
			{step}
			inputmode="decimal"
			class="mt-1 bg-neutral-700 p-1 text-base text-neutral-100"
			{value}
			oninput={(event) => oninput(event.currentTarget.value)}
		/>
	</label>
{/snippet}

{#snippet prices(p: Prices, note?: string)}
	<div class="mt-2 grid grid-cols-3 gap-2 text-center">
		<div class="rounded-sm bg-neutral-900/60 p-1.5">
			<div class="text-[11px] text-neutral-400">дома ночью</div>
			<div class="font-bold text-lime-300">{money(p.night)}</div>
		</div>
		<div class="rounded-sm bg-neutral-900/60 p-1.5">
			<div class="text-[11px] text-neutral-400">дома днём</div>
			<div class="font-bold text-lime-200">{money(p.day)}</div>
		</div>
		<div class="rounded-sm bg-neutral-900/60 p-1.5">
			<div class="text-[11px] text-neutral-400">публичная</div>
			<div class="font-bold text-amber-300">{money(p.public)}</div>
		</div>
	</div>
	{#if note}<p class="mt-1 text-[11px] text-neutral-500">{note}</p>{/if}
{/snippet}

{#snippet heading(title: string, icon: string)}
	<div class="flex items-center gap-2 text-xs font-bold tracking-wide text-neutral-400 uppercase">
		<span class={[icon, 'text-base']}></span>{title}
	</div>
{/snippet}

<!-- Inputs -->
<section class="flex flex-col gap-2 rounded-md bg-neutral-800 p-3">
	<div class="grid grid-cols-2 gap-2">
		{@render number(
			'Расход, кВт·ч/100 км',
			values.consumption,
			(raw) => set('consumption', raw),
			'0.5'
		)}
		{@render number('Поездка, км', tripKm, (raw) => (tripKm = Math.max(0, Number(raw) || 0)), '10')}
	</div>
	<div class="flex flex-wrap gap-1">
		{#each [15, 18, 20, 22, 25] as preset (preset)}
			<button
				class={[
					'grow rounded-sm px-2 py-1 text-sm font-bold',
					values.consumption === preset ? 'bg-sky-600' : 'bg-neutral-600'
				]}
				onclick={() => set('consumption', String(preset))}>{preset}</button
			>
		{/each}
		{#if measuredConsumption !== undefined}
			<button
				class="grow rounded-sm bg-neutral-600 px-2 py-1 text-sm"
				onclick={() => set('consumption', measuredConsumption.toFixed(1))}
				>ваш {fmt(measuredConsumption)}</button
			>
		{/if}
	</div>
	<div class="grid grid-cols-2 gap-2">
		{@render number('Заряд от, %', socFrom, (raw) => (socFrom = Math.min(100, Number(raw) || 0)))}
		{@render number('до, %', socTo, (raw) => (socTo = Math.min(100, Number(raw) || 0)))}
	</div>
	<details>
		<summary class="cursor-pointer text-xs text-neutral-400">
			Параметры: {fmt(input.kwhPerPercent, 3)} кВт·ч/% · КПД {values.efficiencyPercent}% · ночь
			{fmt(input.nightPrice, 3)} · день {fmt(input.dayPrice, 3)} · публичная {fmt(
				input.publicPrice,
				2
			)}
			{cur}
		</summary>
		<div class="mt-2 grid grid-cols-2 gap-2">
			{#each PARAMS as field (field.key)}
				<div>
					{@render number(field.label, values[field.key], (raw) => set(field.key, raw), field.step)}
					{#if field.hint}<div class="text-[11px] text-neutral-500">{field.hint}</div>{/if}
				</div>
			{/each}
		</div>
		{#if touched}
			<button class="mt-2 rounded-sm bg-neutral-600 px-2 py-1 text-xs" onclick={reset}>
				Вернуть замеры и тариф
			</button>
		{/if}
	</details>
</section>

<!-- Charge windowBattery -->
<section class="rounded-md bg-neutral-800 p-3">
	{@render heading(`Заряд ${socFrom}% → ${socTo}%`, 'icon-[mdi--battery-arrow-down]')}
	<div class="mt-1 flex items-baseline gap-2">
		<span class="text-3xl font-bold">{fmt(windowRange, 0)}</span>
		<span class="text-neutral-400">км</span>
		<span class="text-xs text-neutral-500">
			· {fmt(windowBattery, 1)} кВт·ч в батарее · {fmt(windowBattery / input.efficiency, 1)} из сети
		</span>
	</div>
	{@render prices(
		windowPrices,
		`Зарядить ${socTo}% → ${socFrom}%; на публичной — с одним подключением.`
	)}
</section>

<!-- 100 km -->
<section class="rounded-md bg-neutral-800 p-3">
	{@render heading(`100 км при ${fmt(input.consumption)} кВт·ч`, 'icon-[mdi--road-variant]')}
	{@render prices(
		per100,
		`1 км: ${fmt(per100.night / 100, 3)} / ${fmt(per100.day / 100, 3)} / ${fmt(per100.public / 100, 3)} ${cur}. Из сети ${fmt(input.consumption / input.efficiency, 1)} кВт·ч; подключение на публичной платится за зарядку, не за 100 км.`
	)}
</section>

<!-- Trip -->
<section class="rounded-md bg-neutral-800 p-3">
	{@render heading(`Поездка ${fmt(tripKm, 0)} км`, 'icon-[mdi--map-marker-distance]')}
	<div class="mt-1 flex items-baseline gap-2">
		<span class="text-3xl font-bold">{fmt(tripPercent, 0)}</span>
		<span class="text-neutral-400">% заряда</span>
		<span class="text-xs text-neutral-500">· {fmt(tripKwh, 1)} кВт·ч из батареи</span>
	</div>
	<div class={['text-xs', tripKwh <= windowBattery ? 'text-lime-400' : 'text-red-400']}>
		{tripKwh <= windowBattery
			? `Хватит заряда ${socFrom}% → ${socTo}%, останется ${fmt(socFrom - tripPercent, 0)}%`
			: `Не хватит заряда ${socFrom}% → ${socTo}%: нужно ещё ${fmt(tripPercent - (socFrom - socTo), 0)}%`}
	</div>
	{@render prices(tripPrices, 'Сколько стоит зарядить энергию на эту поездку.')}
</section>

<!-- Seasons -->
<section class="rounded-md bg-neutral-800 p-3">
	{@render heading('100 км летом и зимой', 'icon-[mdi--weather-partly-snowy]')}
	<table class="mt-2 w-full text-xs">
		<thead class="text-[11px] text-neutral-400">
			<tr>
				<th class="text-left font-normal">Сезон</th>
				<th class="text-right font-normal">ночь</th>
				<th class="text-right font-normal">день</th>
				<th class="text-right font-normal">публичная</th>
			</tr>
		</thead>
		<tbody>
			{#each seasons as season (season.label)}
				{@const p = per100Prices(season.consumption, input)}
				<tr class="border-t border-neutral-700/60">
					<td class="py-1.5">{season.label} · {fmt(season.consumption)} кВт·ч</td>
					<td class="text-right tabular-nums">{money(p.night)}</td>
					<td class="text-right tabular-nums">{money(p.day)}</td>
					<td class="text-right tabular-nums">{money(p.public)}</td>
				</tr>
			{/each}
		</tbody>
	</table>
	<p class="mt-1 text-[11px] text-neutral-500">
		Расход по сезонам и сравнение с бензином и газом — в Статистике.
	</p>
</section>

<!-- Reference tables -->
{#snippet rangeTable(title: string, froms: number[], to: number)}
	<section class="rounded-md bg-neutral-800 p-3">
		{@render heading(title, 'icon-[mdi--table]')}
		<table class="mt-2 w-full text-xs">
			<thead class="text-[11px] text-neutral-400">
				<tr>
					<th class="text-left font-normal">Заряд</th>
					{#each columns as c (c)}
						<th class={['text-right font-normal', isOwn(c) && 'text-sky-400']}
							>{fmtConsumption(c)}</th
						>
					{/each}
				</tr>
			</thead>
			<tbody>
				{#each froms as from (from)}
					<tr class="border-t border-neutral-700/60">
						<td class="py-1.5">{from}% → {to}%</td>
						{#each columns as c (c)}
							<td class={['text-right tabular-nums', isOwn(c) && 'font-bold text-sky-300']}>
								{fmt(rangeKm(windowKwh(from, to, input), c), 0)} км
							</td>
						{/each}
					</tr>
				{/each}
			</tbody>
		</table>
	</section>
{/snippet}

{@render rangeTable('Запас хода до 20 %', SOC_TO_20, 20)}
{@render rangeTable('Запас хода до 10 %', SOC_TO_10, 10)}

<section class="rounded-md bg-neutral-800 p-3">
	{@render heading('Добавлено в батарею', 'icon-[mdi--battery-plus]')}
	<div class="-mx-1 overflow-x-auto">
		<table class="mt-2 w-full text-xs">
			<thead class="text-[11px] text-neutral-400">
				<tr>
					<th class="px-1 text-left font-normal">кВт·ч</th>
					{#each columns as c (c)}
						<th class={['px-1 text-right font-normal', isOwn(c) && 'text-sky-400']}
							>{fmtConsumption(c)}</th
						>
					{/each}
					<th class="px-1 text-right font-normal">ночь</th>
					<th class="px-1 text-right font-normal">день</th>
					<th class="px-1 text-right font-normal">публ.</th>
				</tr>
			</thead>
			<tbody>
				{#each ADDED_KWH as kwh (kwh)}
					{@const p = chargePrices(kwh, input)}
					<tr class="border-t border-neutral-700/60">
						<td class="px-1 py-1.5">{kwh}</td>
						{#each columns as c (c)}
							<td class={['px-1 text-right tabular-nums', isOwn(c) && 'font-bold text-sky-300']}>
								{fmt(rangeKm(kwh, c), 0)} км
							</td>
						{/each}
						<td class="px-1 text-right text-lime-300 tabular-nums">{fmt(p.night, 2)}</td>
						<td class="px-1 text-right text-lime-200 tabular-nums">{fmt(p.day, 2)}</td>
						<td class="px-1 text-right text-amber-300 tabular-nums">{fmt(p.public, 2)}</td>
					</tr>
				{/each}
			</tbody>
		</table>
	</div>
	<p class="mt-1 text-[11px] text-neutral-500">
		Колонки — расход в кВт·ч/100 км, ваш выделен. Цены в {cur} за энергию в батарее с учётом КПД зарядки;
		публичная — с одним подключением.
	</p>
</section>
