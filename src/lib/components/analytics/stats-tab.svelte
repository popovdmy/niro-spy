<script lang="ts">
	import {
		analyticsSettings,
		analyticsState,
		saveAnalyticsSettings
	} from '$lib/analytics/analytics.store.svelte';
	import { compareCosts, winterMonths, type ComparisonSettings } from '$lib/analytics/compare';
	import { fmt, fmtPercent, plural } from '$lib/analytics/format';
	import {
		buildJournal,
		buildReport,
		change,
		errorLabel,
		presetPeriod,
		previousPeriod,
		PRESET_LABELS,
		type Accuracy,
		type Period,
		type PeriodPreset
	} from '$lib/analytics/report';
	import {
		measuredEfficiency,
		periodStats,
		type ChargeEntry,
		type TripEntry
	} from '$lib/analytics/stats';
	import type { Segment } from '$lib/analytics/timeline';
	import EChart from './echart.svelte';

	let {
		entries,
		trips,
		segments
	}: { entries: ChargeEntry[]; trips: TripEntry[]; segments: Segment[] } = $props();

	const cur = $derived(analyticsSettings.tariff.currency);
	const PRESETS: PeriodPreset[] = [
		'thisMonth',
		'lastMonth',
		'last30',
		'thisYear',
		'lastYear',
		'all',
		'custom'
	];
	const MONTHS = [
		'янв',
		'фев',
		'мар',
		'апр',
		'май',
		'июн',
		'июл',
		'авг',
		'сен',
		'окт',
		'ноя',
		'дек'
	];
	const MONTHS_FULL = [
		'январь',
		'февраль',
		'март',
		'апрель',
		'май',
		'июнь',
		'июль',
		'август',
		'сентябрь',
		'октябрь',
		'ноябрь',
		'декабрь'
	];

	const toDateInput = (ms: number) => {
		const d = new Date(ms);
		return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
	};

	let preset = $state<PeriodPreset>('thisMonth');
	let customFrom = $state(toDateInput(Date.now() - 30 * 24 * 3.6e6));
	let customTo = $state(toDateInput(Date.now()));
	let compare = $state(true);

	const firstAt = $derived(
		Math.min(
			...analyticsState.snapshots.map((snapshot) => snapshot.createdAt),
			...entries.map((entry) => entry.startAt),
			Date.now()
		)
	);

	const period = $derived.by((): Period => {
		if (preset !== 'custom') return presetPeriod(preset, Date.now(), firstAt);
		const from = new Date(`${customFrom}T00:00`).getTime();
		const to = new Date(`${customTo}T00:00`).getTime() + 24 * 3.6e6;
		return to > from ? { from, to } : { from, to: from + 24 * 3.6e6 };
	});
	const previous = $derived(previousPeriod(period));

	const input = $derived({
		entries,
		trips,
		segments,
		snapshots: analyticsState.snapshots,
		settings: analyticsSettings
	});
	const report = $derived(buildReport(input, period));
	const before = $derived(compare && preset !== 'all' ? buildReport(input, previous) : undefined);

	const previousLabel = $derived.by(() => {
		const from = new Date(previous.from);
		const to = new Date(previous.to - 1);
		if (from.getMonth() === to.getMonth() && from.getFullYear() === to.getFullYear())
			return `к ${MONTHS[from.getMonth()]}`;
		if (from.getFullYear() === to.getFullYear() && from.getMonth() === 0 && to.getMonth() === 11)
			return `к ${from.getFullYear()}`;
		return 'к прошлому периоду';
	});

	const periodTitle = $derived.by(() => {
		const from = new Date(period.from);
		const to = new Date(Math.min(period.to, Date.now()) - 1);
		if (preset === 'thisMonth' || preset === 'lastMonth')
			return `${MONTHS_FULL[from.getMonth()]} ${from.getFullYear()}`;
		if (preset === 'thisYear' || preset === 'lastYear') return `${from.getFullYear()} год`;
		const day = (d: Date) => `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
		return `${day(from)} — ${day(to)}`;
	});

	// Comparison with petrol and LPG: measured efficiency and home price, the rest from settings.
	const comparison = $derived(analyticsSettings.comparison);
	const compared = $derived(
		compareCosts(
			comparison,
			analyticsSettings.tariff,
			report.consumption.efficiency,
			report.price.home
		)
	);
	const efficiencyMeasured = $derived(measuredEfficiency(entries) !== undefined);
	const comparedMax = $derived(Math.max(...compared.map((row) => row.yearly)));
	const yearlyOf = (key: string) => compared.find((row) => row.key === key)?.yearly;
	const COMPARISON_FIELDS: { key: keyof ComparisonSettings; label: string; step: string }[] = [
		{ key: 'yearlyKm', label: 'Пробег в год, км', step: '500' },
		{ key: 'summerKwhPer100', label: 'Расход летом, кВт·ч', step: '0.5' },
		{ key: 'winterKwhPer100', label: 'Расход зимой, кВт·ч', step: '0.5' },
		{ key: 'petrolSummerPer100', label: 'Бензин летом, за 100 км', step: '0.5' },
		{ key: 'petrolWinterPer100', label: 'Бензин зимой, за 100 км', step: '0.5' },
		{ key: 'lpgLitresPer100', label: 'Газ, л/100 км', step: '0.5' },
		{ key: 'lpgPricePerLitre', label: 'Цена газа за литр', step: '0.01' },
		{ key: 'publicPricePerKwh', label: 'Публичная, за кВт·ч', step: '0.01' },
		{ key: 'publicSessionFee', label: 'Плата за подключение', step: '0.01' },
		{ key: 'publicSessionKwh', label: 'кВт·ч за одну зарядку', step: '5' }
	];
	const setComparison = (key: keyof ComparisonSettings, value: string) => {
		const number = Number(value.replace(',', '.'));
		if (!Number.isFinite(number) || number < 0) return;
		analyticsSettings.comparison = { ...analyticsSettings.comparison, [key]: number };
		saveAnalyticsSettings();
	};

	/** Delta badge: `goodWhen` says whether growth is good, bad or neutral. */
	const approx = (acc: Accuracy) => (acc.estimated ? '≈' : '');
	const delta = (
		current: number | undefined,
		previousValue: number | undefined,
		goodWhen: 'up' | 'down' | 'neutral'
	) => {
		const value = change(current, previousValue);
		if (value === undefined || !Number.isFinite(value) || Math.abs(value) < 0.005) return undefined;
		const up = value > 0;
		const tone =
			goodWhen === 'neutral'
				? 'text-neutral-400'
				: (goodWhen === 'up') === up
					? 'text-lime-400'
					: 'text-red-400';
		return {
			text: `${up ? '▲' : '▼'} ${Math.round(Math.abs(value) * 100)} % ${previousLabel}`,
			tone
		};
	};

	const dayLabel = (ms: number) => {
		const d = new Date(ms);
		return `${d.getDate()} ${MONTHS[d.getMonth()]}`;
	};

	/* Months inside the period, for the chart. */
	const monthly = $derived.by(() => {
		const inside = entries.filter((e) => e.endAt >= period.from && e.endAt < period.to);
		const segs = segments.filter(
			(s) => s.end.createdAt >= period.from && s.end.createdAt < period.to
		);
		return periodStats(inside, segs, analyticsSettings).periods.reverse();
	});
	const chart = $derived({
		legend: { top: 0, itemWidth: 12, itemGap: 8, textStyle: { fontSize: 10 } },
		xAxis: {
			type: 'category',
			data: monthly.map((p) => {
				const [y, m] = p.key.split('-');
				return `${MONTHS[Number(m) - 1]} ${y.slice(2)}`;
			})
		},
		yAxis: [
			{ type: 'value', name: cur },
			{ type: 'value', name: 'кВт·ч/100', scale: true, splitLine: { show: false } }
		],
		series: [
			{
				name: 'Дома',
				type: 'bar',
				stack: 'cost',
				data: monthly.map((p) => +p.homeCost.toFixed(2))
			},
			{
				name: 'Публичные',
				type: 'bar',
				stack: 'cost',
				data: monthly.map((p) => +p.publicCost.toFixed(2))
			},
			{
				name: 'Расход',
				type: 'line',
				yAxisIndex: 1,
				data: monthly.map((p) => (p.consumption !== undefined ? +p.consumption.toFixed(1) : null))
			}
		]
	});

	const journal = $derived(buildJournal(entries, trips, period));
	let journalAll = $state(false);
</script>

{#snippet metric(
	label: string,
	value: string,
	hint?: string,
	badge?: { text: string; tone: string }
)}
	<div class="min-w-0">
		<div class="text-[11px] text-neutral-400">{label}</div>
		<div class="truncate font-bold">{value}</div>
		{#if hint}<div class="truncate text-[11px] text-neutral-500">{hint}</div>{/if}
		{#if badge}<div class={['text-[11px]', badge.tone]}>{badge.text}</div>{/if}
	</div>
{/snippet}

{#snippet accuracyLine(acc: Accuracy, noun: string)}
	{#if acc.total}
		{#if acc.estimated}
			<div class="text-[11px] text-amber-300">
				≈ оценка у {acc.estimated} из {acc.total}
				{noun} ({fmtPercent(acc.share, 0)}), точность {errorLabel(acc.error ?? 0)}
			</div>
		{:else}
			<div class="text-[11px] text-lime-400">✓ точно — по станции, чекам и OBD</div>
		{/if}
	{/if}
{/snippet}

{#snippet heading(title: string, icon: string)}
	<div class="flex items-center gap-2 text-xs font-bold tracking-wide text-neutral-400 uppercase">
		<span class={[icon, 'text-base']}></span>{title}
	</div>
{/snippet}

{#snippet badgeLine(badge?: { text: string; tone: string })}
	{#if badge}<div class={['text-xs', badge.tone]}>{badge.text}</div>{/if}
{/snippet}

<!-- Period -->
<section class="-mx-3 flex flex-col gap-2">
	<div class="flex gap-1 overflow-x-auto px-3 [scrollbar-width:none]">
		{#each PRESETS as item (item)}
			<button
				class={[
					'shrink-0 rounded-full px-3 py-1 text-xs font-bold',
					preset === item ? 'bg-sky-600 text-white' : 'bg-neutral-800 text-neutral-300'
				]}
				onclick={() => (preset = item)}>{PRESET_LABELS[item]}</button
			>
		{/each}
	</div>
	{#if preset === 'custom'}
		<div class="grid grid-cols-2 gap-2 px-3 text-xs text-neutral-400">
			<label class="flex flex-col"
				>с
				<input
					type="date"
					class="mt-1 bg-neutral-700 p-1 text-base text-neutral-100"
					bind:value={customFrom}
				/>
			</label>
			<label class="flex flex-col"
				>по
				<input
					type="date"
					class="mt-1 bg-neutral-700 p-1 text-base text-neutral-100"
					bind:value={customTo}
				/>
			</label>
		</div>
	{/if}
	<div class="flex items-center justify-between px-3 text-xs">
		<span class="font-bold text-neutral-200 first-letter:uppercase">{periodTitle}</span>
		{#if preset !== 'all'}
			<label class="flex items-center gap-1 text-neutral-400">
				<input type="checkbox" class="h-3.5 w-3.5" bind:checked={compare} />сравнивать
			</label>
		{/if}
	</div>
</section>

<!-- Spending -->
<section class="rounded-md bg-neutral-800 p-3">
	{@render heading('Расходы', 'icon-[mdi--cash]')}
	<div class="mt-1 flex items-baseline gap-2">
		<span class="text-3xl font-bold"
			>{approx(report.accuracy.spend)}{fmt(report.spend.total, 2)}</span
		>
		<span class="text-neutral-400">{cur}</span>
	</div>
	{@render accuracyLine(report.accuracy.spend, 'зарядок')}
	{@render badgeLine(delta(report.spend.total, before?.spend.total, 'down'))}
	<div class="mt-3 grid grid-cols-2 gap-3 border-t border-neutral-700 pt-3">
		{@render metric('Дома', `${fmt(report.spend.home, 2)} ${cur}`, `${report.charges.home} зар.`)}
		{@render metric(
			'Публичные',
			`${fmt(report.spend.public, 2)} ${cur}`,
			`${report.charges.public} зар.`
		)}
		{@render metric('В среднем в день', `${fmt(report.spend.perDay, 2)} ${cur}`)}
		{@render metric('В среднем в месяц', `${fmt(report.spend.perMonth, 2)} ${cur}`)}
		{@render metric(
			'Самая дешёвая зарядка',
			report.spend.cheapest ? `${fmt(report.spend.cheapest.cost?.total, 2)} ${cur}` : '—',
			report.spend.cheapest ? dayLabel(report.spend.cheapest.endAt) : undefined
		)}
		{@render metric(
			'Самая дорогая',
			report.spend.priciest ? `${fmt(report.spend.priciest.cost?.total, 2)} ${cur}` : '—',
			report.spend.priciest ? dayLabel(report.spend.priciest.endAt) : undefined
		)}
	</div>
	<div class="mt-3 rounded-sm bg-lime-950/40 px-2 py-1 text-xs text-lime-300">
		Ночной тариф сэкономил {fmt(report.spend.savings, 2)}
		{cur}
	</div>
</section>

<!-- Charges -->
<section class="rounded-md bg-neutral-800 p-3">
	{@render heading('Зарядки', 'icon-[mdi--ev-plug-type2]')}
	<div class="mt-1 flex items-baseline gap-2">
		<span class="text-3xl font-bold">{report.charges.count}</span>
		<span class="text-neutral-400"
			>{plural(report.charges.count, ['зарядка', 'зарядки', 'зарядок']).replace(/^\d+ /, '')}</span
		>
	</div>
	<div class="mt-3 grid grid-cols-2 gap-3 border-t border-neutral-700 pt-3">
		{@render metric(
			'Из сети',
			`${approx(report.accuracy.charges)}${fmt(report.charges.gridKwh, 1)} кВт·ч`,
			report.accuracy.charges.estimated
				? `≈ оценка у ${report.accuracy.charges.estimated} из ${report.accuracy.charges.total}`
				: report.charges.count
					? '✓ точно'
					: undefined,
			delta(report.charges.gridKwh, before?.charges.gridKwh, 'neutral')
		)}
		{@render metric('В батарею (OBD)', `${fmt(report.charges.batteryKwh, 1)} кВт·ч`)}
		{@render metric('Ночью (дома)', fmtPercent(report.charges.nightShare, 0), 'доля энергии')}
		{@render metric('КПД зарядки', fmtPercent(report.consumption.efficiency, 0))}
		{@render metric(
			'Самая маленькая',
			report.charges.smallest ? `${fmt(report.charges.smallest.gridKwh, 1)} кВт·ч` : '—',
			report.charges.smallest ? dayLabel(report.charges.smallest.endAt) : undefined
		)}
		{@render metric(
			'Самая большая',
			report.charges.largest ? `${fmt(report.charges.largest.gridKwh, 1)} кВт·ч` : '—',
			report.charges.largest ? dayLabel(report.charges.largest.endAt) : undefined
		)}
	</div>
</section>

<!-- Price per kWh -->
<section class="rounded-md bg-neutral-800 p-3">
	{@render heading('Цена кВт·ч', 'icon-[mdi--tag-outline]')}
	<div class="mt-2 grid grid-cols-2 gap-3">
		{@render metric(
			'Дома, в среднем',
			report.price.home !== undefined
				? `${approx(report.accuracy.price)}${fmt(report.price.home, 3)} ${cur}`
				: '—',
			report.accuracy.price.estimated
				? `≈ оценка у ${report.accuracy.price.estimated} из ${report.accuracy.price.total}`
				: undefined,
			delta(report.price.home, before?.price.home, 'down')
		)}
		{@render metric(
			'Публичные, в среднем',
			report.price.public !== undefined ? `${fmt(report.price.public, 3)} ${cur}` : '—'
		)}
		{@render metric(
			'Лучшая цена',
			report.price.best ? `${fmt(report.price.best.cost?.pricePerKwh, 3)} ${cur}` : '—',
			report.price.best ? dayLabel(report.price.best.endAt) : undefined
		)}
		{@render metric(
			'Худшая цена',
			report.price.worst ? `${fmt(report.price.worst.cost?.pricePerKwh, 3)} ${cur}` : '—',
			report.price.worst
				? `${dayLabel(report.price.worst.endAt)}${report.price.worst.location === 'public' ? ' · публичная' : ''}`
				: undefined
		)}
	</div>
</section>

<!-- Consumption -->
<section class="rounded-md bg-neutral-800 p-3">
	{@render heading('Расход', 'icon-[mdi--speedometer]')}
	<div class="mt-1 flex items-baseline gap-2">
		<span class="text-3xl font-bold"
			>{approx(report.accuracy.consumption)}{fmt(report.consumption.avg)}</span
		>
		<span class="text-neutral-400">кВт·ч/100 км</span>
	</div>
	{@render accuracyLine(report.accuracy.consumption, 'поездок')}
	{@render badgeLine(delta(report.consumption.avg, before?.consumption.avg, 'down'))}
	<div class="mt-3 grid grid-cols-2 gap-3 border-t border-neutral-700 pt-3">
		{@render metric(
			'Лучший',
			report.consumption.best
				? `${report.consumption.best.estimated ? '≈' : ''}${fmt(report.consumption.best.consumption)} кВт·ч`
				: '—',
			report.consumption.best
				? `${dayLabel(report.consumption.best.segment.end.createdAt)} · ${fmt(report.consumption.best.distanceKm, 0)} км`
				: undefined
		)}
		{@render metric(
			'Худший',
			report.consumption.worst
				? `${report.consumption.worst.estimated ? '≈' : ''}${fmt(report.consumption.worst.consumption)} кВт·ч`
				: '—',
			report.consumption.worst
				? `${dayLabel(report.consumption.worst.segment.end.createdAt)} · ${fmt(report.consumption.worst.distanceKm, 0)} км`
				: undefined
		)}
	</div>
</section>

<!-- Cost per km -->
<section class="rounded-md bg-neutral-800 p-3">
	{@render heading('Стоимость 100 км', 'icon-[mdi--road-variant]')}
	<div class="mt-1 flex items-baseline gap-2">
		<span class="text-3xl font-bold"
			>{approx(report.accuracy.costPerKm)}{fmt(
				report.costPerKm.avg !== undefined ? report.costPerKm.avg * 100 : undefined,
				2
			)}</span
		>
		<span class="text-neutral-400">{cur}</span>
		<span class="text-xs text-neutral-500">· {fmt(report.costPerKm.avg, 3)} {cur}/км</span>
	</div>
	{@render accuracyLine(report.accuracy.costPerKm, 'зарядок и поездок')}
	{@render badgeLine(delta(report.costPerKm.avg, before?.costPerKm.avg, 'down'))}
	<div class="mt-3 grid grid-cols-2 gap-3 border-t border-neutral-700 pt-3">
		{@render metric(
			'Лучшая поездка',
			`${fmt(report.costPerKm.best !== undefined ? report.costPerKm.best * 100 : undefined, 2)} ${cur}`,
			'за 100 км'
		)}
		{@render metric(
			'Худшая поездка',
			`${fmt(report.costPerKm.worst !== undefined ? report.costPerKm.worst * 100 : undefined, 2)} ${cur}`,
			'за 100 км'
		)}
	</div>
	<p class="mt-2 text-[11px] text-neutral-500">
		Расход ÷ КПД зарядки × средняя оплаченная цена кВт·ч за период.
	</p>
</section>

<!-- Electric vs petrol and LPG -->
<section class="rounded-md bg-neutral-800 p-3">
	{@render heading('Сравнение с бензином и газом', 'icon-[mdi--gas-station]')}
	<table class="mt-2 w-full text-xs">
		<thead class="text-[11px] text-neutral-400">
			<tr>
				<th class="text-left font-normal">100 км</th>
				<th class="text-right font-normal">лето</th>
				<th class="text-right font-normal">зима</th>
				<th class="text-right font-normal">за год</th>
			</tr>
		</thead>
		<tbody>
			{#each compared as row (row.key)}
				<tr class="border-t border-neutral-700/60">
					<td class="py-1.5 pr-1">
						<div class={row.electric ? 'text-lime-300' : 'text-amber-300'}>{row.label}</div>
						<div class="mt-0.5 h-1 rounded-sm bg-neutral-700">
							<div
								class={['h-1 rounded-sm', row.electric ? 'bg-lime-500' : 'bg-amber-500']}
								style:width="{(row.yearly / comparedMax) * 100}%"
							></div>
						</div>
					</td>
					<td class="text-right tabular-nums">{fmt(row.summer, 2)}</td>
					<td class="text-right tabular-nums">{fmt(row.winter, 2)}</td>
					<td class="pl-1 text-right font-bold tabular-nums">{fmt(row.yearly, 0)} {cur}</td>
				</tr>
			{/each}
		</tbody>
	</table>
	<div class="mt-3 grid grid-cols-2 gap-3 border-t border-neutral-700 pt-3">
		{@render metric(
			'Дома ночью против бензина',
			`−${fmt((yearlyOf('petrol') ?? 0) - (yearlyOf('homeNight') ?? 0), 0)} ${cur}/год`
		)}
		{@render metric(
			'Дома ночью против газа',
			`−${fmt((yearlyOf('lpg') ?? 0) - (yearlyOf('homeNight') ?? 0), 0)} ${cur}/год`
		)}
	</div>
	<p class="mt-2 text-[11px] text-neutral-500">
		Расход — из батареи, как показывают машина и OBD; из сети уходит больше на КПД зарядки: дома {fmtPercent(
			report.consumption.efficiency,
			0
		)}
		{efficiencyMeasured ? 'по замерам' : 'по умолчанию'}, на публичной станции {fmtPercent(
			comparison.publicEfficiency,
			0
		)}. Год: {comparison.yearlyKm}
		км, зима — {winterMonths(analyticsSettings.tariff)} мес. по тарифу.{#if report.price.home !== undefined}
			«Как вы заряжаете» — средняя оплаченная цена кВт·ч дома за период ({fmt(report.price.home, 3)}
			{cur}).{/if}{#if report.consumption.avg !== undefined}
			Ваш расход за период: {approx(report.accuracy.consumption)}{fmt(report.consumption.avg)} кВт·ч/100
			км.{/if}
	</p>
	<details class="mt-2">
		<summary class="cursor-pointer text-xs text-neutral-400">Цены и расход</summary>
		<div class="mt-2 grid grid-cols-2 gap-2 text-[11px] text-neutral-400">
			{#each COMPARISON_FIELDS as field (field.key)}
				<label class="flex flex-col">
					{field.label}
					<input
						type="number"
						min="0"
						step={field.step}
						class="mt-1 bg-neutral-700 p-1 text-base text-neutral-100"
						value={comparison[field.key]}
						onchange={(event) => setComparison(field.key, event.currentTarget.value)}
					/>
				</label>
			{/each}
		</div>
	</details>
</section>

<!-- Distance -->
<section class="rounded-md bg-neutral-800 p-3">
	{@render heading('Пробег', 'icon-[mdi--counter]')}
	<div class="mt-1 flex items-baseline gap-2">
		<span class="text-3xl font-bold">{fmt(report.distance.km, 0)}</span>
		<span class="text-neutral-400">км</span>
	</div>
	{@render badgeLine(delta(report.distance.km, before?.distance.km, 'neutral'))}
	<div class="mt-3 grid grid-cols-3 gap-3 border-t border-neutral-700 pt-3">
		{@render metric('Одометр', `${fmt(report.distance.odometer, 0)} км`)}
		{@render metric('В день', `${fmt(report.distance.perDay, 1)} км`)}
		{@render metric('В месяц', `${fmt(report.distance.perMonth, 0)} км`)}
	</div>
	<p class="mt-2 text-[11px] text-neutral-500">Учитываются только поездки между снимками OBD.</p>
</section>

{#if monthly.length >= 2}
	<section class="rounded-md bg-neutral-800 p-2">
		<EChart option={chart} />
	</section>
{/if}

<details class="rounded-md bg-neutral-800 p-3 text-xs text-neutral-300">
	<summary class="cursor-pointer font-bold text-neutral-400">Что значит «≈» и «точно»</summary>
	<ul class="mt-2 flex flex-col gap-1.5">
		<li>
			<span class="font-bold text-lime-400">✓ точно</span> — энергия со станции (Home Assistant), введена
			вручную или по чеку; поездки между двумя снимками OBD — по счётчикам батареи.
		</li>
		<li>
			<span class="font-bold text-amber-300">≈ ±2–3 %</span> — поездка, внутри которой была зарядка без
			снимка OBD: зарядка вычтена по кВт·ч (станция, ввод, чек) × КПД.
		</li>
		<li>
			<span class="font-bold text-amber-300">≈ ±5–10 %</span> — зарядка без станции и без ввода: из сети
			= энергия в батарею по OBD ÷ КПД. Ночная доля и цена у неё тоже оценочные.
		</li>
		<li>Знак «≈» у итоговой цифры — в ней есть хотя бы одна оценка; доля в скобках — её вес.</li>
	</ul>
</details>

<!-- Journal -->
<section>
	<h3 class="mb-1 text-xs font-bold tracking-wide text-neutral-400 uppercase">
		Журнал · {journal.length}
	</h3>
	{#each journalAll ? journal : journal.slice(0, 20) as item (item.kind + item.at)}
		<div class="flex items-center gap-3 border-b border-neutral-800 py-2 text-sm">
			<span
				class={[
					'text-xl',
					item.kind === 'charge'
						? item.charge.location === 'public'
							? 'icon-[mdi--ev-station] text-sky-400'
							: 'icon-[mdi--ev-plug-type2] text-lime-400'
						: 'icon-[mdi--car] text-neutral-400'
				]}
			></span>
			<div class="min-w-0 grow">
				<div class="text-xs text-neutral-400">{dayLabel(item.at)}</div>
				{#if item.kind === 'charge'}
					<div class="truncate">
						{item.charge.gridEstimated ? '≈' : ''}{fmt(item.charge.gridKwh, 1)} кВт·ч
						{#if item.charge.socStart !== undefined}
							<span class="text-neutral-400"
								>· {fmt(item.charge.socStart, 0)}→{fmt(item.charge.socEnd, 0)} %</span
							>
						{/if}
					</div>
				{:else}
					<div class="truncate">
						{fmt(item.trip.distanceKm, 0)} км
						<span class="text-neutral-400"
							>· {item.trip.estimated ? '≈' : ''}{fmt(item.trip.netKwh, 1)} кВт·ч{item.trip
								.estimated
								? ' · после зарядки'
								: ''}</span
						>
					</div>
				{/if}
			</div>
			<div class="text-end">
				{#if item.kind === 'charge'}
					<div class="font-bold">
						{item.charge.gridEstimated ? '≈' : ''}{fmt(item.charge.cost?.total, 2)}
						{cur}
					</div>
					<div class="text-[11px] text-neutral-500">
						{fmt(item.charge.cost?.pricePerKwh, 3)}/кВт·ч
					</div>
				{:else}
					<div class="font-bold">
						{item.trip.estimated ? '≈' : ''}{fmt(item.trip.consumption)}
					</div>
					<div class="text-[11px] text-neutral-500">кВт·ч/100</div>
				{/if}
			</div>
		</div>
	{:else}
		<p class="text-sm text-neutral-400">За этот период записей нет.</p>
	{/each}
	{#if !journalAll && journal.length > 20}
		<button class="mt-2 text-xs font-bold text-sky-400" onclick={() => (journalAll = true)}
			>Показать все ({journal.length})</button
		>
	{/if}
</section>
