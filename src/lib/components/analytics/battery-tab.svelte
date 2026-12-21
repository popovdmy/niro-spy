<script lang="ts">
	import { analyticsSettings, analyticsState } from '$lib/analytics/analytics.store.svelte';
	import { fmt, fmtDateTime, fmtPercent } from '$lib/analytics/format';
	import {
		capacityTrend,
		cellSpreadSeries,
		idleDrain,
		minCellFrequency,
		paramSeries,
		type ChargeEntry
	} from '$lib/analytics/stats';
	import type { Segment } from '$lib/analytics/timeline';
	import EChart from './echart.svelte';
	import { i18n } from '$lib/i18n/i18n';

	const t = (key: string, options?: Record<string, unknown>) =>
		i18n.t(`batteryTab.${key}`, options);

	let { entries, segments }: { entries: ChargeEntry[]; segments: Segment[] } = $props();

	const nominal = $derived(analyticsSettings.nominalCapacityKwh);
	const snapshots = $derived(analyticsState.snapshots);

	const capacity = $derived(capacityTrend(entries, segments));
	const latestCapacity = $derived(capacity.slice(-3));
	const avgRecent = $derived(
		latestCapacity.length
			? latestCapacity.reduce((sum, point) => sum + point.capacity, 0) / latestCapacity.length
			: undefined
	);
	const soh = $derived(paramSeries(snapshots, 'soh'));
	const spread = $derived(cellSpreadSeries(snapshots));
	const minCells = $derived(minCellFrequency(snapshots));
	const drain = $derived(idleDrain(segments));
	const aux = $derived(paramSeries(snapshots, 'auxBatterySoc'));
	const auxVoltage = $derived(paramSeries(snapshots, 'auxBatteryVoltage'));

	const capacityChart = $derived({
		tooltip: { trigger: 'item' },
		legend: { top: 0, itemWidth: 12, itemGap: 8, textStyle: { fontSize: 10 } },
		xAxis: { type: 'time', splitNumber: 4, axisLabel: { hideOverlap: true, fontSize: 10 } },
		yAxis: { type: 'value', name: t('kwh'), scale: true },
		series: [
			{
				name: t('byCharges'),
				type: 'scatter',
				data: capacity
					.filter((p) => p.source === 'charging')
					.map((p) => [p.t, +p.capacity.toFixed(1)]),
				markLine: {
					symbol: 'none',
					label: { formatter: t('nominalLine', { value: nominal }) },
					data: [{ yAxis: nominal }]
				}
			},
			{
				name: t('byTrips'),
				type: 'scatter',
				data: capacity.filter((p) => p.source === 'trip').map((p) => [p.t, +p.capacity.toFixed(1)])
			}
		]
	});

	const spreadChart = $derived({
		legend: { top: 0, itemWidth: 12, itemGap: 8, textStyle: { fontSize: 10 } },
		xAxis: { type: 'time', splitNumber: 4, axisLabel: { hideOverlap: true, fontSize: 10 } },
		yAxis: { type: 'value', name: t('mv'), min: 0, minInterval: 10 },
		series: [
			{
				name: t('cellSpreadSeries'),
				type: 'line',
				showSymbol: spread.length < 30,
				step: 'end',
				data: spread.map((p) => [p.t, p.spreadMv])
			}
		]
	});

	const auxChart = $derived({
		legend: { top: 0, itemWidth: 12, itemGap: 8, textStyle: { fontSize: 10 } },
		xAxis: { type: 'time', splitNumber: 4, axisLabel: { hideOverlap: true, fontSize: 10 } },
		yAxis: [
			{ type: 'value', name: '%', min: 0, max: 100 },
			{ type: 'value', name: t('volt'), scale: true, splitLine: { show: false } }
		],
		series: [
			{
				name: t('auxSoc'),
				type: 'line',
				showSymbol: false,
				data: aux.map((p) => [p.t, p.v])
			},
			{
				name: t('voltage'),
				type: 'line',
				yAxisIndex: 1,
				showSymbol: false,
				data: auxVoltage.map((p) => [p.t, +p.v.toFixed(2)])
			}
		]
	});
</script>

