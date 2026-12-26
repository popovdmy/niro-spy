<script lang="ts">
	import {
		analyticsSettings,
		analyticsState,
		saveAnalyticsSettings,
		saveOwnership
	} from '$lib/analytics/analytics.store.svelte';
	import { compareCosts, winterMonths, type ComparisonSettings } from '$lib/analytics/compare';
	import { count, fmt, fmtPercent } from '$lib/analytics/format';
	import {
		buildJournal,
		buildReport,
		change,
		errorLabel,
		presetPeriod,
		previousPeriod,
		presetLabel,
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
	import { ownershipStats } from '$lib/analytics/ownership';
	import type { Segment } from '$lib/analytics/timeline';
	import { i18n } from '$lib/i18n/i18n';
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
	// A plain function, not $derived(i18n.t): i18n.t is the same function in every language,
	// so only calling it inside the template/deriveds subscribes them to a language switch.
	const t = (key: string, options?: Record<string, unknown>) => i18n.t(key, options) as string;
	const MONTHS = $derived(t('stats.monthsShort').split(','));
	const MONTHS_FULL = $derived(t('stats.monthsFull').split(','));
	const kwh = $derived(t('stats.unit.kwh'));
	const km = $derived(t('stats.unit.km'));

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
			return t('stats.vsMonth', { month: MONTHS[from.getMonth()] });
		if (from.getFullYear() === to.getFullYear() && from.getMonth() === 0 && to.getMonth() === 11)
			return t('stats.vsYear', { year: from.getFullYear() });
		return t('stats.vsPrevious');
	});

	const periodTitle = $derived.by(() => {
		const from = new Date(period.from);
		const to = new Date(Math.min(period.to, Date.now()) - 1);
		if (preset === 'thisMonth' || preset === 'lastMonth')
			return `${MONTHS_FULL[from.getMonth()]} ${from.getFullYear()}`;
		if (preset === 'thisYear' || preset === 'lastYear')
			return t('stats.yearTitle', { year: from.getFullYear() });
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
	const COMPARISON_FIELDS: { key: keyof ComparisonSettings; step: string }[] = [
		{ key: 'yearlyKm', step: '500' },
		{ key: 'summerKwhPer100', step: '0.5' },
		{ key: 'winterKwhPer100', step: '0.5' },
		{ key: 'petrolSummerPer100', step: '0.5' },
		{ key: 'petrolWinterPer100', step: '0.5' },
		{ key: 'lpgLitresPer100', step: '0.5' },
		{ key: 'lpgPricePerLitre', step: '0.01' },
		{ key: 'publicPricePerKwh', step: '0.01' },
		{ key: 'publicSessionFee', step: '0.01' },
		{ key: 'publicSessionKwh', step: '5' }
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
			text: t('stats.delta', {
				arrow: up ? '▲' : '▼',
				percent: Math.round(Math.abs(value) * 100),
				vs: previousLabel
			}),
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
			{ type: 'value', name: t('stats.unit.kwhPer100'), scale: true, splitLine: { show: false } }
		],
		series: [
			{
				name: t('stats.home'),
				type: 'bar',
				stack: 'cost',
				data: monthly.map((p) => +p.homeCost.toFixed(2))
			},
			{
				name: t('stats.public'),
				type: 'bar',
				stack: 'cost',
				data: monthly.map((p) => +p.publicCost.toFixed(2))
			},
			{
				name: t('stats.consumption'),
				type: 'line',
				yAxisIndex: 1,
				data: monthly.map((p) => (p.consumption !== undefined ? +p.consumption.toFixed(1) : null))
			}
		]
	});

	const ownership = $derived(analyticsSettings.ownership);
	const owned = $derived(ownershipStats(ownership, analyticsState.snapshots, trips, entries));
	const setOwnership = (key: 'odometerKm' | 'kwhPer100', input: HTMLInputElement) => {
		const value = input.valueAsNumber;
		if (key === 'odometerKm')
			saveOwnership({ odometerKm: Number.isFinite(value) && value >= 0 ? value : undefined });
		else if (value > 0 && value <= 100) saveOwnership({ kwhPer100: value });
		else input.value = String(ownership.kwhPer100);
	};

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

