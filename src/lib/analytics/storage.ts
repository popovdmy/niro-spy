/** Minimal promise wrapper around IndexedDB for snapshot/session history. */

const DB_NAME = 'niro-spy';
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
	// IndexedDB can't clone Svelte state proxies, so store a plain copy.
	await promisify(
		db
			.transaction(store, 'readwrite')
			.objectStore(store)
			.put(JSON.parse(JSON.stringify(value)))
	);
}

export async function remove(store: StoreName, id: string): Promise<void> {
	const db = await openDb();
	await promisify(db.transaction(store, 'readwrite').objectStore(store).delete(id));
}
