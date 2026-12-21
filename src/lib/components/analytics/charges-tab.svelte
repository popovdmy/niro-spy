<script lang="ts">
	import { analyticsSettings, saveSession } from '$lib/analytics/analytics.store.svelte';
	import { count, fmt, fmtPercent, toDateTimeLocal } from '$lib/analytics/format';
	import { createId } from '$lib/analytics/snapshot';
	import { chargingCost, nightShareOfInterval } from '$lib/analytics/tariff';
	import { monthKey, type ChargeEntry, type PeriodStats } from '$lib/analytics/stats';
	import Button from '$lib/components/button.svelte';
	import { i18n } from '$lib/i18n/i18n';
	import ChargeCard from './charge-card.svelte';
	import { runAction } from './toast.svelte';

	let { entries, month }: { entries: ChargeEntry[]; month?: PeriodStats } = $props();

	const cur = $derived(analyticsSettings.tariff.currency);
	const kwh = $derived(i18n.t('charges.unit.kwh'));
	const detectedCount = $derived(
		entries.filter(
			(entry) => entry.source === 'detected' && entry.gridEstimated && entry.location !== 'public'
		).length
	);

	/* Manual entry form */
	const now = Date.now();
	let formOpen = $state(false);
	let startedAt = $state(toDateTimeLocal(now - 10 * 3.6e6));
	let endedAt = $state(toDateTimeLocal(now));
	let gridKwh = $state<number | undefined>(undefined);
	let socStart = $state<number | undefined>(undefined);
	let socEnd = $state<number | undefined>(undefined);
	let odometer = $state<number | undefined>(undefined);
	let isPublic = $state(false);
	let chargerType = $state<'AC' | 'DC'>('AC');
	let pricePerKwh = $state<number | undefined>(undefined);
	let totalCost = $state<number | undefined>(undefined);

	const preview = $derived.by(() => {
		const start = new Date(startedAt).getTime();
		const end = new Date(endedAt).getTime();
		if (gridKwh === undefined || !Number.isFinite(gridKwh) || gridKwh <= 0 || !(end > start))
			return undefined;
		if (isPublic) {
			const total = totalCost ?? (pricePerKwh !== undefined ? pricePerKwh * gridKwh : undefined);
			return total === undefined
				? undefined
				: { share: 0, total, pricePerKwh: total / gridKwh, public: true };
		}
		const share = nightShareOfInterval(start, end, analyticsSettings.tariff);
		return { share, ...chargingCost(gridKwh, share, analyticsSettings.tariff), public: false };
	});

	const saveManual = () =>
		runAction(async () => {
			const start = new Date(startedAt).getTime();
			const end = new Date(endedAt).getTime();
			if (gridKwh === undefined || !Number.isFinite(gridKwh) || gridKwh <= 0 || !(end > start))
				throw new Error(i18n.t('charges.error.manual'));
			await saveSession({
				id: createId(),
				kind: 'charging',
				source: 'manual',
				startedAt: start,
				endedAt: end,
				gridKwh,
				socStart,
				socEnd,
				odometer,
				...(isPublic ? { location: 'public' as const, chargerType, pricePerKwh, totalCost } : {})
			});
			gridKwh = socStart = socEnd = odometer = pricePerKwh = totalCost = undefined;
			isPublic = false;
			formOpen = false;
		}, i18n.t('charges.toast.added'));

	const currentMonth = monthKey(Date.now());
</script>

