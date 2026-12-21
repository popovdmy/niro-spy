<script lang="ts">
	import { analyticsSettings, analyticsState } from '$lib/analytics/analytics.store.svelte';
	import { count, fmt, fmtDateTime, fmtDuration, fmtPercent } from '$lib/analytics/format';
	import { costPer100Km } from '$lib/analytics/sessions';
	import { consumptionByTemperature, type TripEntry } from '$lib/analytics/stats';
	import type { Segment } from '$lib/analytics/timeline';
	import { i18n } from '$lib/i18n/i18n';
	import EChart from './echart.svelte';
	import SessionCard from './session-card.svelte';

	let {
		trips,
		segments,
		efficiency
	}: { trips: TripEntry[]; segments: Segment[]; efficiency: number } = $props();

	const tariff = $derived(analyticsSettings.tariff);
	const cur = $derived(tariff.currency);
	const buckets = $derived(consumptionByTemperature(trips));
	/** Intervals with a trip and a charge that the wallbox data could not split. */
	const mixedCount = $derived(
		segments.filter(
			(segment) =>
				segment.type === 'mixed' &&
				!trips.some((trip) => trip.estimated && trip.segment.start.id === segment.start.id)
		).length
	);
	const recoveredCount = $derived(trips.filter((trip) => trip.estimated).length);
	const tripTests = $derived(
		analyticsState.sessions.filter((session) => session.kind === 'trip' && session.end)
	);

	const totalKm = $derived(trips.reduce((sum, trip) => sum + trip.distanceKm, 0));
	const totalKwh = $derived(trips.reduce((sum, trip) => sum + trip.netKwh, 0));
	const avgConsumption = $derived(totalKm > 0 ? (totalKwh / totalKm) * 100 : undefined);

	const scatter = $derived({
		tooltip: { trigger: 'item' },
		xAxis: { type: 'value', name: '°C', scale: true },
		yAxis: { type: 'value', name: i18n.t('trips.kwh100km'), scale: true },
		series: [
			{
				type: 'scatter',
				symbolSize: (value: number[]) => Math.max(6, Math.min(24, Math.sqrt(value[2]) * 3)),
				data: trips
					.filter((trip) => trip.ambientTemp !== undefined)
					.map((trip) => [
						+trip.ambientTemp!.toFixed(1),
						+trip.consumption.toFixed(1),
						trip.distanceKm
					])
			}
		]
	});
</script>

<section class="grid grid-cols-3 gap-2">
	<div class="rounded-sm bg-neutral-800 p-2">
		<div class="text-xs text-neutral-400">{i18n.t('trips.avgConsumption')}</div>
		<div class="font-bold">{fmt(avgConsumption)} {i18n.t('trips.kwh100')}</div>
	</div>
	<div class="rounded-sm bg-neutral-800 p-2">
		<div class="text-xs text-neutral-400">{i18n.t('trips.per100NightDay')}</div>
		<div class="font-bold">
			{avgConsumption !== undefined
				? `${fmt(costPer100Km(avgConsumption, efficiency, tariff.nightPrice), 2)} / ${fmt(costPer100Km(avgConsumption, efficiency, tariff.dayPrice), 2)}`
				: '—'}
			{cur}
		</div>
		<div class="text-xs text-neutral-400">
			{i18n.t('trips.withEfficiency', { value: fmtPercent(efficiency, 0) })}
		</div>
	</div>
	<div class="rounded-sm bg-neutral-800 p-2">
		<div class="text-xs text-neutral-400">{i18n.t('trips.counted')}</div>
		<div class="font-bold">{fmt(totalKm, 0)} {i18n.t('charges.unit.km')}</div>
		<div class="text-xs text-neutral-400">
			{count('trips', trips.length)}
		</div>
	</div>
</section>

<section>
	<h3 class="mb-2 font-bold text-neutral-400">{i18n.t('trips.consTempTitle')}</h3>
	{#if buckets.length}
		<table class="w-full text-sm">
			<thead class="text-xs text-neutral-400">
				<tr
					><th class="text-start">{i18n.t('trips.thTemperature')}</th><th
						>{i18n.t('trips.thTrips')}</th
					><th>{i18n.t('charges.unit.km')}</th><th class="text-end">{i18n.t('trips.kwh100km')}</th
					></tr
				>
			</thead>
			<tbody>
				{#each buckets as bucket (bucket.label)}
					<tr class="border-b border-neutral-700">
						<td class="py-1">{bucket.label}</td>
						<td class="text-center">{bucket.trips}</td>
						<td class="text-center">{fmt(bucket.km, 0)}</td>
						<td class="text-end font-bold">{fmt(bucket.consumption)}</td>
					</tr>
				{/each}
			</tbody>
		</table>
		{#if trips.filter((trip) => trip.ambientTemp !== undefined).length >= 5}
			<EChart option={scatter} height={220} />
		{:else}
			<p class="mt-1 text-xs text-neutral-500">{i18n.t('trips.chartAfter5')}</p>
		{/if}
	{:else}
		<p class="text-sm text-neutral-400">
			{i18n.t('trips.tempEmpty')}
		</p>
	{/if}
</section>

<section class="flex flex-col gap-1">
	<h3 class="font-bold text-neutral-400">{i18n.t('trips.listTitle')}</h3>
	{#if mixedCount}
		<p class="text-xs text-neutral-400">
			{i18n.t('trips.mixed', { n: mixedCount })}
		</p>
	{/if}
	{#if recoveredCount}
		<p class="text-xs text-neutral-400">
			{i18n.t('trips.recovered')}
		</p>
	{/if}
	{#each trips as trip (trip.segment.start.id)}
		<div class="flex items-center justify-between gap-2 border-b border-neutral-700 py-1 text-sm">
			<div>
				<div>
					{fmtDateTime(trip.segment.start.createdAt)} · {fmtDuration(trip.segment.durationMs)}
				</div>
				<div class="text-xs text-neutral-400">
					{i18n.t('trips.line', {
						km: fmt(trip.distanceKm, 0),
						approx: trip.estimated ? '≈' : '',
						kwh: fmt(trip.netKwh),
						regen: fmt(trip.regenKwh)
					})}
					{#if trip.ambientTemp !== undefined}· {fmt(trip.ambientTemp, 0)} °C{/if}
				</div>
			</div>
			<div class="text-end font-bold">
				{trip.estimated ? '≈' : ''}{fmt(trip.consumption)}<span
					class="block text-xs font-normal text-neutral-400"
					>{trip.estimated ? i18n.t('trips.estimateWithCharge') : i18n.t('trips.kwh100')}</span
				>
			</div>
		</div>
	{:else}
		<p class="text-sm text-neutral-400">{i18n.t('trips.empty')}</p>
	{/each}
</section>

{#if tripTests.length}
	<section class="flex flex-col gap-2">
		<h3 class="font-bold text-neutral-400">{i18n.t('trips.tests')}</h3>
		{#each tripTests as session (session.id)}
			<SessionCard {session} />
		{/each}
	</section>
{/if}
