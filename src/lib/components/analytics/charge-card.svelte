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
		toDateTimeLocal
	} from '$lib/analytics/format';
	import { getValue } from '$lib/analytics/snapshot';
	import type { ChargerType, TestSession } from '$lib/analytics/sessions';
	import type { ChargeEntry } from '$lib/analytics/stats';
	import Button from '$lib/components/button.svelte';
	import { i18n } from '$lib/i18n/i18n';
	import EChart from './echart.svelte';
	import KvRow from './kv-row.svelte';
	import { runAction } from './toast.svelte';

	let { entry }: { entry: ChargeEntry } = $props();

	const cur = $derived(analyticsSettings.tariff.currency);

	const kwh = $derived(i18n.t('charges.unit.kwh'));
	const sourceLabel = $derived(
		entry.source === 'detected'
			? entry.gridSource === 'ocpp'
				? i18n.t('charges.source.detectedOcpp')
				: entry.gridEstimated
					? i18n.t('charges.source.detectedEstimate')
					: i18n.t('charges.source.detected')
			: i18n.t(`charges.source.${entry.source}`)
	);

	const WARNINGS = [
		'counterDecreased',
		'smallSocDelta',
		'capacityAboveNominal',
		'implausibleEfficiency'
	];
	const warningText = (warning: string) =>
		WARNINGS.includes(warning) ? i18n.t(`charges.warn.${warning}`) : warning;

	/** Snapshots inside the charge for the curve. */
	const curve = $derived(
		analyticsState.snapshots
			.filter(
				(snapshot) =>
					snapshot.createdAt >= entry.startAt - 1000 &&
					snapshot.createdAt <= entry.endAt + 60_000 &&
					getValue(snapshot, 'socBms') !== undefined
			)
			.sort((a, b) => a.createdAt - b.createdAt)
	);

	const chartOption = $derived({
		legend: { top: 0, itemWidth: 12, itemGap: 8, textStyle: { fontSize: 10 } },
		xAxis: { type: 'time', splitNumber: 4, axisLabel: { hideOverlap: true, fontSize: 10 } },
		yAxis: [
			{ type: 'value', name: i18n.t('charges.unit.kw'), splitLine: { show: false } },
			{ type: 'value', name: '%', min: 0, max: 100 }
		],
		series: [
			{
				name: i18n.t('charges.chart.power'),
				type: 'line',
				showSymbol: false,
				step: 'end',
				data: curve
					.filter((snapshot) => getValue(snapshot, 'batteryPower') !== undefined)
					.map((snapshot) => [
						snapshot.createdAt,
						+Math.max(0, -getValue(snapshot, 'batteryPower')! / 1000).toFixed(2)
					])
			},
			{
				name: 'SOC BMS',
				type: 'line',
				yAxisIndex: 1,
				showSymbol: false,
				data: curve.map((snapshot) => [snapshot.createdAt, getValue(snapshot, 'socBms')])
			},
			{
				name: i18n.t('charges.chart.batteryTemp'),
				type: 'line',
				showSymbol: false,
				data: curve
					.filter((snapshot) => getValue(snapshot, 'batteryMaxTemp') !== undefined)
					.map((snapshot) => [snapshot.createdAt, getValue(snapshot, 'batteryMaxTemp')])
			}
		]
	});

	const session = $derived(entry.session);

	const update = (patch: Partial<TestSession>) =>
		runAction(async () => {
			if (!session) return;
			const updated = { ...$state.snapshot(session), ...patch };
			const start = updated.chargeStartedAt ?? updated.start?.createdAt ?? updated.startedAt;
			const end = updated.chargeEndedAt ?? updated.end?.createdAt ?? updated.endedAt;
			if (start !== undefined && end !== undefined && !(start < end))
				throw new Error(i18n.t('charges.error.endBeforeStart'));
			await saveSession(session, patch);
		});

	const parseNumber = (value: string) => {
		const number = parseFloat(value.replace(',', '.'));
		return Number.isFinite(number) && number >= 0 ? number : undefined;
	};

	let detectedGridKwh = $state<number | undefined>();

	const isPublic = $derived(entry.location === 'public');

	/* Public charge: receipt data. */
	let publicOpen = $state(false);
	$effect(() => {
		if (entry.publicHint) publicOpen = true;
	});
	let publicType = $state<ChargerType>('AC');
	$effect(() => {
		if (entry.chargerType) publicType = entry.chargerType;
	});
	let publicKwh = $state<number | undefined>();
	let publicPrice = $state<number | undefined>();
	let publicTotal = $state<number | undefined>();
	// Editing a saved public charge: start from what is stored.
	$effect(() => {
		if (session?.location !== 'public') return;
		publicKwh ??= session.gridKwh;
		publicPrice ??= session.pricePerKwh;
		publicTotal ??= session.totalCost;
	});

	const savePublic = () =>
		runAction(async () => {
			if (publicTotal === undefined && publicPrice === undefined)
				throw new Error(i18n.t('charges.error.needTotalOrPrice'));
			const fields: Partial<TestSession> = {
				location: 'public',
				chargerType: publicType,
				gridKwh: publicKwh,
				pricePerKwh: publicPrice,
				totalCost: publicTotal
			};
			if (session) await saveSession(session, fields);
			else if (entry.segment)
				await saveSession({
					id: entry.id,
					kind: 'charging',
					source: 'auto',
					start: $state.snapshot(entry.segment.start),
					end: $state.snapshot(entry.segment.end),
					...fields
				});
			publicOpen = false;
		}, i18n.t('charges.toast.publicSaved'));

	const confirmDetected = () =>
		runAction(async () => {
			const gridKwh = detectedGridKwh;
			if (!entry.segment || gridKwh === undefined || !Number.isFinite(gridKwh) || gridKwh <= 0)
				throw new Error(i18n.t('charges.error.gridPositive'));
			await saveSession({
				id: entry.id,
				kind: 'charging',
				source: 'auto',
				start: $state.snapshot(entry.segment.start),
				end: $state.snapshot(entry.segment.end),
				gridKwh
			});
		}, i18n.t('charges.toast.gridSaved'));

	const remove = () => {
		if (session && confirm(i18n.t('charges.confirmDelete'))) deleteSession(session.id);
	};

	const fuelio = $derived.by(() => {
		const date = new Date(entry.endAt);
		return [
			[i18n.t('charges.fuelio.date'), date.toLocaleDateString(i18n.dateLocale)],
			[
				i18n.t('charges.fuelio.time'),
				date.toLocaleTimeString(i18n.dateLocale, { hour: '2-digit', minute: '2-digit' })
			],
			[
				i18n.t('charges.fuelio.odometer'),
				entry.odometer !== undefined ? fmt(entry.odometer, 0) : '—'
			],
			[i18n.t('charges.fuelio.kwh'), fmt(entry.gridKwh, 2)],
			[i18n.t('charges.fuelio.pricePerKwh'), fmt(entry.cost?.pricePerKwh, 4)],
			[i18n.t('charges.fuelio.total'), fmt(entry.cost?.total, 2)],
			[
				i18n.t('charges.fuelio.fullTank'),
				(entry.socEnd ?? 0) >= 100 ? i18n.t('charges.fuelio.yes') : i18n.t('charges.fuelio.no')
			]
		];
	});

	const copyFuelio = () =>
		navigator.clipboard?.writeText(fuelio.map(([key, value]) => `${key}: ${value}`).join('\n'));

	const analysis = $derived(entry.analysis?.done ? entry.analysis : undefined);
