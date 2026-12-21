<script lang="ts">
	import {
		analyticsSettings,
		analyticsState,
		deleteSession,
		saveSession
	} from '$lib/analytics/analytics.store.svelte';
	import {
		fmt,
		fmtDateTime,
		fmtDuration,
		fmtPercent,
		fmtSigned,
		toDateTimeLocal
	} from '$lib/analytics/format';
	import {
		analyzeCharging,
		analyzeTrip,
		costPer100Km,
		sessionStartAt,
		type TestSession
	} from '$lib/analytics/sessions';
	import Button from '$lib/components/button.svelte';
	import { i18n } from '$lib/i18n/i18n';

	type Props = {
		session: TestSession;
		/** Active session: results are computed against this live snapshot and nothing is editable. */
		live?: boolean;
	};

	let { session, live = false }: Props = $props();

	const tariff = $derived(analyticsSettings.tariff);
	const nominal = $derived(analyticsSettings.nominalCapacityKwh);
	const cur = $derived(tariff.currency);

	const charging = $derived(
		session.kind === 'charging' ? analyzeCharging(session, tariff, nominal) : undefined
	);
	const trip = $derived(session.kind === 'trip' ? analyzeTrip(session, nominal) : undefined);

	/** Efficiency for cost/100 km: last finished charging test, otherwise the default. */
	const referenceEfficiency = $derived.by(() => {
		for (const other of analyticsState.sessions) {
			if (other.kind !== 'charging' || !other.end) continue;
			const result = analyzeCharging(other, tariff, nominal);
			if (result.done && result.efficiency && !result.warnings.includes('implausibleEfficiency'))
				return result.efficiency;
		}
		return analyticsSettings.defaultChargingEfficiency;
	});

	const warnings = $derived(charging?.warnings ?? trip?.warnings ?? []);

	const update = (patch: Partial<TestSession>) => saveSession(session, patch);

	const parseNumber = (event: Event) => {
		const value = parseFloat((event.target as HTMLInputElement).value.replace(',', '.'));
		return Number.isFinite(value) ? value : undefined;
	};

	const remove = () => {
		if (confirm(i18n.t('analytics.confirmDelete'))) deleteSession(session.id);
	};
</script>

