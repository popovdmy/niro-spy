import { paramsState } from '$lib/params.svelte';
import {
	COMPACT_FIELDS,
	createId,
	createSnapshot,
	snapshotFromExportJson,
	type AutoReason,
	type Snapshot,
	type SnapshotKind
} from './snapshot';
import {
	isSessionActive,
	sessionStartAt,
	SESSION_FIELDS,
	type SessionKind,
	type TestSession
} from './sessions';
import {
	getAll,
	mergeStoredHistory,
	put,
	readStoredHistory,
	remove,
	requestPersistentStorage,
	STORES
} from './storage';
import { i18n } from '$lib/i18n/i18n';
import { readHistory } from './history';
import { DEFAULT_TARIFF, type TariffConfig } from './tariff';
import { DEFAULT_COMPARISON, type ComparisonSettings } from './compare';
import { DEFAULT_OWNERSHIP, newerOwnership, readOwnership, type Ownership } from './ownership';

export type AnalyticsSettings = {
	tariff: TariffConfig;
	/** Prices and consumption for the comparison with petrol and LPG (statistics). */
	comparison: ComparisonSettings;
	/** Odometer at the purchase and the consumption assumed before the first snapshot. */
	ownership: Ownership;
	nominalCapacityKwh: number;
	/** Used for cost/100 km until a charging test has measured it. */
	defaultChargingEfficiency: number;
	/** Charging power used by the planner until it is measured, kW. */
	defaultChargingPowerKw: number;
	/** Automatic snapshots while connected. */
	autoSnapshots: boolean;
	autoSnapshotIntervalMin: number;
	/** GitHub Gist sync (token with the `gist` scope only). */
	gistToken: string;
	gistId: string;
	gistAutoSync: boolean;
	repositoryToken: string;
	repositoryAutoSync: boolean;
};

const SETTINGS_KEY = 'analyticsSettings';
const META_KEY = 'analyticsMeta';

const DEFAULT_SETTINGS: AnalyticsSettings = {
	tariff: DEFAULT_TARIFF,
	comparison: DEFAULT_COMPARISON,
	ownership: DEFAULT_OWNERSHIP,
	nominalCapacityKwh: 64,
	defaultChargingEfficiency: 0.9,
	defaultChargingPowerKw: 2.7,
	autoSnapshots: true,
	autoSnapshotIntervalMin: 5,
	gistToken: '',
	gistId: '',
	gistAutoSync: true,
	repositoryToken: '',
	repositoryAutoSync: false
};

function loadSettings(): AnalyticsSettings {
	try {
		const saved = JSON.parse(window.localStorage.getItem(SETTINGS_KEY) ?? '{}');
		return {
			...DEFAULT_SETTINGS,
			...saved,
			tariff: { ...DEFAULT_SETTINGS.tariff, ...(saved.tariff ?? {}) },
			comparison: { ...DEFAULT_SETTINGS.comparison, ...(saved.comparison ?? {}) },
			ownership: { ...DEFAULT_SETTINGS.ownership, ...(saved.ownership ?? {}) }
		};
	} catch {
		return DEFAULT_SETTINGS;
	}
}

export const analyticsSettings = $state<AnalyticsSettings>(loadSettings());

export const saveAnalyticsSettings = () =>
	window.localStorage.setItem(SETTINGS_KEY, JSON.stringify(analyticsSettings));

type Meta = {
	lastBackupAt?: number;
	lastSyncAt?: number;
	lastSyncError?: string;
	/** Changes not yet in the Gist / the public history. Stored: a restart must not forget them. */
	gistPending?: boolean;
	repositoryPending?: boolean;
	/** Newest snapshot that reached the Gist / the public history. */
	sentSnapshotAt?: number;
	publishedSnapshotAt?: number;
};

function loadMeta(): Meta {
	try {
		return JSON.parse(window.localStorage.getItem(META_KEY) ?? '{}');
	} catch {
		return {};
	}
}