{#snippet accuracyLine(acc: Accuracy, noun: 'charges' | 'trips' | 'both')}
	{#if acc.total}
		{#if acc.estimated}
			<div class="text-[11px] text-amber-300">
				{t(`stats.accuracy.${noun}`, {
					estimated: acc.estimated,
					total: acc.total,
					share: fmtPercent(acc.share, 0),
					error: errorLabel(acc.error ?? 0)
				})}
			</div>
		{:else}
			<div class="text-[11px] text-lime-400">{t('stats.accuracy.exact')}</div>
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
				onclick={() => (preset = item)}>{presetLabel(item)}</button
			>
		{/each}
	</div>
	{#if preset === 'custom'}
		<div class="grid grid-cols-2 gap-2 px-3 text-xs text-neutral-400">
			<label class="flex flex-col"
				>{t('stats.periodFrom')}
				<input
					type="date"
					class="mt-1 bg-neutral-700 p-1 text-base text-neutral-100"
					bind:value={customFrom}
				/>
			</label>
			<label class="flex flex-col"
				>{t('stats.periodTo')}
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
				<input type="checkbox" class="h-3.5 w-3.5" bind:checked={compare} />{t('stats.compare')}
			</label>
		{/if}
	</div>
</section>

<!-- Spending -->
<section class="rounded-md bg-neutral-800 p-3">
	{@render heading(t('stats.spending'), 'icon-[mdi--cash]')}
	<div class="mt-1 flex items-baseline gap-2">
		<span class="text-3xl font-bold"
			>{approx(report.accuracy.spend)}{fmt(report.spend.total, 2)}</span
		>
		<span class="text-neutral-400">{cur}</span>
	</div>
	{@render accuracyLine(report.accuracy.spend, 'charges')}
	{@render badgeLine(delta(report.spend.total, before?.spend.total, 'down'))}
	<div class="mt-3 grid grid-cols-2 gap-3 border-t border-neutral-700 pt-3">
		{@render metric(
			t('stats.home'),
			`${fmt(report.spend.home, 2)} ${cur}`,
			t('stats.chargesShort', { count: report.charges.home })
		)}
		{@render metric(
			t('stats.public'),
			`${fmt(report.spend.public, 2)} ${cur}`,
			t('stats.chargesShort', { count: report.charges.public })
		)}
		{@render metric(t('stats.perDay'), `${fmt(report.spend.perDay, 2)} ${cur}`)}
		{@render metric(t('stats.perMonth'), `${fmt(report.spend.perMonth, 2)} ${cur}`)}
		{@render metric(
			t('stats.cheapest'),
			report.spend.cheapest ? `${fmt(report.spend.cheapest.cost?.total, 2)} ${cur}` : '—',
			report.spend.cheapest ? dayLabel(report.spend.cheapest.endAt) : undefined
		)}
		{@render metric(
			t('stats.priciest'),
			report.spend.priciest ? `${fmt(report.spend.priciest.cost?.total, 2)} ${cur}` : '—',
			report.spend.priciest ? dayLabel(report.spend.priciest.endAt) : undefined
		)}
	</div>
	<div class="mt-3 rounded-sm bg-lime-950/40 px-2 py-1 text-xs text-lime-300">
		{t('stats.nightSaved', { amount: fmt(report.spend.savings, 2), cur })}
	</div>
</section>

<!-- Charges -->
<section class="rounded-md bg-neutral-800 p-3">
	{@render heading(t('stats.charges'), 'icon-[mdi--ev-plug-type2]')}
	<div class="mt-1 flex items-baseline gap-2">
		<span class="text-3xl font-bold">{report.charges.count}</span>
		<span class="text-neutral-400"
			>{count('charges', report.charges.count).replace(/^\d+ /, '')}</span
		>
	</div>
	<div class="mt-3 grid grid-cols-2 gap-3 border-t border-neutral-700 pt-3">
		{@render metric(
			t('stats.fromGrid'),
			`${approx(report.accuracy.charges)}${fmt(report.charges.gridKwh, 1)} ${kwh}`,
			report.accuracy.charges.estimated
				? t('stats.accuracy.estimatedOf', {
						estimated: report.accuracy.charges.estimated,
						total: report.accuracy.charges.total
					})
				: report.charges.count
					? t('stats.accuracy.exactShort')
					: undefined,
			delta(report.charges.gridKwh, before?.charges.gridKwh, 'neutral')
		)}
		{@render metric(t('stats.toBattery'), `${fmt(report.charges.batteryKwh, 1)} ${kwh}`)}
		{@render metric(
			t('stats.nightHome'),
			fmtPercent(report.charges.nightShare, 0),
			t('stats.energyShare')
		)}
		{@render metric(t('stats.chargeEfficiency'), fmtPercent(report.consumption.efficiency, 0))}
		{@render metric(
			t('stats.smallest'),
			report.charges.smallest ? `${fmt(report.charges.smallest.gridKwh, 1)} ${kwh}` : '—',
			report.charges.smallest ? dayLabel(report.charges.smallest.endAt) : undefined
		)}
		{@render metric(
			t('stats.largest'),
			report.charges.largest ? `${fmt(report.charges.largest.gridKwh, 1)} ${kwh}` : '—',
			report.charges.largest ? dayLabel(report.charges.largest.endAt) : undefined
		)}
	</div>
</section>

<!-- Price per kWh -->
<section class="rounded-md bg-neutral-800 p-3">
	{@render heading(t('stats.pricePerKwh'), 'icon-[mdi--tag-outline]')}
	<div class="mt-2 grid grid-cols-2 gap-3">
		{@render metric(
			t('stats.homeAvg'),
			report.price.home !== undefined
				? `${approx(report.accuracy.price)}${fmt(report.price.home, 3)} ${cur}`
				: '—',
			report.accuracy.price.estimated
				? t('stats.accuracy.estimatedOf', {
						estimated: report.accuracy.price.estimated,
						total: report.accuracy.price.total
					})
				: undefined,
			delta(report.price.home, before?.price.home, 'down')
		)}
		{@render metric(
			t('stats.publicAvg'),
			report.price.public !== undefined ? `${fmt(report.price.public, 3)} ${cur}` : '—'
		)}
		{@render metric(
			t('stats.bestPrice'),
			report.price.best ? `${fmt(report.price.best.cost?.pricePerKwh, 3)} ${cur}` : '—',
			report.price.best ? dayLabel(report.price.best.endAt) : undefined
		)}
		{@render metric(
			t('stats.worstPrice'),
			report.price.worst ? `${fmt(report.price.worst.cost?.pricePerKwh, 3)} ${cur}` : '—',
			report.price.worst
				? `${dayLabel(report.price.worst.endAt)}${report.price.worst.location === 'public' ? t('stats.publicSuffix') : ''}`
				: undefined
		)}
	</div>
</section>

<!-- Consumption -->
<section class="rounded-md bg-neutral-800 p-3">
	{@render heading(t('stats.consumption'), 'icon-[mdi--speedometer]')}
	<div class="mt-1 flex items-baseline gap-2">
		<span class="text-3xl font-bold"
			>{approx(report.accuracy.consumption)}{fmt(report.consumption.avg)}</span
		>
		<span class="text-neutral-400">{t('stats.unit.kwhPer100km')}</span>
	</div>
	{@render accuracyLine(report.accuracy.consumption, 'trips')}
	{@render badgeLine(delta(report.consumption.avg, before?.consumption.avg, 'down'))}
	<div class="mt-3 grid grid-cols-2 gap-3 border-t border-neutral-700 pt-3">
		{@render metric(
			t('stats.best'),
			report.consumption.best
				? `${report.consumption.best.estimated ? '≈' : ''}${fmt(report.consumption.best.consumption)} ${kwh}`
				: '—',
			report.consumption.best
				? `${dayLabel(report.consumption.best.segment.end.createdAt)} · ${fmt(report.consumption.best.distanceKm, 0)} ${km}`
				: undefined
		)}
		{@render metric(
			t('stats.worst'),
			report.consumption.worst
				? `${report.consumption.worst.estimated ? '≈' : ''}${fmt(report.consumption.worst.consumption)} ${kwh}`
				: '—',
			report.consumption.worst
				? `${dayLabel(report.consumption.worst.segment.end.createdAt)} · ${fmt(report.consumption.worst.distanceKm, 0)} ${km}`
				: undefined
		)}
	</div>
</section>

<!-- Cost per km -->
<section class="rounded-md bg-neutral-800 p-3">
	{@render heading(t('stats.cost100'), 'icon-[mdi--road-variant]')}
	<div class="mt-1 flex items-baseline gap-2">
		<span class="text-3xl font-bold"
			>{approx(report.accuracy.costPerKm)}{fmt(
				report.costPerKm.avg !== undefined ? report.costPerKm.avg * 100 : undefined,
				2
			)}</span
		>
		<span class="text-neutral-400">{cur}</span>
		<span class="text-xs text-neutral-500"
			>· {fmt(report.costPerKm.avg, 3)} {t('stats.unit.perKm', { cur })}</span
		>
	</div>
	{@render accuracyLine(report.accuracy.costPerKm, 'both')}
	{@render badgeLine(delta(report.costPerKm.avg, before?.costPerKm.avg, 'down'))}
	<div class="mt-3 grid grid-cols-2 gap-3 border-t border-neutral-700 pt-3">
		{@render metric(
			t('stats.bestTrip'),
			`${fmt(report.costPerKm.best !== undefined ? report.costPerKm.best * 100 : undefined, 2)} ${cur}`,
			t('stats.per100km')
		)}
		{@render metric(
			t('stats.worstTrip'),
			`${fmt(report.costPerKm.worst !== undefined ? report.costPerKm.worst * 100 : undefined, 2)} ${cur}`,
			t('stats.per100km')
		)}
	</div>
	<p class="mt-2 text-[11px] text-neutral-500">
		{t('stats.costFormula')}
	</p>
</section>

<!-- Electric vs petrol and LPG -->
<section class="rounded-md bg-neutral-800 p-3">
	{@render heading(t('stats.compareTitle'), 'icon-[mdi--gas-station]')}
	<table class="mt-2 w-full text-xs">
		<thead class="text-[11px] text-neutral-400">
			<tr>
				<th class="text-left font-normal">{t('stats.col100km')}</th>
				<th class="text-right font-normal">{t('stats.summer')}</th>
				<th class="text-right font-normal">{t('stats.winter')}</th>
				<th class="text-right font-normal">{t('stats.perYear')}</th>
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
			t('stats.nightVsPetrol'),
			t('stats.savedPerYear', {
				amount: fmt((yearlyOf('petrol') ?? 0) - (yearlyOf('homeNight') ?? 0), 0),
				cur
			})
		)}
		{@render metric(
			t('stats.nightVsLpg'),
			t('stats.savedPerYear', {
				amount: fmt((yearlyOf('lpg') ?? 0) - (yearlyOf('homeNight') ?? 0), 0),
				cur
			})
		)}
	</div>
	<p class="mt-2 text-[11px] text-neutral-500">
		{t('stats.compareNote', {
			home: fmtPercent(report.consumption.efficiency, 0),
			source: efficiencyMeasured ? t('stats.measured') : t('stats.byDefault'),
			public: fmtPercent(comparison.publicEfficiency, 0),
			km: comparison.yearlyKm,
			winter: winterMonths(analyticsSettings.tariff)
		})}
		{#if report.price.home !== undefined}
			{t('stats.compareNoteMix', { price: fmt(report.price.home, 3), cur })}
		{/if}
		{#if report.consumption.avg !== undefined}
			{t('stats.compareNoteOwn', {
				value: `${approx(report.accuracy.consumption)}${fmt(report.consumption.avg)}`
			})}
		{/if}
	</p>
	<details class="mt-2">
		<summary class="cursor-pointer text-xs text-neutral-400"
			>{t('stats.pricesAndConsumption')}</summary
		>
		<div class="mt-2 grid grid-cols-2 gap-2 text-[11px] text-neutral-400">
			{#each COMPARISON_FIELDS as field (field.key)}
				<label class="flex flex-col">
					{t(`stats.field.${field.key}`)}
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
	{@render heading(t('stats.distance'), 'icon-[mdi--counter]')}
	<div class="mt-1 flex items-baseline gap-2">
		<span class="text-3xl font-bold">{fmt(report.distance.km, 0)}</span>
		<span class="text-neutral-400">{km}</span>
	</div>
	{@render badgeLine(delta(report.distance.km, before?.distance.km, 'neutral'))}
	<div class="mt-3 grid grid-cols-3 gap-3 border-t border-neutral-700 pt-3">
		{@render metric(t('stats.odometer'), `${fmt(report.distance.odometer, 0)} ${km}`)}
		{@render metric(t('stats.perDayShort'), `${fmt(report.distance.perDay, 1)} ${km}`)}
		{@render metric(t('stats.perMonthShort'), `${fmt(report.distance.perMonth, 0)} ${km}`)}
	</div>
	<p class="mt-2 text-[11px] text-neutral-500">{t('stats.distanceNote')}</p>
</section>

<!-- Since the purchase -->
<section class="rounded-md bg-neutral-800 p-3">
	{@render heading(t('stats.owned.title'), 'icon-[mdi--key-variant]')}
	{#if owned}
		<div class="mt-1 flex items-baseline gap-2">
			<span class="text-3xl font-bold">{fmt(owned.km, 0)}</span>
			<span class="text-neutral-400">{km}</span>
		</div>
		<div class="mt-3 grid grid-cols-2 gap-3 border-t border-neutral-700 pt-3">
			{@render metric(
				t('stats.owned.before'),
				`${fmt(owned.untrackedKm, 0)} ${km}`,
				`≈${fmt(owned.untrackedKwh, 1)} ${kwh}`
			)}
			{@render metric(
				t('stats.consumption'),
				`≈${fmt(owned.kwhPer100)} ${t('stats.unit.kwhPer100')}`
			)}
			{@render metric(t('stats.owned.spent'), `${fmt(owned.spent, 2)} ${cur}`)}
			{@render metric(t('stats.owned.spentPer100'), `${fmt(owned.spentPer100, 2)} ${cur}`)}
		</div>
		<p class="mt-2 text-[11px] text-neutral-500">
			{t('stats.owned.note', {
				from: fmt(ownership.odometerKm, 0),
				first: fmt(owned.firstOdometerKm, 0),
				value: fmt(ownership.kwhPer100)
			})}
		</p>
	{:else}
		<p class="mt-2 text-xs text-neutral-400">
			{ownership.odometerKm === undefined ? t('stats.owned.empty') : t('stats.owned.invalid')}
		</p>
	{/if}
	<details class="mt-2" open={!owned}>
		<summary class="cursor-pointer text-xs text-neutral-400">{t('stats.owned.edit')}</summary>
		<div class="mt-2 grid grid-cols-2 items-end gap-2 text-[11px] text-neutral-400">
			<label class="flex flex-col">
				{t('stats.owned.odometer')}
				<input
					type="number"
					inputmode="numeric"
					min="0"
					class="mt-1 bg-neutral-700 p-1 text-base text-neutral-100"
					value={ownership.odometerKm}
					onchange={(event) => setOwnership('odometerKm', event.currentTarget)}
				/>
			</label>
			<label class="flex flex-col">
				{t('stats.owned.assumed')}
				<input
					type="number"
					inputmode="decimal"
					min="1"
					max="100"
					step="0.1"
					class="mt-1 bg-neutral-700 p-1 text-base text-neutral-100"
					value={ownership.kwhPer100}
					onchange={(event) => setOwnership('kwhPer100', event.currentTarget)}
				/>
			</label>
		</div>
	</details>
</section>

{#if monthly.length >= 2}
	<section class="rounded-md bg-neutral-800 p-2">
		<EChart option={chart} />
	</section>
{/if}

<details class="rounded-md bg-neutral-800 p-3 text-xs text-neutral-300">
	<summary class="cursor-pointer font-bold text-neutral-400">{t('stats.help.title')}</summary>
	<ul class="mt-2 flex flex-col gap-1.5">
		<li>
			<span class="font-bold text-lime-400">{t('stats.accuracy.exactShort')}</span>
			{t('stats.help.exact')}
		</li>
		<li>
			<span class="font-bold text-amber-300">≈ ±2–3 %</span>
			{t('stats.help.trip')}
		</li>
		<li>
			<span class="font-bold text-amber-300">≈ ±5–10 %</span>
			{t('stats.help.charge')}
		</li>
		<li>{t('stats.help.sign')}</li>
	</ul>
</details>

<!-- Journal -->
<section>
	<h3 class="mb-1 text-xs font-bold tracking-wide text-neutral-400 uppercase">
		{t('stats.journal')} · {journal.length}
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
						{item.charge.gridEstimated ? '≈' : ''}{fmt(item.charge.gridKwh, 1)}
						{kwh}
						{#if item.charge.socStart !== undefined}
							<span class="text-neutral-400"
								>· {fmt(item.charge.socStart, 0)}→{fmt(item.charge.socEnd, 0)} %</span
							>
						{/if}
					</div>
				{:else}
					<div class="truncate">
						{fmt(item.trip.distanceKm, 0)}
						{km}
						<span class="text-neutral-400"
							>· {item.trip.estimated ? '≈' : ''}{fmt(item.trip.netKwh, 1)}
							{kwh}{item.trip.estimated ? t('stats.afterCharge') : ''}</span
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
						{fmt(item.charge.cost?.pricePerKwh, 3)}{t('stats.unit.perKwh')}
					</div>
				{:else}
					<div class="font-bold">
						{item.trip.estimated ? '≈' : ''}{fmt(item.trip.consumption)}
					</div>
					<div class="text-[11px] text-neutral-500">{t('stats.unit.kwhPer100')}</div>
				{/if}
			</div>
		</div>
	{:else}
		<p class="text-sm text-neutral-400">{t('stats.journalEmpty')}</p>
	{/each}
	{#if !journalAll && journal.length > 20}
		<button class="mt-2 text-xs font-bold text-sky-400" onclick={() => (journalAll = true)}
			>{t('stats.showAll', { count: journal.length })}</button
		>
	{/if}
</section>