{#snippet row(label: string, value: string, hint?: string)}
	<div
		class="flex items-baseline justify-between gap-2 border-b border-neutral-700 py-1 last:border-none"
	>
		<span class="text-neutral-400">{label}</span>
		<span class="text-end font-bold"
			>{value}{#if hint}<span class="block text-xs font-normal text-neutral-400">{hint}</span
				>{/if}</span
		>
	</div>
{/snippet}

<article class="rounded-sm border-2 border-neutral-700 bg-neutral-800 p-3 text-sm">
	<header class="mb-2 flex items-start justify-between gap-2">
		<div>
			<div class="flex items-center gap-2 font-bold text-neutral-100">
				<span
					class={session.kind === 'charging'
						? 'icon-[mdi--ev-plug-type2] text-lime-400'
						: 'icon-[mdi--car] text-sky-400'}
				></span>
				{session.kind === 'charging' ? i18n.t('analytics.charging') : i18n.t('analytics.trip')}
				{#if live}<span class="rounded-xs bg-lime-700 px-1 text-xs"
						>{i18n.t('analytics.liveSoFar')}</span
					>{/if}
			</div>
			<div class="text-xs text-neutral-400">
				{fmtDateTime(sessionStartAt(session), i18n.resolvedLanguage)}
				{#if session.end && !live}→ {fmtDateTime(session.end.createdAt, i18n.resolvedLanguage)}{/if}
			</div>
		</div>
		{#if !live}
			<Button
				variant="tertiary"
				size="compact"
				aria-label={i18n.t('analytics.delete')}
				onclick={remove}
			>
				<span class="icon-[mdi--delete-outline]"></span>
			</Button>
		{/if}
	</header>

	{#if charging?.done}
		{@render row(i18n.t('analytics.duration'), fmtDuration(charging.durationMs))}
		{@render row(
			i18n.t('analytics.socChange'),
			`${fmtSigned(charging.socBmsDelta)} / ${fmtSigned(charging.socDisplayDelta, 0)} %`
		)}
		{@render row(
			i18n.t('analytics.batteryIn'),
			`${fmt(charging.batteryKwh)} ${i18n.t('charges.unit.kwh')}`,
			`${fmt(charging.netAh)} ${i18n.t('charges.unit.ah')}`
		)}
		{@render row(
			i18n.t('analytics.capacityBms'),
			`${fmt(charging.capacityBms)} ${i18n.t('charges.unit.kwh')}`,
			`${fmtPercent(charging.capacityToNominal)} ${i18n.t('analytics.ofNominal')} ${nominal} ${i18n.t('charges.unit.kwh')}`
		)}
		{@render row(
			i18n.t('analytics.capacityDisplay'),
			`${fmt(charging.capacityDisplay)} ${i18n.t('charges.unit.kwh')}`
		)}

		{#if !live}
			<div class="my-2 grid grid-cols-2 gap-2">
				<label class="flex flex-col text-xs text-neutral-400">
					{i18n.t('analytics.gridKwhStartLabel')}
					<input
						type="number"
						step="0.01"
						inputmode="decimal"
						class="mt-1 bg-neutral-700 p-1 text-base text-neutral-100"
						value={session.gridKwhStart ?? ''}
						onchange={(event) => update({ gridKwhStart: parseNumber(event) })}
					/>
				</label>
				<label class="flex flex-col text-xs text-neutral-400">
					{i18n.t('analytics.gridKwhEndLabel')}
					<input
						type="number"
						step="0.01"
						inputmode="decimal"
						class="mt-1 bg-neutral-700 p-1 text-base text-neutral-100"
						value={session.gridKwhEnd ?? ''}
						onchange={(event) => update({ gridKwhEnd: parseNumber(event) })}
					/>
				</label>
				<label class="col-span-2 flex flex-col text-xs text-neutral-400">
					{i18n.t('analytics.chargeEndedAt')}
					<input
						type="datetime-local"
						class="mt-1 bg-neutral-700 p-1 text-base text-neutral-100"
						value={toDateTimeLocal(session.chargeEndedAt ?? session.end!.createdAt)}
						onchange={(event) => {
							const value = (event.target as HTMLInputElement).value;
							update({ chargeEndedAt: value ? new Date(value).getTime() : undefined });
						}}
					/>
				</label>
				<label class="col-span-2 flex flex-col text-xs text-neutral-400">
					<span class="flex justify-between">
						<span
							>{i18n.t('analytics.nightShare')}:
							<b class="text-neutral-100">{fmtPercent(charging.nightShare, 0)}</b></span
						>
						<button class="underline" onclick={() => update({ nightShareOverride: undefined })}
							>{i18n.t('analytics.nightShareAuto', {
								value: fmtPercent(charging.autoNightShare, 0)
							})}</button
						>
					</span>
					<input
						type="range"
						min="0"
						max="100"
						step="1"
						value={Math.round(charging.nightShare * 100)}
						onchange={(event) =>
							update({
								nightShareOverride: Number((event.target as HTMLInputElement).value) / 100
							})}
					/>
				</label>
			</div>
		{/if}

		{@render row(
			i18n.t('analytics.gridEnergy'),
			`${fmt(charging.gridKwh, 2)} ${i18n.t('charges.unit.kwh')}`
		)}
		{@render row(i18n.t('analytics.efficiency'), fmtPercent(charging.efficiency))}
		{@render row(
			i18n.t('analytics.losses'),
			`${fmt(charging.lossesKwh, 2)} ${i18n.t('charges.unit.kwh')}`
		)}
		{#if charging.cost}
			{@render row(
				i18n.t('analytics.cost'),
				`${fmt(charging.cost.total, 2)} ${cur}`,
				i18n.t('analytics.dayNight', {
					day: fmt(charging.cost.dayKwh, 2),
					night: fmt(charging.cost.nightKwh, 2)
				})
			)}
			{@render row(i18n.t('analytics.pricePerKwh'), `${fmt(charging.cost.pricePerKwh, 4)} ${cur}`)}
		{/if}
		{@render row(
			i18n.t('analytics.cellsStartEnd'),
			`${charging.cellsStart?.spreadMv ?? '—'} / ${charging.cellsEnd?.spreadMv ?? '—'} ${i18n.t('charges.unit.mv')}`,
			charging.cellsEnd ? i18n.t('analytics.minCell', { no: charging.cellsEnd.min.no }) : undefined
		)}
		{#if charging.sessionsDelta !== undefined}
			{@render row(i18n.t('analytics.acSessions'), fmtSigned(charging.sessionsDelta, 0))}
		{/if}
	{:else if trip?.done}
		{@render row(i18n.t('analytics.duration'), fmtDuration(trip.durationMs))}
		{@render row(
			i18n.t('analytics.distance'),
			`${fmt(trip.distanceKm, 0)} ${i18n.t('charges.unit.km')}`
		)}
		{@render row(
			i18n.t('analytics.socChange'),
			`${fmtSigned(trip.socBmsDelta)} / ${fmtSigned(trip.socDisplayDelta, 0)} %`
		)}
		{@render row(
			i18n.t('analytics.discharged'),
			`${fmt(trip.discharged)} ${i18n.t('charges.unit.kwh')}`
		)}
		{@render row(
			i18n.t('analytics.regenerated'),
			`${fmt(trip.regenerated)} ${i18n.t('charges.unit.kwh')}`,
			trip.regenShare !== undefined ? fmtPercent(trip.regenShare, 0) : undefined
		)}
		{@render row(
			i18n.t('analytics.netEnergy'),
			`${fmt(trip.netKwh)} ${i18n.t('charges.unit.kwh')}`
		)}
		{@render row(
			i18n.t('analytics.consumption'),
			`${fmt(trip.consumption)} ${i18n.t('trips.kwh100km')}`
		)}
		{#if trip.consumption !== undefined}
			{@render row(
				i18n.t('analytics.costPer100', { eff: fmtPercent(referenceEfficiency, 0) }),
				`${fmt(costPer100Km(trip.consumption, referenceEfficiency, tariff.nightPrice), 2)} – ${fmt(costPer100Km(trip.consumption, referenceEfficiency, tariff.dayPrice), 2)} ${cur}`,
				`${i18n.t('analytics.nightRate')} – ${i18n.t('analytics.dayRate')}`
			)}
		{/if}
		{@render row(
			i18n.t('analytics.capacityBms'),
			`${fmt(trip.capacityBms)} ${i18n.t('charges.unit.kwh')}`
		)}
	{/if}

	{#if !live}
		{#each warnings as warning (warning)}
			<div class="mt-2 flex items-start gap-2 text-xs text-amber-400">
				<span class="icon-[mdi--alert-outline] shrink-0 text-base"></span>
				{i18n.t(`analytics.warn_${warning}`)}
			</div>
		{/each}
	{/if}
</article>
