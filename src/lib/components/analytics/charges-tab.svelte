<script lang="ts">
	import { analyticsSettings, saveSession } from '$lib/analytics/analytics.store.svelte';
	import { fmt, fmtPercent, plural, toDateTimeLocal } from '$lib/analytics/format';
	import { createId } from '$lib/analytics/snapshot';
	import { chargingCost, nightShareOfInterval } from '$lib/analytics/tariff';
	import { monthKey, type ChargeEntry, type PeriodStats } from '$lib/analytics/stats';
	import Button from '$lib/components/button.svelte';
	import ChargeCard from './charge-card.svelte';
	import { runAction } from './toast.svelte';

	let { entries, month }: { entries: ChargeEntry[]; month?: PeriodStats } = $props();

	const cur = $derived(analyticsSettings.tariff.currency);
	const detectedCount = $derived(entries.filter((entry) => entry.source === 'detected').length);

	/* Manual entry form */
	const now = Date.now();
	let formOpen = $state(false);
	let startedAt = $state(toDateTimeLocal(now - 10 * 3.6e6));
	let endedAt = $state(toDateTimeLocal(now));
	let gridKwh = $state<number | undefined>(undefined);
	let socStart = $state<number | undefined>(undefined);
	let socEnd = $state<number | undefined>(undefined);
	let odometer = $state<number | undefined>(undefined);

	const preview = $derived.by(() => {
		const start = new Date(startedAt).getTime();
		const end = new Date(endedAt).getTime();
		if (gridKwh === undefined || !Number.isFinite(gridKwh) || gridKwh <= 0 || !(end > start))
			return undefined;
		const share = nightShareOfInterval(start, end, analyticsSettings.tariff);
		return { share, ...chargingCost(gridKwh, share, analyticsSettings.tariff) };
	});

	const saveManual = () =>
		runAction(async () => {
			const start = new Date(startedAt).getTime();
			const end = new Date(endedAt).getTime();
			if (gridKwh === undefined || !Number.isFinite(gridKwh) || gridKwh <= 0 || !(end > start))
				throw new Error('Укажите кВт·ч и время окончания позже начала');
			await saveSession({
				id: createId(),
				kind: 'charging',
				source: 'manual',
				startedAt: start,
				endedAt: end,
				gridKwh,
				socStart,
				socEnd,
				odometer
			});
			gridKwh = socStart = socEnd = odometer = undefined;
			formOpen = false;
		}, 'Зарядка добавлена');

	const currentMonth = monthKey(Date.now());
</script>

{#if month && month.key === currentMonth}
	<section class="grid grid-cols-2 gap-2 sm:grid-cols-4">
		<div class="rounded-sm bg-neutral-800 p-2">
			<div class="text-xs text-neutral-400">Этот месяц</div>
			<div class="font-bold">{fmt(month.cost, 2)} {cur}</div>
			<div class="text-xs text-neutral-400">
				{plural(month.charges, ['зарядка', 'зарядки', 'зарядок'])}
			</div>
		</div>
		<div class="rounded-sm bg-neutral-800 p-2">
			<div class="text-xs text-neutral-400">Из сети</div>
			<div class="font-bold">{fmt(month.gridKwh, 1)} кВт·ч</div>
			<div class="text-xs text-neutral-400">
				ночью {fmtPercent(month.nightKwh / month.gridKwh, 0)}
			</div>
		</div>
		<div class="rounded-sm bg-neutral-800 p-2">
			<div class="text-xs text-neutral-400">Средняя цена</div>
			<div class="font-bold">{fmt(month.avgPrice, 4)} {cur}</div>
			<div class="text-xs text-neutral-400">за кВт·ч</div>
		</div>
		<div class="rounded-sm bg-neutral-800 p-2">
			<div class="text-xs text-neutral-400">Экономия ночью</div>
			<div class="font-bold text-lime-400">{fmt(month.savings, 2)} {cur}</div>
			<div class="text-xs text-neutral-400">против дневного тарифа</div>
		</div>
	</section>
{/if}

<section>
	{#if !formOpen}
		<Button variant="secondary" onclick={() => (formOpen = true)}>
			<span class="icon-[mdi--plus]"></span>Добавить зарядку вручную (без OBD)
		</Button>
	{:else}
		<div
			class="flex flex-col gap-2 rounded-sm border-2 border-neutral-700 bg-neutral-800 p-3 text-sm"
		>
			<b>Зарядка без подключения сканера</b>
			<div class="grid grid-cols-2 gap-2 text-xs text-neutral-400">
				<label class="flex flex-col">
					Начало
					<input
						type="datetime-local"
						class="mt-1 bg-neutral-700 p-1 text-base text-neutral-100"
						bind:value={startedAt}
					/>
				</label>
				<label class="flex flex-col">
					Конец
					<input
						type="datetime-local"
						class="mt-1 bg-neutral-700 p-1 text-base text-neutral-100"
						bind:value={endedAt}
					/>
				</label>
				<label class="col-span-2 flex flex-col">
					кВт·ч по зарядному устройству *
					<input
						type="number"
						min="0.01"
						step="0.01"
						inputmode="decimal"
						class="mt-1 bg-neutral-700 p-1 text-base text-neutral-100"
						bind:value={gridKwh}
					/>
				</label>
				<label class="flex flex-col">
					SOC до, %
					<input
						type="number"
						inputmode="numeric"
						class="mt-1 bg-neutral-700 p-1 text-base text-neutral-100"
						bind:value={socStart}
					/>
				</label>
				<label class="flex flex-col">
					SOC после, %
					<input
						type="number"
						inputmode="numeric"
						class="mt-1 bg-neutral-700 p-1 text-base text-neutral-100"
						bind:value={socEnd}
					/>
				</label>
				<label class="col-span-2 flex flex-col">
					Пробег, км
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
					≈ <b>{fmt(preview.total, 2)} {cur}</b> · ночью {fmtPercent(preview.share, 0)} ·
					{fmt(preview.pricePerKwh, 4)}
					{cur}/кВт·ч (по времени, мощность считается постоянной)
				</div>
			{/if}
			<div class="flex gap-2">
				<Button variant="primary" onclick={saveManual}>Сохранить</Button>
				<Button variant="tertiary" onclick={() => (formOpen = false)}>Отмена</Button>
			</div>
		</div>
	{/if}
</section>

<section class="flex flex-col gap-2">
	<h3 class="font-bold text-neutral-400">Зарядки ({entries.length})</h3>
	{#if detectedCount}
		<p class="text-xs text-amber-400">
			Найдено по автоснимкам: {detectedCount}. Для расчёта расхода из сети можно ввести кВт·ч из
			Rheidon+. Моменты начала и конца уточняются по показаниям зарядного устройства.
		</p>
	{/if}
	{#if !entries.length}
		<p class="text-sm text-neutral-400">
			Зарядок пока нет. Оставьте Niro Spy открытым с подключённым OBD или сделайте снимки до и после
			зарядки. Если между снимками была поездка или несколько зарядок, приложение может не различить
			их. Зарядку можно добавить вручную без OBD.
		</p>
	{/if}
	{#each entries as entry (entry.id)}
		<ChargeCard {entry} />
	{/each}
</section>
