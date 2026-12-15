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
		yAxis: { type: 'value', name: 'кВт·ч', scale: true },
		series: [
			{
				name: 'По зарядкам',
				type: 'scatter',
				data: capacity
					.filter((p) => p.source === 'charging')
					.map((p) => [p.t, +p.capacity.toFixed(1)]),
				markLine: {
					symbol: 'none',
					label: { formatter: `номинал ${nominal}` },
					data: [{ yAxis: nominal }]
				}
			},
			{
				name: 'По поездкам',
				type: 'scatter',
				data: capacity.filter((p) => p.source === 'trip').map((p) => [p.t, +p.capacity.toFixed(1)])
			}
		]
	});

	const spreadChart = $derived({
		legend: { top: 0, itemWidth: 12, itemGap: 8, textStyle: { fontSize: 10 } },
		xAxis: { type: 'time', splitNumber: 4, axisLabel: { hideOverlap: true, fontSize: 10 } },
		yAxis: { type: 'value', name: 'мВ', min: 0, minInterval: 10 },
		series: [
			{
				name: 'Разброс ячеек, мВ',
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
			{ type: 'value', name: 'В', scale: true, splitLine: { show: false } }
		],
		series: [
			{ name: 'Заряд АКБ 12 В', type: 'line', showSymbol: false, data: aux.map((p) => [p.t, p.v]) },
			{
				name: 'Напряжение',
				type: 'line',
				yAxisIndex: 1,
				showSymbol: false,
				data: auxVoltage.map((p) => [p.t, +p.v.toFixed(2)])
			}
		]
	});
</script>

<section>
	<h3 class="mb-2 font-bold text-neutral-400">Ёмкость батареи</h3>
	{#if capacity.length}
		<div class="mb-2 grid grid-cols-3 gap-2">
			<div class="rounded-sm bg-neutral-800 p-2">
				<div class="text-xs text-neutral-400">Ёмкость</div>
				{#if latestCapacity.length >= 3}
					<div class="font-bold">{fmt(avgRecent)} кВт·ч</div>
					<div class="text-xs text-neutral-400">
						{fmtPercent((avgRecent ?? 0) / nominal, 0)} от номинала
					</div>
				{:else}
					<div class="font-bold">
						{fmt(Math.min(...latestCapacity.map((p) => p.capacity)), 0)}–{fmt(
							Math.max(...latestCapacity.map((p) => p.capacity)),
							0
						)} кВт·ч
					</div>
					<div class="text-xs text-amber-400">мало измерений</div>
				{/if}
			</div>
			<div class="rounded-sm bg-neutral-800 p-2">
				<div class="text-xs text-neutral-400">Измерений</div>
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
			Нужна зарядка или поездка с изменением SOC хотя бы на 20 % и снимками в начале и в конце.
		</p>
	{/if}
	<p class="mt-1 text-xs text-neutral-500">
		Оценка = энергия по счётчикам BMS ÷ изменение SOC. Точнее всего при большом окне SOC (например
		15 → 100 %) и тёплой батарее; разброс между измерениями ±1–2 кВт·ч — норма.
	</p>
</section>

<section>
	<h3 class="mb-2 font-bold text-neutral-400">Балансировка ячеек</h3>
	{#if spread.length}
		<EChart option={spreadChart} />
		{#if minCells.total}
			<div class="mt-2 text-sm">
				<div class="mb-1 text-xs text-neutral-400">
					Какая ячейка чаще слабее других (из {minCells.total} снимков с разбросом):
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
					Считаются только снимки, где ячейки различались. Тревожно, если одна ячейка всегда
					минимальная и разброс растёт при низком SOC.
				</p>
			</div>
		{:else}
			<p class="mt-2 text-sm text-lime-400">
				На всех снимках ячейки одинаковые (разброс 0 мВ) — слабой ячейки нет.
			</p>
		{/if}
	{:else}
		<p class="text-sm text-neutral-400">Нет снимков с напряжениями ячеек.</p>
	{/if}
</section>

<section>
	<h3 class="mb-2 font-bold text-neutral-400">Потери на стоянке</h3>
	{#if drain.items.length}
		<div class="mb-2 rounded-sm bg-neutral-800 p-2 text-sm">
			В среднем <b>{fmt(drain.avgPerDayKwh, 2)} кВт·ч/сутки</b>
			({fmtPercent((drain.avgPerDayKwh ?? 0) / nominal)} батареи)
		</div>
		{#each drain.items.slice(0, 15) as item (item.segment.start.id)}
			<div class="flex justify-between gap-2 border-b border-neutral-700 py-1 text-sm">
				<div>
					<div>{fmtDateTime(item.segment.start.createdAt)} · {fmt(item.hours, 0)} ч</div>
					<div class="text-xs text-neutral-400">
						{fmt(item.lossKwh, 2)} кВт·ч · SOC {fmt(item.socDelta, 0)} %
						{#if item.aux12vStart !== undefined}· 12 В {fmt(item.aux12vStart, 0)} → {fmt(
								item.aux12vEnd,
								0
							)} %{/if}
					</div>
				</div>
				<div class="text-end font-bold">
					{fmt(item.perDayKwh, 2)}<span class="block text-xs font-normal text-neutral-400"
						>кВт·ч/сут</span
					>
				</div>
			</div>
		{/each}
	{:else}
		<p class="text-sm text-neutral-400">
			Появится, когда между двумя снимками машина простояла хотя бы 3 часа без зарядки.
		</p>
	{/if}
</section>

<section>
	<h3 class="mb-2 font-bold text-neutral-400">АКБ 12 В</h3>
	{#if aux.length}
		<EChart option={auxChart} height={200} />
		<p class="text-xs text-neutral-500">
			Последнее: {fmt(aux.at(-1)?.v, 0)} % · {fmt(auxVoltage.at(-1)?.v, 2)} В. Если заряд постоянно падает
			ниже 50–60 % — проверьте АКБ.
		</p>
	{:else}
		<p class="text-sm text-neutral-400">Нет данных.</p>
	{/if}
</section>
