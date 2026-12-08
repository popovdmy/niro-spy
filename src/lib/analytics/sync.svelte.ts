import {
	analyticsMeta,
	analyticsSettings,
	exportBackup,
	importBackup,
	onDataChange,
	saveAnalyticsSettings,
	saveMeta
} from './analytics.store.svelte';

/**
 * Backup sync to a private (secret) GitHub Gist with a personal access token
 * that has only the `gist` scope. The token is stored in this browser only.
 */

const FILE_NAME = 'niro-spy-backup.json';
const API = 'https://api.github.com';
/** Wait after the last change before pushing (auto snapshots come every few minutes). */
const AUTO_SYNC_DEBOUNCE_MS = 2 * 60_000;

export const syncState = $state<{ busy: boolean; dirty: boolean }>({ busy: false, dirty: false });

const headers = () => ({
	Accept: 'application/vnd.github+json',
	Authorization: `Bearer ${analyticsSettings.gistToken.trim()}`,
	'X-GitHub-Api-Version': '2022-11-28'
});

async function github(path: string, init: RequestInit = {}) {
	const response = await fetch(`${API}${path}`, {
		...init,
		headers: { ...headers(), 'Content-Type': 'application/json', ...(init.headers ?? {}) }
	});
	if (!response.ok) {
		const text = await response.text().catch(() => '');
		throw new Error(`GitHub ${response.status}: ${text.slice(0, 200)}`);
	}
	return response.json();
}

const canSync = () => Boolean(analyticsSettings.gistToken.trim());

async function run<T>(action: () => Promise<T>) {
	syncState.busy = true;
	try {
		const result = await action();
		analyticsMeta.lastSyncAt = Date.now();
		analyticsMeta.lastSyncError = undefined;
		return result;
	} catch (error) {
		analyticsMeta.lastSyncError = String(error);
		throw error;
	} finally {
		saveMeta();
		syncState.busy = false;
	}
}

/** Uploads the full backup; creates the gist on first use. */
export function pushToGist() {
	return run(async () => {
		const content = JSON.stringify(exportBackup());
		const body = JSON.stringify({
			description: 'Niro Spy backup',
			files: { [FILE_NAME]: { content } }
		});

		if (analyticsSettings.gistId) {
			await github(`/gists/${analyticsSettings.gistId}`, { method: 'PATCH', body });
		} else {
			const created = await github('/gists', {
				method: 'POST',
				body: JSON.stringify({ ...JSON.parse(body), public: false })
			});
			analyticsSettings.gistId = created.id;
			saveAnalyticsSettings();
		}

		syncState.dirty = false;
		analyticsMeta.lastBackupAt = Date.now();
		return content.length;
	});
}

/** Downloads the backup from the gist and merges it into the local history. */
export function pullFromGist() {
	return run(async () => {
		if (!analyticsSettings.gistId) throw new Error('Не указан ID gist');
		const gist = await github(`/gists/${analyticsSettings.gistId}`);
		const file = gist.files?.[FILE_NAME];
		if (!file) throw new Error(`В gist нет файла ${FILE_NAME}`);

		const text = file.truncated ? await (await fetch(file.raw_url)).text() : file.content;
		return importBackup(JSON.parse(text));
	});
}

let started = false;
let timer: ReturnType<typeof setTimeout> | undefined;

const autoPush = () => {
	if (!analyticsSettings.gistAutoSync || !canSync() || syncState.busy || !syncState.dirty) return;
	pushToGist().catch((error) => console.error('Gist sync failed', error));
};

export function startAutoSync() {
	if (started) return;
	started = true;

	onDataChange(() => {
		syncState.dirty = true;
		clearTimeout(timer);
		timer = setTimeout(autoPush, AUTO_SYNC_DEBOUNCE_MS);
	});

	document.addEventListener('visibilitychange', () => {
		if (document.visibilityState === 'hidden') autoPush();
	});
}
