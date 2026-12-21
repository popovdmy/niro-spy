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
	import { i18n } from '$lib/i18n/i18n';

	let {
		entries,
		efficiency,
		consumption: measuredConsumption
	}: { entries: ChargeEntry[]; efficiency: number; consumption?: number } = $props();

	const cur = $derived(analyticsSettings.tariff.currency);
	// Called (not $derived) so every use subscribes to a language switch.
	const t = (key: string, options?: Record<string, unknown>) =>
		i18n.t(`calculator.${key}`, options) as string;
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
			label: t('summer'),
			consumption: analyticsSettings.comparison.summerKwhPer100
		},
		{
			label: t('winter'),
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
			label: t('kwhPerPercent'),
			step: '0.01',
			hint: measuredPerPercent ? t('byYourCharges') : t('nominal')
		},
		{ key: 'efficiencyPercent', label: t('homeEfficiency'), step: '1' },
		{ key: 'nightPrice', label: t('nightPrice', { cur }), step: '0.001' },
		{ key: 'dayPrice', label: t('dayPrice', { cur }), step: '0.001' },
		{ key: 'publicPrice', label: t('publicPrice', { cur }), step: '0.01' },
		{ key: 'publicSessionFee', label: t('sessionFee', { cur }), step: '0.01' },
		{ key: 'publicEfficiencyPercent', label: t('publicEfficiency'), step: '1' }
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
			<div class="text-[11px] text-neutral-400">{t('homeNight')}</div>
			<div class="font-bold text-lime-300">{money(p.night)}</div>
		</div>
		<div class="rounded-sm bg-neutral-900/60 p-1.5">
			<div class="text-[11px] text-neutral-400">{t('homeDay')}</div>
			<div class="font-bold text-lime-200">{money(p.day)}</div>
		</div>
		<div class="rounded-sm bg-neutral-900/60 p-1.5">
			<div class="text-[11px] text-neutral-400">{t('publicShort')}</div>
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
		{@render number(t('consumption'), values.consumption, (raw) => set('consumption', raw), '0.5')}
		{@render number(t('tripKm'), tripKm, (raw) => (tripKm = Math.max(0, Number(raw) || 0)), '10')}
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
				>{t('yours', { value: fmt(measuredConsumption) })}</button
			>
		{/if}
	</div>
	<div class="grid grid-cols-2 gap-2">
		{@render number(t('socFrom'), socFrom, (raw) => (socFrom = Math.min(100, Number(raw) || 0)))}
		{@render number(t('socTo'), socTo, (raw) => (socTo = Math.min(100, Number(raw) || 0)))}
	</div>
	<details>
		<summary class="cursor-pointer text-xs text-neutral-400">
			{t('paramsSummary', {
				perPercent: fmt(input.kwhPerPercent, 3),
				efficiency: values.efficiencyPercent,
				night: fmt(input.nightPrice, 3),
				day: fmt(input.dayPrice, 3),
				public: fmt(input.publicPrice, 2),
				cur
			})}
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
				{t('reset')}
			</button>
		{/if}
	</details>
</section>

<!-- Charge windowBattery -->
<section class="rounded-md bg-neutral-800 p-3">
	{@render heading(
		t('windowTitle', { from: socFrom, to: socTo }),
		'icon-[mdi--battery-arrow-down]'
	)}
	<div class="mt-1 flex items-baseline gap-2">
		<span class="text-3xl font-bold">{fmt(windowRange, 0)}</span>
		<span class="text-neutral-400">{t('km')}</span>
		<span class="text-xs text-neutral-500">
			{t('windowDetail', {
				battery: fmt(windowBattery, 1),
				grid: fmt(windowBattery / input.efficiency, 1)
			})}
		</span>
	</div>
	{@render prices(windowPrices, t('windowNote', { from: socFrom, to: socTo }))}
</section>

<!-- 100 km -->
<section class="rounded-md bg-neutral-800 p-3">
	{@render heading(
		t('per100Title', { consumption: fmt(input.consumption) }),
		'icon-[mdi--road-variant]'
	)}
	{@render prices(
		per100,
		t('per100Note', {
			night: fmt(per100.night / 100, 3),
			day: fmt(per100.day / 100, 3),
			public: fmt(per100.public / 100, 3),
			cur,
			grid: fmt(input.consumption / input.efficiency, 1)
		})
	)}
</section>