</script>

<article class="rounded-sm border-2 border-neutral-700 bg-neutral-800 p-3 text-sm">
	<header class="mb-2 flex items-start justify-between gap-2">
		<div>
			<div class="flex flex-wrap items-center gap-2 font-bold text-neutral-100">
				<span class="icon-[mdi--ev-plug-type2] text-lime-400"></span>
				{i18n.t('charges.title')}
				<span
					class={[
						'rounded-xs px-1 text-xs font-normal',
						entry.gridEstimated ? 'bg-amber-800' : 'bg-neutral-600'
					]}>{sourceLabel}</span
				>
				{#if isPublic}
					<span class="rounded-xs bg-sky-800 px-1 text-xs font-normal"
						>{i18n.t('charges.publicBadge')}{entry.chargerType
							? ` · ${entry.chargerType}`
							: ''}</span
					>
				{/if}
			</div>
			<div class="text-xs text-neutral-400">
				{fmtDateTime(entry.startAt)} → {fmtDateTime(entry.endAt)}
			</div>
		</div>
		{#if session}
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

	{#if entry.ocpp?.connectionLost}
		<p class="mb-2 flex gap-1 text-xs text-amber-300">
			<span class="icon-[mdi--wifi-off] mt-0.5 shrink-0"></span>{i18n.t('charges.connectionLost', {
				kwh: fmt(entry.ocpp.energyKwh, 2)
			})}
		</p>
	{/if}
	{#if entry.source === 'detected' && entry.gridEstimated && !isPublic}
		<div class="mb-3 rounded-sm border border-amber-700/60 bg-amber-950/30 p-2">
			{#if entry.publicHint}
				<p class="mb-2 text-xs text-sky-300">{i18n.t(`charges.publicHint.${entry.publicHint}`)}</p>
			{/if}
			<label class="flex flex-col text-xs text-amber-200" for="grid-{entry.id}">
				{i18n.t('charges.askGrid')}
			</label>
			<div class="mt-1 flex gap-2">
				<input
					id="grid-{entry.id}"
					type="number"
					min="0"
					step="0.01"
					inputmode="decimal"
					placeholder={i18n.t('charges.gridPlaceholder')}
					class="w-full bg-neutral-700 p-2 text-base text-neutral-100"
					bind:value={detectedGridKwh}
				/>
				<Button variant="primary" size="compact" onclick={confirmDetected}
					>{i18n.t('charges.save')}</Button
				>
			</div>
			<p class="mt-1 text-[11px] text-neutral-400">
				{i18n.t('charges.estimateNote')}
			</p>
			{#if !publicOpen}
				<button
					class="mt-2 text-xs font-bold text-sky-400 underline"
					onclick={() => (publicOpen = true)}
				>
					{i18n.t('charges.wasPublic')}
				</button>
			{/if}
		</div>
	{/if}

	{#snippet publicForm()}
		<div class="flex flex-col gap-2 text-xs text-neutral-400">
			<div class="flex gap-1">
				{#each ['AC', 'DC'] as const as type (type)}
					<button
						class={[
							'grow rounded-sm px-2 py-1 font-bold',
							publicType === type ? 'bg-sky-600 text-white' : 'bg-neutral-700 text-neutral-200'
						]}
						onclick={() => (publicType = type)}
						>{type === 'AC' ? 'AC (Type 2)' : i18n.t('charges.dcFast')}</button
					>
				{/each}
			</div>
			<div class="grid grid-cols-3 gap-2">
				<label class="flex flex-col">
					{i18n.t('charges.receiptKwh')}
					<input
						type="number"
						min="0"
						step="0.01"
						inputmode="decimal"
						class="mt-1 bg-neutral-700 p-1 text-base text-neutral-100"
						bind:value={publicKwh}
					/>
				</label>
				<label class="flex flex-col">
					{i18n.t('charges.pricePerKwh')}
					<input
						type="number"
						min="0"
						step="0.001"
						inputmode="decimal"
						class="mt-1 bg-neutral-700 p-1 text-base text-neutral-100"
						bind:value={publicPrice}
					/>
				</label>
				<label class="flex flex-col">
					{i18n.t('charges.totalWithCurrency', { cur })}
					<input
						type="number"
						min="0"
						step="0.01"
						inputmode="decimal"
						class="mt-1 bg-neutral-700 p-1 text-base text-neutral-100"
						bind:value={publicTotal}
					/>
				</label>
			</div>
			<p class="text-[11px]">
				{i18n.t('charges.publicNote')}
			</p>
			<Button variant="primary" size="compact" onclick={savePublic}
				>{i18n.t('charges.saveAsPublic')}</Button
			>
		</div>
	{/snippet}

	{#if publicOpen && !isPublic}
		<div class="mb-3 rounded-sm border border-sky-700/60 bg-sky-950/30 p-2">
			<div class="mb-2 text-xs font-bold text-sky-200">{i18n.t('charges.publicTitle')}</div>
			{@render publicForm()}
		</div>
	{/if}

	<div class="grid grid-cols-3 gap-2">
		<div class="rounded-sm bg-neutral-900/60 p-2">
			<div class="text-[11px] text-neutral-400">{i18n.t('charges.cost')}</div>
			<div class="text-lg leading-tight font-bold">
				{entry.cost ? `${entry.gridEstimated ? '≈' : ''}${fmt(entry.cost.total, 2)}` : '—'}
				<span class="text-xs text-neutral-400">{cur}</span>
			</div>
			<div class="text-[11px] text-neutral-500">
				{entry.cost ? `${fmt(entry.cost.pricePerKwh, 3)} ${cur}/${kwh}` : ''}
			</div>
		</div>
		<div class="rounded-sm bg-neutral-900/60 p-2">
			<div class="text-[11px] text-neutral-400">{i18n.t('charges.fromGrid')}</div>
			<div class="text-lg leading-tight font-bold">
				{entry.gridKwh === undefined
					? '—'
					: `${entry.gridEstimated ? '≈' : ''}${fmt(entry.gridKwh, 1)}`}
				<span class="text-xs text-neutral-400">{kwh}</span>
			</div>
			<div class="text-[11px] text-neutral-500">
				{entry.gridSource ? i18n.t(`charges.grid.${entry.gridSource}`) : ''}{isPublic
					? ''
					: ` · ${i18n.t('charges.atNight', { value: fmtPercent(entry.nightShare, 0) })}`}
			</div>
		</div>
		<div class="rounded-sm bg-neutral-900/60 p-2">
			<div class="text-[11px] text-neutral-400">{i18n.t('charges.charge')}</div>
			<div class="text-lg leading-tight font-bold">
				{entry.socStart !== undefined || entry.socEnd !== undefined
					? `${fmt(entry.socStart, 0)}→${fmt(entry.socEnd, 0)}`
					: '—'}<span class="text-xs text-neutral-400">%</span>
			</div>
			<div class="text-[11px] text-neutral-500">
				{entry.efficiency !== undefined
					? i18n.t('charges.efficiency', { value: fmtPercent(entry.efficiency, 0) })
					: ''}
			</div>
		</div>
	</div>
	{#if entry.bmsChargingAtLastSnapshot}
		<p class="mt-2 text-xs text-amber-400">{i18n.t('charges.stillCharging')}</p>
	{/if}

	{#if curve.length >= 3}
		<div class="mt-2">
			<EChart option={chartOption} height={170} />
		</div>
	{/if}

	<details class="mt-2">
		<summary class="cursor-pointer text-xs text-neutral-400">{i18n.t('charges.details')}</summary>
		<div class="mt-1">
			<KvRow
				label={i18n.t('analytics.duration')}
				value={fmtDuration(entry.endAt - entry.startAt)}
				hint={entry.timeSource === 'wallbox'
					? i18n.t('charges.timeSource.wallbox')
					: entry.timeSource === 'snapshot_window'
						? i18n.t('charges.timeSource.snapshot_window')
						: entry.timeSource === 'bms_transitions_observed'
							? i18n.t('charges.timeSource.bms')
							: i18n.t('charges.timeSource.manual')}
			/>
			<KvRow
				label={entry.gridEstimated
					? i18n.t('charges.fromGridEstimate')
					: i18n.t('charges.fromGridStation')}
				value={entry.gridKwh === undefined
					? i18n.t('charges.noReading')
					: `${fmt(entry.gridKwh, 2)} ${kwh}`}
			/>
			{#if entry.batteryKwh !== undefined}
				<KvRow label={i18n.t('charges.intoBattery')} value="{fmt(entry.batteryKwh, 2)} {kwh}" />
			{/if}
			{#if entry.efficiency !== undefined}
				<KvRow
					label={i18n.t('charges.efficiencyLosses')}
					value="{fmtPercent(entry.efficiency)} / {fmt(analysis?.lossesKwh, 2)} {kwh}"
				/>
			{/if}
			{#if entry.capacity !== undefined}
				<KvRow
					label={i18n.t('charges.capacityEstimate')}
					value="{fmt(entry.capacity)} {kwh}"
					hint={i18n.t('charges.ofNominal', {
						percent: fmtPercent(entry.capacity / analyticsSettings.nominalCapacityKwh),
						nominal: analyticsSettings.nominalCapacityKwh
					})}
				/>
			{/if}
			<KvRow
				label={i18n.t('charges.nightTariff')}
				value={fmtPercent(entry.nightShare, 0)}
				hint={i18n.t(`charges.nightSource.${entry.nightShareSource}`)}
			/>
			{#if entry.cost}
				<KvRow
					label={i18n.t('charges.dayNight')}
					value="{fmt(entry.cost.dayKwh, 1)} / {fmt(entry.cost.nightKwh, 1)} {kwh}"
				/>
			{/if}
			{#if analysis?.cellsEnd}
				<KvRow
					label={i18n.t('analytics.cellsStartEnd')}
					value="{analysis.cellsStart?.spreadMv ?? '—'} / {analysis.cellsEnd.spreadMv} {i18n.t(
						'charges.unit.mv'
					)}"
				/>
			{/if}
		</div>
	</details>
	{#if session}
		<details class="mt-2">
			<summary class="cursor-pointer text-xs text-neutral-400">{i18n.t('charges.edit')}</summary>
			<div class="mt-2 flex gap-1 text-xs">
				<button
					class={[
						'grow rounded-sm px-2 py-1 font-bold',
						!isPublic ? 'bg-neutral-600 text-white' : 'bg-neutral-800 text-neutral-400'
					]}
					onclick={() =>
						isPublic &&
						update({
							location: 'home',
							chargerType: undefined,
							pricePerKwh: undefined,
							totalCost: undefined
						})}>{i18n.t('charges.home')}</button
				>
				<button
					class={[
						'grow rounded-sm px-2 py-1 font-bold',
						isPublic ? 'bg-sky-700 text-white' : 'bg-neutral-800 text-neutral-400'
					]}
					onclick={() => (publicOpen = true)}>{i18n.t('charges.public')}</button
				>
			</div>
			{#if publicOpen || isPublic}
				<div class="mt-2">{@render publicForm()}</div>
			{/if}
			<div class="mt-2 grid grid-cols-2 gap-2 text-xs text-neutral-400">
				{#if session.gridKwhStart !== undefined || session.gridKwhEnd !== undefined}
					<label class="flex flex-col">
						{i18n.t('charges.meterStart')}
						<input
							type="number"
							min="0"
							step="0.01"
							inputmode="decimal"
							class="mt-1 bg-neutral-700 p-1 text-base text-neutral-100"
							value={session.gridKwhStart ?? ''}
							onchange={(e) => update({ gridKwhStart: parseNumber(e.currentTarget.value) })}
						/>
					</label>
					<label class="flex flex-col">
						{i18n.t('charges.meterEnd')}
						<input
							type="number"
							min="0"
							step="0.01"
							inputmode="decimal"
							class="mt-1 bg-neutral-700 p-1 text-base text-neutral-100"
							value={session.gridKwhEnd ?? ''}
							onchange={(e) => update({ gridKwhEnd: parseNumber(e.currentTarget.value) })}
						/>
					</label>
				{:else}
					<label class="col-span-2 flex flex-col">
						{i18n.t('charges.fromGridKwh')}
						<input
							type="number"
							min="0"
							step="0.01"
							inputmode="decimal"
							class="mt-1 bg-neutral-700 p-1 text-base text-neutral-100"
							value={session.gridKwh ?? ''}
							onchange={(e) =>
								update({
									gridKwh: parseNumber(e.currentTarget.value),
									gridKwhEstimated: undefined
								})}
						/>
					</label>
				{/if}
				<label class="col-span-2 flex flex-col">
					{i18n.t('charges.chargerStart')}
					<input
						type="datetime-local"
						class="mt-1 bg-neutral-700 p-1 text-base text-neutral-100"
						value={session.chargeStartedAt === undefined
							? ''
							: toDateTimeLocal(session.chargeStartedAt)}
						onchange={(e) =>
							update({
								chargeStartedAt: e.currentTarget.value
									? new Date(e.currentTarget.value).getTime()
									: undefined
							})}
					/>
				</label>
				<label class="col-span-2 flex flex-col">
					{i18n.t('charges.chargerEnd')}
					<input
						type="datetime-local"
						class="mt-1 bg-neutral-700 p-1 text-base text-neutral-100"
						value={session.chargeEndedAt === undefined
							? ''
							: toDateTimeLocal(session.chargeEndedAt)}
						onchange={(e) =>
							update({
								chargeEndedAt: e.currentTarget.value
									? new Date(e.currentTarget.value).getTime()
									: undefined
							})}
					/>
				</label>
				{#if !isPublic}
					<label class="col-span-2 flex flex-col">
						<span class="flex justify-between">
							<span
								>{i18n.t('charges.nightShare')}
								<b class="text-neutral-100">{fmtPercent(entry.nightShare, 0)}</b></span
							>
							<button class="underline" onclick={() => update({ nightShareOverride: undefined })}>
								{i18n.t('charges.auto', { value: fmtPercent(analysis?.autoNightShare, 0) })}
							</button>
						</span>
						<input
							type="range"
							min="0"
							max="100"
							value={Math.round(entry.nightShare * 100)}
							onchange={(e) => update({ nightShareOverride: Number(e.currentTarget.value) / 100 })}
						/>
					</label>
				{/if}
			</div>
		</details>
	{/if}

	{#if entry.cost}
		<details class="mt-2">
			<summary class="cursor-pointer text-xs text-neutral-400"
				>{i18n.t('charges.forFuelio')}</summary
			>
			<div class="mt-2 grid grid-cols-2 gap-x-4 text-xs">
				{#each fuelio as [key, value] (key)}
					<span class="text-neutral-400">{key}</span><span class="font-bold">{value}</span>
				{/each}
			</div>
			<Button variant="tertiary" size="compact" onclick={copyFuelio}>
				<span class="icon-[mdi--content-copy]"></span>{i18n.t('charges.copy')}
			</Button>
		</details>
	{/if}

	{#each analysis?.warnings ?? [] as warning (warning)}
		<div class="mt-2 flex items-start gap-2 text-xs text-amber-400">
			<span class="icon-[mdi--alert-outline] shrink-0 text-base"></span>
			{warningText(warning)}
		</div>
	{/each}
</article>
