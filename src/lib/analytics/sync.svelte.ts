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
	Authorization: `Bearer ${normalizeToken(analyticsSettings.gistToken)}`,
	'X-GitHub-Api-Version': '2022-11-28'
});

/** Removes spaces/line breaks that sneak in when copying the token on a phone. */
export const normalizeToken = (token: string) => token.replace(/\s+/g, '');

/** Accepts a gist ID or a full gist URL. */
export const normalizeGistId = (value: string) =>
	value.trim().match(/[0-9a-f]{20,}/i)?.[0] ?? value.trim();

/** Explains what is wrong with the token format, or returns undefined if it looks valid. */
export function tokenFormatProblem(token: string): string | undefined {
	const value = normalizeToken(token);
	if (!value) return undefined;
	if (/^ghp_[A-Za-z0-9]{36}$/.test(value) || /^github_pat_[A-Za-z0-9_]{82}$/.test(value))
		return undefined;
	if (value.startsWith('ghp_'))
		return `Токен ghp_… должен быть ровно 40 символов, сейчас ${value.length} — скопирован не полностью или с лишним.`;
	if (value.startsWith('github_pat_'))
		return `Токен github_pat_… должен быть 93 символа, сейчас ${value.length}.`;
	return 'Это не похоже на токен GitHub: он начинается с ghp_ (classic) или github_pat_.';
}

const STATUS_MESSAGES: Record<number, string> = {
	401: 'GitHub не принял токен (401): он скопирован не полностью, с лишними символами или отозван. Создайте новый и вставьте целиком.',
	403: 'Нет доступа (403): у токена нет права gist.',
	404: 'Gist не найден (404): проверьте ID или что токен создан в том же аккаунте, что и gist.'
};

async function github(path: string, init: RequestInit = {}) {
	const response = await fetch(`${API}${path}`, {
		...init,
		headers: { ...headers(), 'Content-Type': 'application/json', ...(init.headers ?? {}) }
	});
	if (!response.ok) {
		const text = await response.text().catch(() => '');
		throw new Error(
			STATUS_MESSAGES[response.status] ?? `GitHub ${response.status}: ${text.slice(0, 200)}`
		);
	}
	return response;
}

/** Checks the token with GitHub: whose it is and whether it can access gists. */
export async function checkToken() {
	const response = await github('/user');
	const user = await response.json();
	const scopes = (response.headers.get('x-oauth-scopes') ?? '')
		.split(',')
		.map((scope) => scope.trim());
	const classic = normalizeToken(analyticsSettings.gistToken).startsWith('ghp_');
	return { login: user.login as string, hasGistScope: !classic || scopes.includes('gist') };
}

const canSync = () =>
	Boolean(normalizeToken(analyticsSettings.gistToken)) &&
	!tokenFormatProblem(analyticsSettings.gistToken);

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
			const created = await (
				await github('/gists', {
					method: 'POST',
					body: JSON.stringify({ ...JSON.parse(body), public: false })
				})
			).json();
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
	const gist = await (await github(`/gists/${analyticsSettings.gistId}`)).json();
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
