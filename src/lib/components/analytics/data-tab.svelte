<script lang="ts">
	import {
		analyticsMeta,
		analyticsSettings,
		analyticsState,
		deleteSnapshot,
		exportBackup,
		importBackup,
		markBackedUp,
		saveAnalyticsSettings
	} from '$lib/analytics/analytics.store.svelte';
	import { fmt, fmtDateTime, fmtDuration, PARAM_METAS } from '$lib/analytics/format';
	import {
		getValue,
		snapshotsToCsv,
		snapshotToExportJson,
		type Snapshot
	} from '$lib/analytics/snapshot';
	import {
		checkToken,
		normalizeGistId,
		normalizeToken,
		pullFromGist,
		pushToGist,
		queueGistSync,
		syncState,
		tokenFormatProblem
	} from '$lib/analytics/sync.svelte';
	import Button from '$lib/components/button.svelte';
	import { downloadJsonFile, downloadTextFile, fileTimestamp } from '$lib/utils/file.utils';
	import { wallboxState } from '$lib/analytics/wallbox.svelte';
	import RepositorySyncPanel from './repository-sync-panel.svelte';
	import { flash, runAction } from './toast.svelte';

	const KIND_LABELS: Record<Snapshot['kind'], string> = {
		manual: 'вручную',
		auto: 'авто',
		chargingStart: 'зарядка: до',
		chargingEnd: 'зарядка: после',
		tripStart: 'поездка: до',
		tripEnd: 'поездка: после'
	};

	let showAll = $state(false);
	const visibleSnapshots = $derived(
		showAll ? analyticsState.snapshots : analyticsState.snapshots.slice(0, 30)
	);

	const sinceBackup = $derived(
		analyticsMeta.lastBackupAt ? Date.now() - analyticsMeta.lastBackupAt : undefined
	);
	const approxSizeKb = $derived(Math.round(JSON.stringify(analyticsState.snapshots).length / 1024));

	const onBackup = () =>
		runAction(async () => {
			downloadJsonFile(await exportBackup(), `niro_spy_backup_${fileTimestamp()}.json`);
			markBackedUp();
		});

	let fileInput: HTMLInputElement;
	const onImport = async (event: Event) => {
		const files = [...((event.currentTarget as HTMLInputElement).files ?? [])];
		if (!files.length) return;
		await runAction(async () => {
			let snapshots = 0;
			let sessions = 0;
			for (const file of files) {
				const result = await importBackup(JSON.parse(await file.text()));
				snapshots += result.snapshots;
				sessions += result.sessions;
			}
			flash(`Импортировано: снимков ${snapshots}, зарядок/тестов ${sessions}`);
		});
		fileInput.value = '';
	};

	const saveSettings = () => {
		saveAnalyticsSettings();
		queueGistSync();
	};

	let showToken = $state(false);
	let tokenCheck = $state<{ ok: boolean; text: string } | undefined>(undefined);
	const tokenProblem = $derived(tokenFormatProblem(analyticsSettings.gistToken));
	const tokenLength = $derived(normalizeToken(analyticsSettings.gistToken).length);

	const onTokenInput = (event: Event) => {
		analyticsSettings.gistToken = normalizeToken((event.currentTarget as HTMLInputElement).value);
		tokenCheck = undefined;
		saveSettings();
	};

	const onGistIdChange = () => {
		analyticsSettings.gistId = normalizeGistId(analyticsSettings.gistId);
		saveSettings();
	};

	const onCheckToken = async () => {
		try {
			const { login, hasGistScope, fineGrained } = await checkToken();
			tokenCheck = hasGistScope
				? { ok: true, text: `Токен рабочий: аккаунт ${login}, право gist есть.` }
				: fineGrained
					? {
							ok: false,
							text: `Токен аккаунта ${login}, но это fine-grained github_pat_: gist он может только читать. Создайте classic-токен ghp_ по ссылке в «Как настроить».`
						}
					: { ok: false, text: `Токен аккаунта ${login}, но без права gist — создайте новый.` };
		} catch (error) {
			tokenCheck = { ok: false, text: error instanceof Error ? error.message : String(error) };
		}
	};

	const onPush = () => {
		if (
			!analyticsSettings.gistId &&
			!confirm(
				'ID gist не указан — будет создан новый gist. Если gist уже есть, отмените и вставьте его ID. Создать новый?'
			)
		)
			return;
		runAction(pushToGist, 'Отправлено в gist');
	};
</script>