<!-- Trip -->
<section class="rounded-md bg-neutral-800 p-3">
	{@render heading(t('tripTitle', { km: fmt(tripKm, 0) }), 'icon-[mdi--map-marker-distance]')}
	<div class="mt-1 flex items-baseline gap-2">
		<span class="text-3xl font-bold">{fmt(tripPercent, 0)}</span>
		<span class="text-neutral-400">{t('ofCharge')}</span>
		<span class="text-xs text-neutral-500">{t('tripDetail', { kwh: fmt(tripKwh, 1) })}</span>
	</div>
	<div class={['text-xs', tripKwh <= windowBattery ? 'text-lime-400' : 'text-red-400']}>
		{tripKwh <= windowBattery
			? t('enough', { from: socFrom, to: socTo, left: fmt(socFrom - tripPercent, 0) })
			: t('notEnough', {
					from: socFrom,
					to: socTo,
					more: fmt(tripPercent - (socFrom - socTo), 0)
				})}
	</div>
	{@render prices(tripPrices, t('tripNote'))}
</section>

<!-- Seasons -->
<section class="rounded-md bg-neutral-800 p-3">
	{@render heading(t('seasonsTitle'), 'icon-[mdi--weather-partly-snowy]')}
	<table class="mt-2 w-full text-xs">
		<thead class="text-[11px] text-neutral-400">
			<tr>
				<th class="text-left font-normal">{t('season')}</th>
				<th class="text-right font-normal">{t('nightCol')}</th>
				<th class="text-right font-normal">{t('dayCol')}</th>
				<th class="text-right font-normal">{t('publicCol')}</th>
			</tr>
		</thead>
		<tbody>
			{#each seasons as season (season.label)}
				{@const p = per100Prices(season.consumption, input)}
				<tr class="border-t border-neutral-700/60">
					<td class="py-1.5">
						{t('seasonRow', { season: season.label, consumption: fmt(season.consumption) })}
					</td>
					<td class="text-right tabular-nums">{money(p.night)}</td>
					<td class="text-right tabular-nums">{money(p.day)}</td>
					<td class="text-right tabular-nums">{money(p.public)}</td>
				</tr>
			{/each}
		</tbody>
	</table>
	<p class="mt-1 text-[11px] text-neutral-500">
		{t('seasonsNote')}
	</p>
</section>

<!-- Reference tables -->
{#snippet rangeTable(title: string, froms: number[], to: number)}
	<section class="rounded-md bg-neutral-800 p-3">
		{@render heading(title, 'icon-[mdi--table]')}
		<table class="mt-2 w-full text-xs">
			<thead class="text-[11px] text-neutral-400">
				<tr>
					<th class="text-left font-normal">{t('charge')}</th>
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
								{fmt(rangeKm(windowKwh(from, to, input), c), 0)}
								{t('km')}
							</td>
						{/each}
					</tr>
				{/each}
			</tbody>
		</table>
	</section>
{/snippet}

{@render rangeTable(t('rangeTo20'), SOC_TO_20, 20)}
{@render rangeTable(t('rangeTo10'), SOC_TO_10, 10)}

<section class="rounded-md bg-neutral-800 p-3">
	{@render heading(t('added'), 'icon-[mdi--battery-plus]')}
	<div class="-mx-1 overflow-x-auto">
		<table class="mt-2 w-full text-xs">
			<thead class="text-[11px] text-neutral-400">
				<tr>
					<th class="px-1 text-left font-normal">{t('kwh')}</th>
					{#each columns as c (c)}
						<th class={['px-1 text-right font-normal', isOwn(c) && 'text-sky-400']}
							>{fmtConsumption(c)}</th
						>
					{/each}
					<th class="px-1 text-right font-normal">{t('nightCol')}</th>
					<th class="px-1 text-right font-normal">{t('dayCol')}</th>
					<th class="px-1 text-right font-normal">{t('publicAbbr')}</th>
				</tr>
			</thead>
			<tbody>
				{#each ADDED_KWH as kwh (kwh)}
					{@const p = chargePrices(kwh, input)}
					<tr class="border-t border-neutral-700/60">
						<td class="px-1 py-1.5">{kwh}</td>
						{#each columns as c (c)}
							<td class={['px-1 text-right tabular-nums', isOwn(c) && 'font-bold text-sky-300']}>
								{fmt(rangeKm(kwh, c), 0)}
								{t('km')}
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
		{t('addedNote', { cur })}
	</p>
</section>
