<script lang="ts">
	import { isInDemoMode } from '$lib/demo-mode.svelte';
	import { analyticsSettings, saveAnalyticsSettings } from '$lib/analytics/analytics.store.svelte';
	import { fmtDateTime } from '$lib/analytics/format';
	import { PUBLIC_HISTORY_URL } from '$lib/analytics/repository';
	import {
		publishToRepository,
		queueRepositorySync,
		repositorySync
	} from '$lib/analytics/repository-sync.svelte';
	import Button from '$lib/components/button.svelte';

	const save = () => {
		saveAnalyticsSettings();
		queueRepositorySync();
	};

	const publish = () => {
		if (confirm('Опубликовать историю автомобиля в общедоступном репозитории GitHub?'))
			void publishToRepository().catch(() => undefined);
	};
</script>

{#if !isInDemoMode}
	<section class="rounded-sm border-2 border-neutral-700 bg-neutral-800 p-3 text-sm">
		<div class="font-bold">Публичная история на GitHub</div>
		<p class="text-xs text-neutral-300">
			В popovdmy/niro-spy будут видны время, пробег, SOC, параметры батареи и ячеек, поездки,
			зарядки и введённые показания энергии. VIN, координаты, заметки и настройки доступа исключены.
			Файл появится после первой публикации.
		</p>
		<a class="text-sky-400 underline" href={PUBLIC_HISTORY_URL}>Открыть history.json</a>
		<label class="mt-2 flex flex-col text-xs text-neutral-300">
			Отдельный fine-grained токен для popovdmy/niro-spy (Contents: Read and write)
			<input
				type="password"
				autocomplete="off"
				class="mt-1 bg-neutral-700 p-1 font-mono text-base text-neutral-100"
				bind:value={analyticsSettings.repositoryToken}
				onchange={save}
			/>
		</label>
		<label class="my-2 flex items-center gap-2 text-xs">
			<input type="checkbox" bind:checked={analyticsSettings.repositoryAutoSync} onchange={save} />
			Публиковать историю автоматически, пока Niro Spy открыт
		</label>
		<Button
			variant="secondary"
			size="compact"
			disabled={repositorySync.busy || !analyticsSettings.repositoryToken}
			onclick={publish}>Опубликовать сейчас</Button
		>
		{#if repositorySync.lastSyncAt}
			<p class="mt-1 text-xs text-neutral-300">
				Проверено {fmtDateTime(repositorySync.lastSyncAt)}.
			</p>
		{/if}
		{#if repositorySync.error}
			<p role="status" class="mt-1 text-xs text-amber-400">{repositorySync.error}</p>
		{/if}
	</section>
{/if}
