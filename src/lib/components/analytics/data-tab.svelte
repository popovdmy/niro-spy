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
	import { i18n } from '$lib/i18n/i18n';

	const kindLabel = (kind: Snapshot['kind']) => i18n.t(`data.kind_${kind}`);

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
			flash(i18n.t('data.imported', { snapshots, sessions }));
		});
		fileInput.value = '';
	};

	const saveSettings = () => {
		saveAnalyticsSettings();
		queueGistSync();
	};

	let showToken = $state(false);
	/** Result of the token check: a locale key + params, so it follows a language switch. */
	let tokenCheck = $state<
		{ ok: boolean; key: string; params?: Record<string, string> } | undefined
	>(undefined);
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
				? { ok: true, key: 'data.tokenOk', params: { login } }
				: fineGrained
					? { ok: false, key: 'data.tokenFineGrained', params: { login } }
					: { ok: false, key: 'data.tokenNoGist', params: { login } };
		} catch (error) {
			tokenCheck = {
				ok: false,
				key: 'data.plain',
				params: { text: error instanceof Error ? error.message : String(error) }
			};
		}
	};

	const onPush = () => {
		if (!analyticsSettings.gistId && !confirm(i18n.t('data.confirmCreateGist'))) return;
		runAction(pushToGist, i18n.t('data.pushed'));
	};
</script>