export const analyticsMeta = $state<Meta>(loadMeta());

export const saveMeta = () => window.localStorage.setItem(META_KEY, JSON.stringify(analyticsMeta));

export const analyticsState = $state<{
	loaded: boolean;
	snapshots: Snapshot[];
	sessions: TestSession[];
	persistent: boolean;
	lastAutoSnapshot?: { at: number; reason: AutoReason };
	error?: string;
}>({ loaded: false, snapshots: [], sessions: [], persistent: false });

/* Change listeners (used by the Gist sync). */
/** `urgent` = important change (connect, charging start/stop, manual action): sync right away. */
type ChangeListener = (urgent: boolean) => void;
const changeListeners = new Set<ChangeListener>();
export const onDataChange = (listener: ChangeListener) => {
	changeListeners.add(listener);
	return () => changeListeners.delete(listener);
};
const notifyChange = (urgent = true) => changeListeners.forEach((listener) => listener(urgent));

/** Edits the ownership data and lets the Gist sync carry it to the other devices. */
export function saveOwnership(patch: Partial<Ownership>) {
	analyticsSettings.ownership = {
		...analyticsSettings.ownership,
		...patch,
		updatedAt: Date.now()
	};
	saveAnalyticsSettings();
	notifyChange();
}

/** Takes the ownership data of another device if it was edited later. */
export function receiveOwnership(incoming: Ownership | undefined) {
	const current = analyticsSettings.ownership;
	const newest = newerOwnership(current, incoming);
	if (!newest || newest === current) return;
	analyticsSettings.ownership = newest;
	saveAnalyticsSettings();
}

const snapshotsNewestFirst = (a: Snapshot, b: Snapshot) => b.createdAt - a.createdAt;
const sessionsNewestFirst = (a: TestSession, b: TestSession) =>
	sessionStartAt(b) - sessionStartAt(a);

let loading: Promise<void> | undefined;

export function loadAnalytics() {
	loading ??= (async () => {
		try {
			const [snapshots, sessions] = await Promise.all([
				getAll<Snapshot>(STORES.SNAPSHOTS),
				getAll<TestSession>(STORES.SESSIONS)
			]);
			analyticsState.snapshots = snapshots.sort(snapshotsNewestFirst);
			analyticsState.sessions = sessions.sort(sessionsNewestFirst);
			analyticsState.loaded = true;
			analyticsState.persistent = await requestPersistentStorage();
		} catch (error) {
			analyticsState.error = String(error);
			loading = undefined;
		}
	})();
	return loading;
}

export const takeLiveSnapshot = (kind: SnapshotKind = 'manual', note?: string) =>
	createSnapshot(paramsState.values, kind, Date.now(), note);

export async function saveSnapshot(snapshot: Snapshot) {
	await put(STORES.SNAPSHOTS, snapshot);
	analyticsState.snapshots = [
		snapshot,
		...analyticsState.snapshots.filter((s) => s.id !== snapshot.id)
	];
	notifyChange(!(snapshot.kind === 'auto' && snapshot.reason === 'interval'));
}

/**
 * Automatic snapshot. Periodic ones store a compact set of params;
 * connect / charging state changes / leaving the app store everything (incl. cell voltages).
 */
export async function saveAutoSnapshot(reason: AutoReason) {
	const snapshot = createSnapshot(
		paramsState.values,
		'auto',
		Date.now(),
		undefined,
		reason === 'interval' ? COMPACT_FIELDS : undefined
	);
	snapshot.reason = reason;
	await loadAnalytics();
	await saveSnapshot(snapshot);
	analyticsState.lastAutoSnapshot = { at: snapshot.createdAt, reason };
	return snapshot;
}

export async function deleteSnapshot(id: string) {
	await remove(STORES.SNAPSHOTS, id);
	analyticsState.snapshots = analyticsState.snapshots.filter((s) => s.id !== id);
	notifyChange();
}

