<script lang="ts">
	import { analyticsSettings } from '$lib/analytics/analytics.store.svelte';
	import { fmt, fmtPercent, plural } from '$lib/analytics/format';
	import type { PeriodStats } from '$lib/analytics/stats';
	import EChart from './echart.svelte';

	let {
		periods,
		total,
		efficiency
	}: { periods: PeriodStats[]; total: PeriodStats; efficiency: number } = $props();

	const cur = $derived(analyticsSettings.tariff.currency);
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
	const monthLabel = (key: string) => {
		const [year, month] = key.split('-');
		return `${MONTHS[Number(month) - 1]} ${year.slice(2)}`;
	};

	const chronological = $derived([...periods].reverse());
	const chart = $derived({
		legend: { top: 0, textStyle: { fontSize: 10 } },
		xAxis: { type: 'category', data: chronological.map((p) => monthLabel(p.key)) },
		yAxis: [
			{ type: 'value', name: cur },
			{ type: 'value', name: 'кВт·ч/100', scale: true, splitLine: { show: false } }
		],
		series: [
			{ name: 'Стоимость', type: 'bar', data: chronological.map((p) => +p.cost.toFixed(2)) },
			{
				name: 'Экономия ночью',
				type: 'bar',
				data: chronological.map((p) => +p.savings.toFixed(2))
			},
			{
				name: 'Расход',
				type: 'line',
				yAxisIndex: 1,
				data: chronological.map((p) =>
					p.consumption !== undefined ? +p.consumption.toFixed(1) : null
				)
			}
		]
	});

	const cards = $derived([
		{
			label: 'Потрачено',
			value: `${fmt(total.cost, 2)} ${cur}`,
			hint: plural(total.charges, ['зарядка', 'зарядки', 'зарядок'])
		},
		{
			label: 'Из сети',
			value: `${fmt(total.gridKwh, 0)} кВт·ч`,
			hint: `ночью ${fmtPercent(total.nightKwh / total.gridKwh, 0)}`
		},
		{ label: 'Средняя цена', value: `${fmt(total.avgPrice, 4)} ${cur}`, hint: 'за кВт·ч' },
		{ label: 'Экономия ночью', value: `${fmt(total.savings, 2)} ${cur}`, hint: 'против дневного' },
		{ label: 'Пробег', value: `${fmt(total.km, 0)} км`, hint: 'по снимкам' },
		{ label: 'Расход', value: `${fmt(total.consumption)} кВт·ч/100`, hint: 'по батарее' },
		{
			label: '100 км стоят',
			value: `${fmt(total.costPer100, 2)} ${cur}`,
			hint: `с КПД ${fmtPercent(efficiency, 0)}`
		},
		{
			label: 'Оценочных',
			value: `${total.estimatedCharges}`,
			hint: total.estimatedCharges ? 'введите кВт·ч' : 'все точные'
		}
	]);
</script>

<section class="grid grid-cols-2 gap-2 sm:grid-cols-4">
	{#each cards as card (card.label)}
		<div class="rounded-sm bg-neutral-800 p-2">
			<div class="text-xs text-neutral-400">{card.label}</div>
			<div class="font-bold">{card.value}</div>
			<div class="text-xs text-neutral-400">{card.hint}</div>
		</div>
	{/each}
</section>

{#if periods.length}
	<section>
		<EChart option={chart} />
	</section>

	<section class="overflow-x-auto">
		<table class="w-full min-w-[34rem] text-sm">
			<thead class="text-xs text-neutral-400">
				<tr>
					<th class="text-start">Месяц</th>
					<th>Зарядок</th>
					<th>кВт·ч</th>
					<th>{cur}</th>
					<th>Ночью</th>
					<th>Экономия</th>
					<th>км</th>
					<th>кВт·ч/100</th>
					<th class="text-end">{cur}/100 км</th>
				</tr>
			</thead>
			<tbody>
				{#each periods as period (period.key)}
					<tr class="border-b border-neutral-700 text-center">
						<td class="py-1 text-start">{monthLabel(period.key)}</td>
						<td
							>{period.charges}{#if period.estimatedCharges}<span class="text-amber-400">*</span
								>{/if}</td
						>
						<td>{fmt(period.gridKwh, 0)}</td>
						<td class="font-bold">{fmt(period.cost, 2)}</td>
						<td>{period.gridKwh ? fmtPercent(period.nightKwh / period.gridKwh, 0) : '—'}</td>
						<td class="text-lime-400">{fmt(period.savings, 2)}</td>
						<td>{fmt(period.km, 0)}</td>
						<td>{fmt(period.consumption)}</td>
						<td class="text-end">{fmt(period.costPer100, 2)}</td>
					</tr>
				{/each}
			</tbody>
		</table>
		<p class="mt-1 text-xs text-neutral-500">
			* есть зарядки с оценочными кВт·ч. «{cur}/100 км» = расход по батарее ÷ КПД × средняя цена
			месяца. Пробег учитывается только между снимками.
		</p>
	</section>
{:else}
	<p class="text-sm text-neutral-400">Статистика появится после первых зарядок и поездок.</p>
{/if}
