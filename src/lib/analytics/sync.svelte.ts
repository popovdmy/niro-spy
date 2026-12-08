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
/** Wait after an important change (connect, charging start/stop, manual action). */
const URGENT_SYNC_DELAY_MS = 5_000;
/** Wait after routine periodic snapshots (they come every few minutes). */
const AUTO_SYNC_DEBOUNCE_MS = 2 * 60_000;

export const syncState = $state<{ busy: boolean; dirty: boolean }>({ busy: false, dirty: false });

/** Incremented on every data change, to know whether a push covered the latest data. */
let changeVersion = 0;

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
		// First sync of this device with an existing gist: merge what is already there,
		// so uploading the local copy never drops history saved from elsewhere.
		if (analyticsSettings.gistId && analyticsMeta.mergedGistId !== analyticsSettings.gistId)
			await mergeFromGist();

		const pushedVersion = changeVersion;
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
			analyticsMeta.mergedGistId = created.id;
			saveAnalyticsSettings();
		}

		syncState.dirty = changeVersion !== pushedVersion;
		analyticsMeta.lastBackupAt = Date.now();
		return content.length;
	});
}

/** Reads the backup from the gist and merges it into the local history. */
async function mergeFromGist() {
	const gist = await github(`/gists/${analyticsSettings.gistId}`);
	const file = gist.files?.[FILE_NAME];
	const result = file
		? await importBackup(
				JSON.parse(file.truncated ? await (await fetch(file.raw_url)).text() : file.content)
			)
		: { snapshots: 0, sessions: 0 };
	analyticsMeta.mergedGistId = analyticsSettings.gistId;
	return result;
}

/** Downloads the backup from the gist and merges it into the local history. */
export function pullFromGist() {
	return run(async () => {
		if (!analyticsSettings.gistId) throw new Error('Не указан ID gist');
		return mergeFromGist();
	});
}

let started = false;
let timer: ReturnType<typeof setTimeout> | undefined;

const autoPush = () => {
	if (!analyticsSettings.gistAutoSync || !canSync() || !syncState.dirty) return;
	if (syncState.busy) {
		// A push is running: try again shortly so this change is not lost.
		timer = setTimeout(autoPush, URGENT_SYNC_DELAY_MS);
		return;
	}
	pushToGist()
		.then(() => {
			// Changes arrived during the upload: send them too.
			if (syncState.dirty) timer = setTimeout(autoPush, URGENT_SYNC_DELAY_MS);
		})
		.catch((error) => console.error('Gist sync failed', error));
};

export function startAutoSync() {
	if (started) return;
	started = true;

	let dueAt = Infinity;
	onDataChange((urgent) => {
		changeVersion += 1;
		syncState.dirty = true;
		const delay = urgent ? URGENT_SYNC_DELAY_MS : AUTO_SYNC_DEBOUNCE_MS;
		// Never postpone an already scheduled earlier push.
		if (Date.now() + delay >= dueAt) return;
		clearTimeout(timer);
		dueAt = Date.now() + delay;
		timer = setTimeout(() => {
			dueAt = Infinity;
			autoPush();
		}, delay);
	});

	document.addEventListener('visibilitychange', () => {
		if (document.visibilityState === 'hidden') autoPush();
	});
}