export const getActiveSession = () => analyticsState.sessions.find(isSessionActive);

export async function saveSession(session: TestSession, patch?: Partial<TestSession>) {
	const record = $state.snapshot(session);
	const updatedAt = Math.max(Date.now(), (record.updatedAt ?? 0) + 1);
	const fields = patch ?? record;
	const fieldUpdatedAt = { ...record.fieldUpdatedAt };
	for (const field of SESSION_FIELDS) {
		if (Object.hasOwn(fields, field)) fieldUpdatedAt[field] = updatedAt;
	}
	const merged = await mergeStoredHistory({
		snapshots: [],
		sessions: [{ ...record, ...patch, updatedAt, fieldUpdatedAt }]
	});
	analyticsState.sessions = merged.sessions.sort(sessionsNewestFirst);
	notifyChange();
}

export async function startSession(kind: SessionKind, gridKwhStart?: number) {
	const start = takeLiveSnapshot(kind === 'charging' ? 'chargingStart' : 'tripStart');
	const session: TestSession = { id: createId(), kind, source: 'test', start, gridKwhStart };
	await saveSnapshot(start);
	await saveSession(session);
	return session;
}

export async function finishSession(session: TestSession) {
	const end = takeLiveSnapshot(session.kind === 'charging' ? 'chargingEnd' : 'tripEnd');
	await saveSnapshot(end);
	const finished: TestSession = { ...$state.snapshot(session), end };
	await saveSession(session, { end });
	return finished;
}

export async function deleteSession(id: string) {
	await remove(STORES.SESSIONS, id);
	analyticsState.sessions = analyticsState.sessions.filter((s) => s.id !== id);
	notifyChange();
}

/** Settings without secrets (the Gist token never leaves the device in a backup). */
const exportableSettings = () => {
	const {
		tariff,
		comparison,
		ownership,
		nominalCapacityKwh,
		defaultChargingEfficiency,
		defaultChargingPowerKw,
		autoSnapshots,
		autoSnapshotIntervalMin
	} = $state.snapshot(analyticsSettings);
	return {
		tariff,
		comparison,
		ownership,
		nominalCapacityKwh,
		defaultChargingEfficiency,
		defaultChargingPowerKw,
		autoSnapshots,
		autoSnapshotIntervalMin
	};
};

export const exportBackup = async (includeExportedAt = true) => ({
	app: 'niro-spy',
	format: 'analytics-backup',
	version: 2,
	exportedAt: includeExportedAt ? new Date().toISOString() : undefined,
	settings: exportableSettings(),
	...(await readStoredHistory())
});

export const markBackedUp = () => {
	analyticsMeta.lastBackupAt = Date.now();
	saveMeta();
};

/**
 * Merges into the local history, retaining records absent from the source. Accepts a full backup,
 * a single exported snapshot, or an array of exported snapshots.
 */
export async function importBackup(data: unknown, notify = true) {
	const exported = (Array.isArray(data) ? data : [data])
		.map(snapshotFromExportJson)
		.filter((snapshot): snapshot is Snapshot => Boolean(snapshot));
	if (exported.length) data = { format: 'analytics-backup', snapshots: exported, sessions: [] };

	const backup = data as Partial<Awaited<ReturnType<typeof exportBackup>>>;
	if (backup?.format !== 'analytics-backup') throw new Error(i18n.t('sync.notABackup'));

	const incoming = readHistory(backup);
	receiveOwnership(readOwnership(backup.settings));
	await loadAnalytics();
	const merged = await mergeStoredHistory(incoming);
	analyticsState.snapshots = merged.snapshots.sort(snapshotsNewestFirst);
	analyticsState.sessions = merged.sessions.sort(sessionsNewestFirst);
	if (notify) notifyChange();

	return { snapshots: incoming.snapshots.length, sessions: incoming.sessions.length };
}
