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
		legend: { top: 0, itemWidth: 12, itemGap: 8, textStyle: { fontSize: 10 } },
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
		{ label: 'Средняя цена дома', value: `${fmt(total.avgPrice, 4)} ${cur}`, hint: 'за кВт·ч' },
		{ label: 'Экономия ночью', value: `${fmt(total.savings, 2)} ${cur}`, hint: 'против дневного' },
		{
			label: 'Публичные',
			value: `${fmt(total.publicCost, 2)} ${cur}`,
			hint: total.publicCharges
				? `${total.publicCharges} шт · ${fmt(total.publicKwh, 0)} кВт·ч`
				: 'не было'
		},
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

	<section class="flex flex-col gap-2">
		{#each periods as period (period.key)}
			<div class="rounded-md bg-neutral-800 p-3 text-sm">
				<div class="flex items-baseline justify-between">
					<span class="font-bold capitalize">{monthLabel(period.key)}</span>
					<span class="text-lg font-bold"
						>{fmt(period.cost, 2)} <span class="text-xs text-neutral-400">{cur}</span></span
					>
				</div>
				<div class="mt-1 grid grid-cols-3 gap-x-2 gap-y-1 text-xs">
					<span class="text-neutral-400"
						>Зарядок <b class="text-neutral-100">{period.charges}</b
						>{#if period.estimatedCharges}<span class="text-amber-400"> *</span>{/if}</span
					>
					<span class="text-neutral-400"
						>Сеть <b class="text-neutral-100">{fmt(period.gridKwh, 0)} кВт·ч</b></span
					>
					<span class="text-neutral-400"
						>Ночью <b class="text-neutral-100"
							>{period.gridKwh ? fmtPercent(period.nightKwh / period.gridKwh, 0) : '—'}</b
						></span
					>
					<span class="text-neutral-400"
						>Пробег <b class="text-neutral-100">{fmt(period.km, 0)} км</b></span
					>
					<span class="text-neutral-400"
						>Расход <b class="text-neutral-100">{fmt(period.consumption)}</b></span
					>
					<span class="text-neutral-400"
						>100 км <b class="text-neutral-100">{fmt(period.costPer100, 2)} {cur}</b></span
					>
				</div>
				<div class="mt-1 text-xs text-lime-400">
					Экономия ночью {fmt(period.savings, 2)}
					{cur}
				</div>
				{#if period.publicCharges}
					<div class="mt-1 text-xs text-sky-300">
						Публичные: {period.publicCharges} · {fmt(period.publicKwh, 1)} кВт·ч · {fmt(
							period.publicCost,
							2
						)}
						{cur}
					</div>
				{/if}
			</div>
		{/each}
		<p class="text-xs text-neutral-500">
			* есть зарядки с оценочными кВт·ч. Расход — кВт·ч/100 км по батарее; «100 км» = расход ÷ КПД ×
			средняя цена месяца. Пробег учитывается только между снимками.
		</p>
	</section>
{:else}
	<p class="text-sm text-neutral-400">Статистика появится после первых зарядок и поездок.</p>
{/if}