<section class="rounded-sm border-2 border-neutral-700 bg-neutral-800 p-3 text-sm">
	<div class="font-bold">{i18n.t('data.storage')}</div>
	<div class="text-xs text-neutral-400">
		{i18n.t('data.storageSummary', {
			snapshots: analyticsState.snapshots.length,
			sizeKb: approxSizeKb,
			sessions: analyticsState.sessions.length
		})}
		{#if analyticsState.persistent}
			<span class="text-lime-400">{i18n.t('data.persistent')}</span>
		{:else}
			<span class="text-amber-400">{i18n.t('data.notPersistent')}</span>
		{/if}
	</div>
	<div class="mt-1 text-xs">
		{#if sinceBackup === undefined}
			<span class="text-amber-400">{i18n.t('data.noBackupYet')}</span>
		{:else}
			{i18n.t('data.lastBackup', { ago: fmtDuration(sinceBackup) })}
		{/if}
	</div>
	<div class="mt-2 flex flex-wrap gap-2">
		<Button variant="tertiary" size="compact" onclick={onBackup}>
			<span class="icon-[mdi--database-export-outline]"></span>{i18n.t('analytics.backup')}
		</Button>
		<Button variant="tertiary" size="compact" onclick={() => fileInput.click()}>
			<span class="icon-[mdi--database-import-outline]"></span>{i18n.t('data.import')}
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
			<span class="icon-[mdi--file-delimited-outline]"></span>{i18n.t('analytics.allCsv')}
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
	<div class="font-bold">{i18n.t('data.gistTitle')}</div>
	<p class="text-xs text-neutral-400">
		{i18n.t('data.gistIntro')}
	</p>
	<details class="mt-1" open={!analyticsSettings.gistToken}>
		<summary class="cursor-pointer text-xs text-neutral-400">{i18n.t('data.howTo')}</summary>
		<ol class="mt-1 list-decimal pl-4 text-xs text-neutral-300">
			<li>
				<a
					class="text-sky-400 underline"
					href="https://github.com/settings/tokens/new?scopes=gist&description=Niro%20Spy"
					target="_blank"
					rel="noopener noreferrer">{i18n.t('data.howToCreateToken')}</a
				>
				{i18n.t('data.howToStep1')}
			</li>
			<li>
				{i18n.t('data.howToStep2')}
			</li>
			<li>
				{i18n.t('data.howToStep3')}
			</li>
		</ol>
		<p class="mt-1 text-xs text-neutral-500">
			{i18n.t('data.tokenPrivacy')}
		</p>
	</details>
	<div class="mt-2 grid grid-cols-1 gap-2 text-xs text-neutral-400">
		<label class="flex flex-col">
			{i18n.t('data.tokenLabel')}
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
					aria-label={showToken ? i18n.t('data.hideToken') : i18n.t('data.showToken')}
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
					<span class="mt-1 text-lime-400"
						>{i18n.t('data.tokenFormatOk', { length: tokenLength })}</span
					>
				{/if}
			{/if}
		</label>
		{#if tokenLength && !tokenProblem}
			<div>
				<Button variant="tertiary" size="compact" disabled={syncState.busy} onclick={onCheckToken}>
					<span class="icon-[mdi--shield-check-outline]"></span>{i18n.t('data.checkToken')}
				</Button>
				{#if tokenCheck}
					<span class={['ms-2', tokenCheck.ok ? 'text-lime-400' : 'text-amber-400']}
						>{i18n.t(tokenCheck.key, tokenCheck.params)}</span
					>
				{/if}
			</div>
		{/if}
		<label class="flex flex-col">
			{i18n.t('data.gistIdLabel')}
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
			{i18n.t('data.autoSync')}
		</label>
	</div>
	<div class="mt-2 flex flex-wrap gap-2">
		<Button
			variant="secondary"
			size="compact"
			disabled={syncState.busy || !analyticsSettings.gistToken || Boolean(tokenProblem)}
			onclick={onPush}
		>
			<span class="icon-[mdi--cloud-upload-outline]"></span>{i18n.t('data.pushNow')}
		</Button>
		<Button
			variant="tertiary"
			size="compact"
			disabled={syncState.busy ||
				!analyticsSettings.gistToken ||
				Boolean(tokenProblem) ||
				!analyticsSettings.gistId}
			onclick={() => runAction(pullFromGist, i18n.t('data.pulled'))}
		>
			<span class="icon-[mdi--cloud-download-outline]"></span>{i18n.t('data.pull')}
		</Button>
	</div>
	<div class="mt-1 text-xs text-neutral-400">
		{#if analyticsMeta.lastSyncAt}{i18n.t('data.lastSync', {
				at: fmtDateTime(analyticsMeta.lastSyncAt)
			})}{/if}
		{#if syncState.dirty && analyticsSettings.gistToken}{i18n.t('data.unsynced')}{/if}
		{#if analyticsMeta.lastSyncError}<span class="block text-amber-400"
				>{analyticsMeta.lastSyncError}</span
			>{/if}
	</div>
</section>

<section class="rounded-sm border-2 border-neutral-700 bg-neutral-800 p-3 text-sm">
	<div class="font-bold">{i18n.t('data.wallboxTitle')}</div>
	{#if wallboxState.receivedAt}
		<p class="text-xs text-neutral-400">
			{i18n.t('data.wallboxReceived', {
				sessions: wallboxState.sessions.length,
				ago: fmtDuration(Date.now() - wallboxState.receivedAt)
			})}
		</p>
	{:else}
		<p class="text-xs text-neutral-400">
			{i18n.t('data.wallboxEmptyBefore')} <b>gist_id</b>
			{i18n.t('data.and')} <b>gist_token</b>
			{i18n.t('data.wallboxEmptyAfter')}
		</p>
	{/if}
</section>

<RepositorySyncPanel />

<details>
	<summary class="cursor-pointer font-bold text-neutral-400">
		{i18n.t('data.snapshots', { count: analyticsState.snapshots.length })}
	</summary>
	{#each visibleSnapshots as snapshot (snapshot.id)}
		<div class="flex items-center justify-between gap-2 border-b border-neutral-700 py-1 text-sm">
			<div>
				<div>{fmtDateTime(snapshot.createdAt)}</div>
				<div class="text-xs text-neutral-400">
					{kindLabel(snapshot.kind)}{snapshot.reason ? ` (${snapshot.reason})` : ''} · SOC
					{fmt(getValue(snapshot, 'socBms'))} % · {fmt(getValue(snapshot, 'odometerKm'), 0)}
					{i18n.t('data.km')} ·
					{i18n.t('data.params', { count: Object.keys(snapshot.params).length })}
				</div>
			</div>
			<div class="flex gap-1">
				<Button
					variant="tertiary"
					size="compact"
					aria-label={i18n.t('data.downloadJson')}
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
					aria-label={i18n.t('analytics.delete')}
					onclick={() =>
						confirm(i18n.t('data.confirmDeleteSnapshot')) &&
						runAction(() => deleteSnapshot(snapshot.id))}
				>
					<span class="icon-[mdi--delete-outline]"></span>
				</Button>
			</div>
		</div>
	{/each}
	{#if !showAll && analyticsState.snapshots.length > 30}
		<Button variant="tertiary" size="compact" onclick={() => (showAll = true)}>
			{i18n.t('data.showAll', { count: analyticsState.snapshots.length })}
		</Button>
	{/if}
</details>
