import {
	analyticsMeta,
	analyticsSettings,
	exportBackup,
	importBackup,
	onDataChange,
	saveAnalyticsSettings,
	saveMeta
} from './analytics.store.svelte';

import { isInDemoMode } from '$lib/demo-mode.svelte';
import { emptyHistory, mergeHistory, readHistory } from './history';
import { queueRepositorySync } from './repository-sync.svelte';
import { scheduleSync } from './sync-scheduler';
import { CHARGER_FILE } from './wallbox';
import { receiveChargerFile } from './wallbox.svelte';

const LEGACY_FILE = 'niro-spy-backup.json';
const DEVICE_FILE = /^niro-spy-device-[a-f0-9-]{36}\.json$/;
const DEVICE_KEY = 'niroSpyGistDeviceId';
const API = 'https://api.github.com';

export const syncState = $state<{ busy: boolean; dirty: boolean }>({ busy: false, dirty: false });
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
	403: 'Нет доступа (403): у токена нет права gist. Нужен classic-токен ghp_ с правом gist — fine-grained github_pat_ может читать gist, но не записывать.',
	404: 'Gist не найден (404): проверьте ID или что токен создан в том же аккаунте, что и gist.'
};

async function github(path: string, init: RequestInit = {}) {
	const response = await fetch(`${API}${path}`, {
		...init,
		redirect: 'error',
		signal: AbortSignal.timeout(45_000),
		headers: { ...headers(), 'Content-Type': 'application/json', ...(init.headers ?? {}) }
	});
	if (!response.ok) {
		throw new Error(STATUS_MESSAGES[response.status] ?? `Gist: GitHub ${response.status}`);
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
	const token = normalizeToken(analyticsSettings.gistToken);
	// Fine-grained tokens (github_pat_) report no scopes, and GitHub may let them read a gist
	// but not write it: sync needs a classic token.
	const fineGrained = token.startsWith('github_pat_');
	return {
		login: user.login as string,
		fineGrained,
		hasGistScope: !fineGrained && (!token.startsWith('ghp_') || scopes.includes('gist'))
	};
}

const canSync = () =>
	Boolean(normalizeToken(analyticsSettings.gistToken)) &&
	!tokenFormatProblem(analyticsSettings.gistToken);

type GistFile = { truncated?: boolean; raw_url?: string; content?: string };

async function fileContent(file: GistFile) {
	if (!file.truncated && typeof file.content === 'string') return file.content;
	const url = new URL(file.raw_url ?? '');
	if (url.origin !== 'https://gist.githubusercontent.com')
		throw new Error('GitHub вернул неожиданный адрес файла резервной копии.');
	const response = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(45_000) });
	if (!response.ok) throw new Error(`Не удалось прочитать файл Gist (${response.status}).`);
	return response.text();
}

async function readGist(id: string) {
	const {
		files,
		truncated,
		public: isPublic
	} = await (await github(`/gists/${id}`, { cache: 'no-store' })).json();
	if (truncated || !files) throw new Error('GitHub вернул неполный список файлов Gist.');
	// Wallbox sessions from the Home Assistant add-on: optional, never blocks the backup sync.
	const charger = (files as Record<string, GistFile>)[CHARGER_FILE];
	if (charger) {
		try {
			receiveChargerFile(JSON.parse(await fileContent(charger)));
		} catch (error) {
			console.warn('Файл станции в Gist не прочитан', error);
		}
	}
	const entries = Object.entries<GistFile>(files).filter(
		([name]) => name === LEGACY_FILE || DEVICE_FILE.test(name)
	);
	const backups = await Promise.all(
		entries.map(async ([name, file]) => {
			const content = await fileContent(file);
			const parsed = JSON.parse(content);
			if (parsed?.format !== 'analytics-backup')
				throw new Error('В Gist найден файл неизвестного формата. Запись отменена.');
			return { name, content, history: readHistory(parsed) };
		})
	);
	return { backups, isPublic };
}

function deviceFile() {
	let id = localStorage.getItem(DEVICE_KEY);
	if (!id) {
		id = crypto.randomUUID();
		localStorage.setItem(DEVICE_KEY, id);
	}
	return `niro-spy-device-${id}.json`;
}

async function run<T>(action: () => Promise<T>) {
	if (isInDemoMode) throw new Error('Синхронизация недоступна в деморежиме.');
	if (syncState.busy) throw new Error('Дождитесь окончания синхронизации Gist.');
	syncState.busy = true;
	try {
		// Avoid same-browser tabs replacing each other's device copy.
		if (!navigator.locks)
			throw new Error('Для синхронизации откройте приложение в актуальном Chrome.');
		const result = await navigator.locks.request('niro-spy-gist', action);
		analyticsMeta.lastSyncAt = Date.now();
		analyticsMeta.lastSyncError = undefined;
		return result;
	} catch (error) {
		analyticsMeta.lastSyncError = String(error);
		throw error;
	} finally {
		syncState.busy = false;
		saveMeta();
	}
}

async function mergeFromGist(id: string, notify: boolean) {
	const gist = await readGist(id);
	const remote = gist.backups.reduce(
		(history, backup) => mergeHistory(history, backup.history),
		emptyHistory()
	);
	await importBackup({ format: 'analytics-backup', ...remote }, notify);
	return gist;
}

/** Leaves the original shared file intact. Each browser writes only its own file. */
export function pushToGist() {
	return run(async () => {
		// Another tab might have created a Gist while this tab was waiting for the lock.
		const saved = JSON.parse(localStorage.getItem('analyticsSettings') ?? '{}');
		const id = normalizeGistId(saved.gistId ?? analyticsSettings.gistId);
		if (id && !/^[a-f0-9]{20,}$/i.test(id)) throw new Error('Укажите действительный ID Gist.');
		const version = changeVersion;
		const gist = id ? await mergeFromGist(id, false) : undefined;
		if (gist?.isPublic) throw new Error('Для резервной копии укажите секретный Gist.');
		const name = deviceFile();
		const backup = await exportBackup(false);
		const history = mergeHistory(emptyHistory(), backup);
		const content = JSON.stringify({ ...backup, ...history });
		const files = { [name]: { content } };

		if (id) {
			if (gist?.backups.find((backup) => backup.name === name)?.content !== content)
				await github(`/gists/${id}`, { method: 'PATCH', body: JSON.stringify({ files }) });
		} else {
			const created = await (
				await github('/gists', {
					method: 'POST',
					body: JSON.stringify({ description: 'Niro Spy backup', public: false, files })
				})
			).json();
			analyticsSettings.gistId = created.id;
			saveAnalyticsSettings();
		}
		syncState.dirty = changeVersion !== version;
		analyticsMeta.lastBackupAt = Date.now();
		if (gist) queueRepositorySync();
		return content.length;
	});
}

export function pullFromGist() {
	return run(async () => {
		const id = normalizeGistId(analyticsSettings.gistId);
		if (!/^[a-f0-9]{20,}$/i.test(id)) throw new Error('Укажите действительный ID Gist.');
		await mergeFromGist(id, true);
	});
}

let schedule: (() => void) | undefined;
export const queueGistSync = () => schedule?.();

export function startAutoSync() {
	if (isInDemoMode || schedule) return;
	onDataChange(() => {
		changeVersion += 1;
		syncState.dirty = true;
	});
	schedule = scheduleSync(
		() => analyticsSettings.gistAutoSync && canSync() && Boolean(analyticsSettings.gistId),
		() => syncState.busy,
		pushToGist
	);
}
