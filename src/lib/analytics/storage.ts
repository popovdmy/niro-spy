/** Minimal promise wrapper around IndexedDB for snapshot/session history. */

import { i18n } from '$lib/i18n/i18n';
import { isInDemoMode } from '$lib/demo-mode.svelte';
import { mergeHistory, type History } from './history';

// Demo mode generates random data: keep it away from the real history.
const DB_NAME = isInDemoMode ? 'niro-spy-demo' : 'niro-spy';
const DB_VERSION = 1;

export const STORES = {
	SNAPSHOTS: 'snapshots',
	SESSIONS: 'sessions'
} as const;

type StoreName = (typeof STORES)[keyof typeof STORES];

let dbPromise: Promise<IDBDatabase> | undefined;

function openDb(): Promise<IDBDatabase> {
	dbPromise ??= new Promise((resolve, reject) => {
		const request = indexedDB.open(DB_NAME, DB_VERSION);

		request.onupgradeneeded = () => {
			const db = request.result;
			for (const name of Object.values(STORES)) {
				if (!db.objectStoreNames.contains(name)) db.createObjectStore(name, { keyPath: 'id' });
			}
		};
		request.onsuccess = () => resolve(request.result);
		request.onerror = () => {
			dbPromise = undefined;
			reject(request.error);
		};
	});

	return dbPromise;
}

const promisify = <T>(request: IDBRequest<T>) =>
	new Promise<T>((resolve, reject) => {
		request.onsuccess = () => resolve(request.result);
		request.onerror = () => reject(request.error);
	});

export async function getAll<T>(store: StoreName): Promise<T[]> {
	const db = await openDb();
	return promisify(db.transaction(store).objectStore(store).getAll()) as Promise<T[]>;
}

export async function put<T>(store: StoreName, value: T): Promise<void> {
	const db = await openDb();
	await new Promise<void>((resolve, reject) => {
		const transaction = db.transaction(store, 'readwrite');
		transaction.objectStore(store).put(JSON.parse(JSON.stringify(value)));
		transaction.oncomplete = () => resolve();
		transaction.onabort = () => reject(transaction.error);
	});
}

export async function remove(store: StoreName, id: string): Promise<void> {
	const db = await openDb();
	await promisify(db.transaction(store, 'readwrite').objectStore(store).delete(id));
}

/** Ask the browser not to evict our data under storage pressure. */
export async function requestPersistentStorage() {
	try {
		if (!navigator.storage?.persist) return false;
		return (await navigator.storage.persisted()) || (await navigator.storage.persist());
	} catch {
		return false;
	}
}

/** One transaction serializes imports against local writes and other tabs. */
export async function mergeStoredHistory(incoming: History) {
	const db = await openDb();
	return new Promise<History>((resolve, reject) => {
		const transaction = db.transaction(Object.values(STORES), 'readwrite');
		const snapshots = transaction.objectStore(STORES.SNAPSHOTS);
		const sessions = transaction.objectStore(STORES.SESSIONS);
		const snapshotRequest = snapshots.getAll();
		const sessionRequest = sessions.getAll();
		let merged: History;
		sessionRequest.onsuccess = () => {
			const current: History = {
				snapshots: snapshotRequest.result,
				sessions: sessionRequest.result
			};
			merged = mergeHistory(current, incoming);
			const writeChanges = <T extends { id: string }>(
				store: IDBObjectStore,
				before: T[],
				after: T[]
			) => {
				const byId = new Map(before.map((record) => [record.id, JSON.stringify(record)]));
				for (const record of after) {
					const json = JSON.stringify(record);
					if (byId.get(record.id) !== json) store.put(JSON.parse(json));
				}
			};
			writeChanges(snapshots, current.snapshots, merged.snapshots);
			writeChanges(sessions, current.sessions, merged.sessions);
		};
		transaction.oncomplete = () => resolve(merged);
		transaction.onabort = () =>
			reject(transaction.error ?? new Error(i18n.t('sync.transactionAborted')));
	});
}

export async function readStoredHistory(): Promise<History> {
	const db = await openDb();
	const transaction = db.transaction(Object.values(STORES));
	const [snapshots, sessions] = await Promise.all([
		promisify(transaction.objectStore(STORES.SNAPSHOTS).getAll()),
		promisify(transaction.objectStore(STORES.SESSIONS).getAll())
	]);
	return { snapshots, sessions };
}