<section class="rounded-sm border-2 border-neutral-700 bg-neutral-800 p-3 text-sm">
	<div class="font-bold">Хранилище</div>
	<div class="text-xs text-neutral-400">
		{analyticsState.snapshots.length} снимков (~{approxSizeKb} КБ) · {analyticsState.sessions
			.length} зарядок/тестов. Данные лежат только в этом браузере на телефоне.
		{#if analyticsState.persistent}
			<span class="text-lime-400">Браузер не будет удалять их сам.</span>
		{:else}
			<span class="text-amber-400"
				>Браузер может очистить их при нехватке места — делайте копию.</span
			>
		{/if}
	</div>
	<div class="mt-1 text-xs">
		{#if sinceBackup === undefined}
			<span class="text-amber-400">Резервной копии ещё не было.</span>
		{:else}
			Последняя копия: {fmtDuration(sinceBackup)} назад.
		{/if}
	</div>
	<div class="mt-2 flex flex-wrap gap-2">
		<Button variant="tertiary" size="compact" onclick={onBackup}>
			<span class="icon-[mdi--database-export-outline]"></span>Резервная копия (JSON)
		</Button>
		<Button variant="tertiary" size="compact" onclick={() => fileInput.click()}>
			<span class="icon-[mdi--database-import-outline]"></span>Импорт (копия или снимки JSON)
		</Button>
		<Button
			variant="tertiary"
			size="compact"
			disabled={!analyticsState.snapshots.length}
			onclick={() =>
				downloadTextFile(
					snapshotsToCsv([...analyticsState.snapshots].reverse(), PARAM_METAS),
					`niro_spy_snapshots_${fileTimestamp()}.csv`,
					'text/csv'
				)}
		>
			<span class="icon-[mdi--file-delimited-outline]"></span>Все снимки (CSV)
		</Button>
		<input
			bind:this={fileInput}
			type="file"
			multiple
			accept="application/json,.json"
			class="hidden"
			onchange={onImport}
		/>
	</div>
</section>

<section class="rounded-sm border-2 border-neutral-700 bg-neutral-800 p-3 text-sm">
	<div class="font-bold">Автосинхронизация в GitHub Gist</div>
	<p class="text-xs text-neutral-400">
		Копия всей истории в секретном gist (не виден в профиле и поиске, открыть можно только по
		ссылке): не потеряется при очистке браузера, и можно открыть на другом устройстве.
	</p>
	<details class="mt-1" open={!analyticsSettings.gistToken}>
		<summary class="cursor-pointer text-xs text-neutral-400">Как настроить</summary>
		<ol class="mt-1 list-decimal pl-4 text-xs text-neutral-300">
			<li>
				<a
					class="text-sky-400 underline"
					href="https://github.com/settings/tokens/new?scopes=gist&description=Niro%20Spy"
					target="_blank"
					rel="noopener noreferrer">Создать токен на GitHub</a
				>
				— право <b>gist</b> уже отмечено, больше ничего не выбирайте → Generate token → скопировать.
			</li>
			<li>
				Вставить токен ниже. Если gist уже есть (например, с другого устройства) — вставить его ID.
			</li>
			<li>
				Нажать «Загрузить из gist» (или просто подключиться к машине — при первой отправке
				приложение само сначала заберёт то, что уже лежит в gist).
			</li>
		</ol>
		<p class="mt-1 text-xs text-neutral-500">
			Токен хранится только в этом браузере и не попадает в резервные копии. Отозвать его можно в
			любой момент на той же странице GitHub.
		</p>
	</details>
	<div class="mt-2 grid grid-cols-1 gap-2 text-xs text-neutral-400">
		<label class="flex flex-col">
			Токен (scope: gist)
			<span class="mt-1 flex gap-1">
				<input
					type={showToken ? 'text' : 'password'}
					autocomplete="off"
					autocapitalize="off"
					spellcheck="false"
					class="w-full bg-neutral-700 p-1 font-mono text-base text-neutral-100"
					value={analyticsSettings.gistToken}
					oninput={onTokenInput}
				/>
				<button
					class="rounded-sm bg-neutral-600 px-2 text-neutral-100"
					aria-label={showToken ? 'Скрыть токен' : 'Показать токен'}
					onclick={(event) => {
						event.preventDefault();
						showToken = !showToken;
					}}
				>
					<span class={showToken ? 'icon-[mdi--eye-off-outline]' : 'icon-[mdi--eye-outline]'}
					></span>
				</button>
			</span>
			{#if tokenLength}
				{#if tokenProblem}
					<span class="mt-1 text-amber-400">{tokenProblem}</span>
				{:else}
					<span class="mt-1 text-lime-400">Формат верный ({tokenLength} символов).</span>
				{/if}
			{/if}
		</label>
		{#if tokenLength && !tokenProblem}
			<div>
				<Button variant="tertiary" size="compact" disabled={syncState.busy} onclick={onCheckToken}>
					<span class="icon-[mdi--shield-check-outline]"></span>Проверить токен
				</Button>
				{#if tokenCheck}
					<span class={['ms-2', tokenCheck.ok ? 'text-lime-400' : 'text-amber-400']}
						>{tokenCheck.text}</span
					>
				{/if}
			</div>
		{/if}
		<label class="flex flex-col">
			ID gist или ссылка на него (на новом устройстве вставьте существующий; пусто — создастся
			новый)
			<input
				type="text"
				autocomplete="off"
				autocapitalize="off"
				spellcheck="false"
				class="mt-1 bg-neutral-700 p-1 font-mono text-base text-neutral-100"
				bind:value={analyticsSettings.gistId}
				onchange={onGistIdChange}
			/>
		</label>
		<label class="flex items-center gap-2">
			<input
				type="checkbox"
				class="h-4 w-4"
				bind:checked={analyticsSettings.gistAutoSync}
				onchange={saveSettings}
			/>
			Синхронизировать автоматически, пока приложение открыто. Для нового Gist сначала нажмите «Отправить
			сейчас».
		</label>
	</div>
	<div class="mt-2 flex flex-wrap gap-2">
		<Button
			variant="secondary"
			size="compact"
			disabled={syncState.busy || !analyticsSettings.gistToken || Boolean(tokenProblem)}
			onclick={onPush}
		>
			<span class="icon-[mdi--cloud-upload-outline]"></span>Отправить сейчас
		</Button>
		<Button
			variant="tertiary"
			size="compact"
			disabled={syncState.busy ||
				!analyticsSettings.gistToken ||
				Boolean(tokenProblem) ||
				!analyticsSettings.gistId}
			onclick={() => runAction(pullFromGist, 'Загружено из gist')}
		>
			<span class="icon-[mdi--cloud-download-outline]"></span>Загрузить из gist
		</Button>
	</div>
	<div class="mt-1 text-xs text-neutral-400">
		{#if analyticsMeta.lastSyncAt}Последняя синхронизация: {fmtDateTime(
				analyticsMeta.lastSyncAt
			)}.{/if}
		{#if syncState.dirty && analyticsSettings.gistToken}Есть неотправленные изменения.{/if}
		{#if analyticsMeta.lastSyncError}<span class="block text-amber-400"
				>{analyticsMeta.lastSyncError}</span
			>{/if}
	</div>
</section>

<section class="rounded-sm border-2 border-neutral-700 bg-neutral-800 p-3 text-sm">
	<div class="font-bold">Домашняя станция (через Home Assistant)</div>
	{#if wallboxState.receivedAt}
		<p class="text-xs text-neutral-400">
			Сессий: {wallboxState.sessions.length}, получено из Gist {fmtDuration(
				Date.now() - wallboxState.receivedAt
			)} назад. Реальные кВт·ч и деление день/ночь подставляются в зарядки сами.
		</p>
	{:else}
		<p class="text-xs text-neutral-400">
			Данных станции пока нет. В дополнении Niro Spy в Home Assistant укажите <b>gist_id</b> и
			<b>gist_token</b> — тот же Gist и токен, что выше. Приложение заберёт сессии при следующей синхронизации.
		</p>
	{/if}
</section>

<RepositorySyncPanel />

<details>
	<summary class="cursor-pointer font-bold text-neutral-400">
		Снимки ({analyticsState.snapshots.length})
	</summary>
	{#each visibleSnapshots as snapshot (snapshot.id)}
		<div class="flex items-center justify-between gap-2 border-b border-neutral-700 py-1 text-sm">
			<div>
				<div>{fmtDateTime(snapshot.createdAt)}</div>
				<div class="text-xs text-neutral-400">
					{KIND_LABELS[snapshot.kind]}{snapshot.reason ? ` (${snapshot.reason})` : ''} · SOC
					{fmt(getValue(snapshot, 'socBms'))} % · {fmt(getValue(snapshot, 'odometerKm'), 0)} км ·
					{Object.keys(snapshot.params).length} парам.
				</div>
			</div>
			<div class="flex gap-1">
				<Button
					variant="tertiary"
					size="compact"
					aria-label="Скачать JSON"
					onclick={() =>
						downloadJsonFile(
							snapshotToExportJson(snapshot, PARAM_METAS),
							`niro_spy_snapshot_${fileTimestamp(new Date(snapshot.createdAt))}.json`
						)}
				>
					<span class="icon-[mdi--download]"></span>
				</Button>
				<Button
					variant="tertiary"
					size="compact"
					aria-label="Удалить"
					onclick={() => confirm('Удалить снимок?') && runAction(() => deleteSnapshot(snapshot.id))}
				>
					<span class="icon-[mdi--delete-outline]"></span>
				</Button>
			</div>
		</div>
	{/each}
	{#if !showAll && analyticsState.snapshots.length > 30}
		<Button variant="tertiary" size="compact" onclick={() => (showAll = true)}>
			Показать все ({analyticsState.snapshots.length})
		</Button>
	{/if}
</details>
