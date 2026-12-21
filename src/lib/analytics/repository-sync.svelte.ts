import { isInDemoMode } from '$lib/demo-mode.svelte';
import { i18n } from '$lib/i18n/i18n';
import { analyticsSettings } from './analytics.store.svelte';
import { publishHistory } from './repository';
import { readStoredHistory } from './storage';
import { scheduleSync } from './sync-scheduler';

export const repositorySync = $state<{ busy: boolean; lastSyncAt?: number; error?: string }>({
	busy: false
});

let lastPublishedDigest: string | undefined;

export async function publishToRepository(onlyWhenChanged = false) {
	if (isInDemoMode || repositorySync.busy) return;
	repositorySync.busy = true;
	try {
		const token = analyticsSettings.repositoryToken.replace(/\s+/g, '');
		if (!token.startsWith('github_pat_')) throw new Error(i18n.t('sync.repoNeedsToken'));
		const history = await readStoredHistory();
		const data = new TextEncoder().encode(JSON.stringify(history));
		const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', data)).join(',');
		if (onlyWhenChanged && digest === lastPublishedDigest && !repositorySync.error) return;
		const published = await publishHistory(token, history);
		if (published) lastPublishedDigest = digest;
		repositorySync.error = undefined;
		repositorySync.lastSyncAt = published ? Date.now() : undefined;
		if (!published) repositorySync.error = i18n.t('sync.repoNothingToPublish');
		return published;
	} catch (error) {
		repositorySync.error = error instanceof Error ? error.message : String(error);
		throw error;
	} finally {
		repositorySync.busy = false;
	}
}

let schedule: (() => void) | undefined;
export const queueRepositorySync = () => schedule?.();

export function startRepositorySync() {
	if (isInDemoMode || schedule) return;
	schedule = scheduleSync(
		() => analyticsSettings.repositoryAutoSync && Boolean(analyticsSettings.repositoryToken),
		() => repositorySync.busy,
		() => publishToRepository(true)
	);
}