<section>
	<h3 class="mb-2 font-bold text-neutral-400">{t('capacityTitle')}</h3>
	{#if capacity.length}
		<div class="mb-2 grid grid-cols-3 gap-2">
			<div class="rounded-sm bg-neutral-800 p-2">
				<div class="text-xs text-neutral-400">{t('capacity')}</div>
				{#if latestCapacity.length >= 3}
					<div class="font-bold">{t('kwhValue', { value: fmt(avgRecent) })}</div>
					<div class="text-xs text-neutral-400">
						{t('ofNominal', { value: fmtPercent((avgRecent ?? 0) / nominal, 0) })}
					</div>
				{:else}
					<div class="font-bold">
						{t('kwhValue', {
							value: `${fmt(Math.min(...latestCapacity.map((p) => p.capacity)), 0)}–${fmt(
								Math.max(...latestCapacity.map((p) => p.capacity)),
								0
							)}`
						})}
					</div>
					<div class="text-xs text-amber-400">{t('fewMeasurements')}</div>
				{/if}
			</div>
			<div class="rounded-sm bg-neutral-800 p-2">
				<div class="text-xs text-neutral-400">{t('measurements')}</div>
				<div class="font-bold">{capacity.length}</div>
			</div>
			<div class="rounded-sm bg-neutral-800 p-2">
				<div class="text-xs text-neutral-400">SOH (BMS)</div>
				<div class="font-bold">{fmt(soh.at(-1)?.v)} %</div>
			</div>
		</div>
		<EChart option={capacityChart} />
	{:else}
		<p class="text-sm text-neutral-400">
			{t('capacityEmpty')}
		</p>
	{/if}
	<p class="mt-1 text-xs text-neutral-500">
		{t('capacityHint')}
	</p>
</section>

<section>
	<h3 class="mb-2 font-bold text-neutral-400">{t('balanceTitle')}</h3>
	{#if spread.length}
		<EChart option={spreadChart} />
		{#if minCells.total}
			<div class="mt-2 text-sm">
				<div class="mb-1 text-xs text-neutral-400">
					{t('weakestCell', { count: minCells.total })}
				</div>
				{#each minCells.cells as cell (cell.no)}
					<div class="flex items-center gap-2">
						<span class="w-12 font-bold">№{cell.no}</span>
						<div class="h-2 grow rounded-sm bg-neutral-700">
							<div class="h-2 rounded-sm bg-sky-600" style:width="{cell.share * 100}%"></div>
						</div>
						<span class="w-20 text-end text-xs">{fmtPercent(cell.share, 0)} ({cell.count})</span>
					</div>
				{/each}
				<p class="mt-1 text-xs text-neutral-500">
					{t('weakestCellHint')}
				</p>
			</div>
		{:else}
			<p class="mt-2 text-sm text-lime-400">
				{t('cellsEqual')}
			</p>
		{/if}
	{:else}
		<p class="text-sm text-neutral-400">{t('noCellData')}</p>
	{/if}
</section>

<section>
	<h3 class="mb-2 font-bold text-neutral-400">{t('drainTitle')}</h3>
	{#if drain.items.length}
		<div class="mb-2 rounded-sm bg-neutral-800 p-2 text-sm">
			{t('drainAvg')} <b>{t('kwhPerDay', { value: fmt(drain.avgPerDayKwh, 2) })}</b>
			{t('drainOfBattery', { value: fmtPercent((drain.avgPerDayKwh ?? 0) / nominal) })}
		</div>
		{#each drain.items.slice(0, 15) as item (item.segment.start.id)}
			<div class="flex justify-between gap-2 border-b border-neutral-700 py-1 text-sm">
				<div>
					<div>
						{fmtDateTime(item.segment.start.createdAt)} · {t('hours', {
							value: fmt(item.hours, 0)
						})}
					</div>
					<div class="text-xs text-neutral-400">
						{t('kwhValue', { value: fmt(item.lossKwh, 2) })} · SOC {fmt(item.socDelta, 0)} %
						{#if item.aux12vStart !== undefined}· {t('aux12')}
							{fmt(item.aux12vStart, 0)} → {fmt(item.aux12vEnd, 0)} %{/if}
					</div>
				</div>
				<div class="text-end font-bold">
					{fmt(item.perDayKwh, 2)}<span class="block text-xs font-normal text-neutral-400"
						>{t('kwhPerDayShort')}</span
					>
				</div>
			</div>
		{/each}
	{:else}
		<p class="text-sm text-neutral-400">
			{t('drainEmpty')}
		</p>
	{/if}
</section>

<section>
	<h3 class="mb-2 font-bold text-neutral-400">{t('auxTitle')}</h3>
	{#if aux.length}
		<EChart option={auxChart} height={200} />
		<p class="text-xs text-neutral-500">
			{t('auxLast', { soc: fmt(aux.at(-1)?.v, 0), voltage: fmt(auxVoltage.at(-1)?.v, 2) })}
		</p>
	{:else}
		<p class="text-sm text-neutral-400">{t('noData')}</p>
	{/if}
</section>
