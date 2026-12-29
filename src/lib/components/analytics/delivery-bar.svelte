<script lang="ts">
	import {
		askForNotifications,
		delivery,
		lastSnapshotLabel,
		notifications,
		sendNow,
		sendsAutomatically
	} from '$lib/analytics/delivery.svelte';
	import { i18n } from '$lib/i18n/i18n';

	/** `always`: also show the calm "everything is sent" state. */
	let { always = false }: { always?: boolean } = $props();

	const t = (key: string, options?: Record<string, unknown>) =>
		i18n.t(`delivery.${key}`, options) as string;
	const state = $derived(delivery.state);
	const LOOK = {
		sending: ['bg-sky-900 text-sky-100', 'icon-[mdi--cloud-sync-outline] animate-pulse'],
		waiting: ['bg-amber-900 text-amber-100', 'icon-[mdi--cloud-clock-outline]'],
		offline: ['bg-amber-900 text-amber-100', 'icon-[mdi--cloud-off-outline]'],
		failed: ['bg-red-900 text-red-100', 'icon-[mdi--cloud-alert-outline]'],
		sent: ['bg-neutral-900 text-lime-400', 'icon-[mdi--cloud-check-outline]']
	} as const;
	const unsent = $derived(delivery.unsentSnapshots);
</script>

{#if state !== 'off' && (always || state !== 'sent')}
	<div
		class={['flex shrink-0 items-center gap-2 px-3 py-1.5 text-xs', LOOK[state][0]]}
		role="status"
	>
		<span class={['shrink-0 text-lg', LOOK[state][1]]}></span>
		<div class="min-w-0 grow">
			<div class="font-bold">
				{t(state)}{#if state !== 'sent' && unsent}&nbsp;· {t('unsent', { count: unsent })}{/if}
			</div>
			{#if state === 'sent'}
				<div class="text-neutral-400">{lastSnapshotLabel()}</div>
			{:else if state === 'failed'}
				<div class="break-words">{delivery.error}</div>
			{:else}
				<div>
					{state === 'waiting' && !sendsAutomatically() ? t('manualHint') : t(`${state}Hint`)}
				</div>
			{/if}
		</div>
		{#if state === 'waiting' || state === 'failed'}
			<button class="shrink-0 rounded-sm bg-black/30 px-3 py-1.5 font-bold" onclick={sendNow}
				>{t('send')}</button
			>
		{:else if state === 'sent' && notifications.permission === 'default'}
			<button
				class="flex shrink-0 items-center gap-1 rounded-sm bg-neutral-700 px-2 py-1.5 font-bold text-neutral-100"
				onclick={askForNotifications}
				><span class="icon-[mdi--bell-plus-outline]"></span>{t('allowNotifications')}</button
			>
		{/if}
	</div>
{/if}