{#if month && month.key === currentMonth}
	<section class="grid grid-cols-2 gap-2 sm:grid-cols-4">
		<div class="rounded-sm bg-neutral-800 p-2">
			<div class="text-xs text-neutral-400">{i18n.t('charges.month.total')}</div>
			<div class="font-bold">{fmt(month.cost, 2)} {cur}</div>
			<div class="text-xs text-neutral-400">
				{count('charges', month.charges)}
			</div>
		</div>
		<div class="rounded-sm bg-neutral-800 p-2">
			<div class="text-xs text-neutral-400">{i18n.t('charges.month.homeGrid')}</div>
			<div class="font-bold">{fmt(month.gridKwh, 1)} {kwh}</div>
			<div class="text-xs text-neutral-400">
				{i18n.t('charges.atNight', { value: fmtPercent(month.nightKwh / month.gridKwh, 0) })}
			</div>
		</div>
		<div class="rounded-sm bg-neutral-800 p-2">
			<div class="text-xs text-neutral-400">{i18n.t('charges.month.avgPrice')}</div>
			<div class="font-bold">{fmt(month.avgPrice, 4)} {cur}</div>
			<div class="text-xs text-neutral-400">{i18n.t('charges.month.perKwh')}</div>
		</div>
		<div class="rounded-sm bg-neutral-800 p-2">
			<div class="text-xs text-neutral-400">{i18n.t('charges.month.nightSavings')}</div>
			<div class="font-bold text-lime-400">{fmt(month.savings, 2)} {cur}</div>
			<div class="text-xs text-neutral-400">{i18n.t('charges.month.vsDay')}</div>
		</div>
		{#if month.publicCharges}
			<div class="col-span-2 rounded-sm bg-sky-950/50 p-2 sm:col-span-4">
				<div class="text-xs text-neutral-400">
					{i18n.t('charges.month.public', { n: month.publicCharges, kwh: fmt(month.publicKwh, 1) })}
				</div>
				<div class="font-bold">
					{fmt(month.publicCost, 2)}
					{cur}
					<span class="text-xs font-normal text-neutral-400"
						>· {fmt(month.publicKwh ? month.publicCost / month.publicKwh : undefined, 3)}
						{cur}/{kwh}</span
					>
				</div>
			</div>
		{/if}
	</section>
{/if}

<section>
	{#if !formOpen}
		<Button variant="tertiary" size="compact" onclick={() => (formOpen = true)}>
			<span class="icon-[mdi--plus]"></span>{i18n.t('charges.addManual')}
		</Button>
	{:else}
		<div
			class="flex flex-col gap-2 rounded-sm border-2 border-neutral-700 bg-neutral-800 p-3 text-sm"
		>
			<b>{i18n.t('charges.manualTitle')}</b>
			<div class="flex gap-1 text-xs">
				<button
					class={[
						'grow rounded-sm px-2 py-1 font-bold',
						!isPublic ? 'bg-neutral-600 text-white' : 'bg-neutral-900 text-neutral-400'
					]}
					onclick={() => (isPublic = false)}>{i18n.t('charges.home')}</button
				>
				<button
					class={[
						'grow rounded-sm px-2 py-1 font-bold',
						isPublic ? 'bg-sky-700 text-white' : 'bg-neutral-900 text-neutral-400'
					]}
					onclick={() => (isPublic = true)}>{i18n.t('charges.public')}</button
				>
			</div>
			<div class="grid grid-cols-2 gap-2 text-xs text-neutral-400">
				<label class="flex flex-col">
					{i18n.t('charges.start')}
					<input
						type="datetime-local"
						class="mt-1 bg-neutral-700 p-1 text-base text-neutral-100"
						bind:value={startedAt}
					/>
				</label>
				<label class="flex flex-col">
					{i18n.t('charges.end')}
					<input
						type="datetime-local"
						class="mt-1 bg-neutral-700 p-1 text-base text-neutral-100"
						bind:value={endedAt}
					/>
				</label>
				<label class="col-span-2 flex flex-col">
					{isPublic ? i18n.t('charges.receiptKwhRequired') : i18n.t('charges.chargerKwhRequired')}
					<input
						type="number"
						min="0.01"
						step="0.01"
						inputmode="decimal"
						class="mt-1 bg-neutral-700 p-1 text-base text-neutral-100"
						bind:value={gridKwh}
					/>
				</label>
				{#if isPublic}
					<div class="col-span-2 flex gap-1">
						{#each ['AC', 'DC'] as const as type (type)}
							<button
								class={[
									'grow rounded-sm px-2 py-1 font-bold',
									chargerType === type ? 'bg-sky-600 text-white' : 'bg-neutral-700 text-neutral-200'
								]}
								onclick={() => (chargerType = type)}
								>{type === 'AC' ? 'AC (Type 2)' : i18n.t('charges.dcFast')}</button
							>
						{/each}
					</div>
					<label class="flex flex-col">
						{i18n.t('charges.pricePerKwh')}
						<input
							type="number"
							min="0"
							step="0.001"
							inputmode="decimal"
							class="mt-1 bg-neutral-700 p-1 text-base text-neutral-100"
							bind:value={pricePerKwh}
						/>
					</label>
					<label class="flex flex-col">
						{i18n.t('charges.orTotal', { cur })}
						<input
							type="number"
							min="0"
							step="0.01"
							inputmode="decimal"
							class="mt-1 bg-neutral-700 p-1 text-base text-neutral-100"
							bind:value={totalCost}
						/>
					</label>
				{/if}
				<label class="flex flex-col">
					{i18n.t('charges.socBefore')}
					<input
						type="number"
						inputmode="numeric"
						class="mt-1 bg-neutral-700 p-1 text-base text-neutral-100"
						bind:value={socStart}
					/>
				</label>
				<label class="flex flex-col">
					{i18n.t('charges.socAfter')}
					<input
						type="number"
						inputmode="numeric"
						class="mt-1 bg-neutral-700 p-1 text-base text-neutral-100"
						bind:value={socEnd}
					/>
				</label>
				<label class="col-span-2 flex flex-col">
					{i18n.t('charges.odometerKm')}
					<input
						type="number"
						inputmode="numeric"
						class="mt-1 bg-neutral-700 p-1 text-base text-neutral-100"
						bind:value={odometer}
					/>
				</label>
			</div>
			{#if preview}
				<div class="text-xs text-neutral-300">
					{#if preview.public}
						<b>{fmt(preview.total, 2)} {cur}</b> · {fmt(preview.pricePerKwh, 3)}
						{cur}/{kwh} · {i18n.t('charges.notInHomeStats')}
					{:else}
						≈ <b>{fmt(preview.total, 2)} {cur}</b> ·
						{i18n.t('charges.atNight', { value: fmtPercent(preview.share, 0) })} ·
						{fmt(preview.pricePerKwh, 4)}
						{cur}/{kwh}
						{i18n.t('charges.byTime')}
					{/if}
				</div>
			{/if}
			<div class="flex gap-2">
				<Button variant="primary" onclick={saveManual}>{i18n.t('charges.save')}</Button>
				<Button variant="tertiary" onclick={() => (formOpen = false)}
					>{i18n.t('charges.cancel')}</Button
				>
			</div>
		</div>
	{/if}
</section>

<section class="flex flex-col gap-2">
	<h3 class="font-bold text-neutral-400">{i18n.t('charges.listTitle', { n: entries.length })}</h3>
	{#if detectedCount}
		<p class="text-xs text-amber-400">
			{i18n.t('charges.waiting', { count: detectedCount })}
		</p>
	{/if}
	{#if !entries.length}
		<p class="text-sm text-neutral-400">
			{i18n.t('charges.empty')}
		</p>
	{/if}
	{#each entries as entry (entry.id)}
		<ChargeCard {entry} />
	{/each}
</section>
