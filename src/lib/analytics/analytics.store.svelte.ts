import { paramsState } from '$lib/params.svelte';
import { createId, createSnapshot, type Snapshot, type SnapshotKind } from './snapshot';
import type { SessionKind, TestSession } from './sessions';
import { getAll, put, remove, STORES } from './storage';
import { DEFAULT_TARIFF, type TariffConfig } from './tariff';

export type AnalyticsSettings = {
	tariff: TariffConfig;
	nominalCapacityKwh: number;
	/** Used for cost/100 km until a charging test has measured it. */
	defaultChargingEfficiency: number;
};

const SETTINGS_KEY = 'analyticsSettings';

const DEFAULT_SETTINGS: AnalyticsSettings = {
	tariff: DEFAULT_TARIFF,
	nominalCapacityKwh: 64,
	defaultChargingEfficiency: 0.9
};

function loadSettings(): AnalyticsSettings {
	try {
		const saved = JSON.parse(window.localStorage.getItem(SETTINGS_KEY) ?? '{}');
		return {
			...DEFAULT_SETTINGS,
			...saved,
			tariff: { ...DEFAULT_SETTINGS.tariff, ...(saved.tariff ?? {}) }
		};
	} catch {
		return DEFAULT_SETTINGS;
	}
}

export const analyticsSettings = $state<AnalyticsSettings>(loadSettings());

export const saveAnalyticsSettings = () =>
	window.localStorage.setItem(SETTINGS_KEY, JSON.stringify(analyticsSettings));

export const analyticsState = $state<{
	loaded: boolean;
	snapshots: Snapshot[];
	sessions: TestSession[];
	error?: string;
}>({ loaded: false, snapshots: [], sessions: [] });

const byNewest = <T extends { createdAt?: number; start?: Snapshot }>(a: T, b: T) =>
	(b.createdAt ?? b.start?.createdAt ?? 0) - (a.createdAt ?? a.start?.createdAt ?? 0);

export async function loadAnalytics() {
	try {
		const [snapshots, sessions] = await Promise.all([
			getAll<Snapshot>(STORES.SNAPSHOTS),
			getAll<TestSession>(STORES.SESSIONS)
		]);
		analyticsState.snapshots = snapshots.sort(byNewest);
		analyticsState.sessions = sessions.sort(byNewest);
		analyticsState.loaded = true;
	} catch (error) {
		analyticsState.error = String(error);
	}
}

export const takeLiveSnapshot = (kind: SnapshotKind = 'manual', note?: string) =>
	createSnapshot(paramsState.values, kind, Date.now(), note);

export async function saveSnapshot(snapshot: Snapshot) {
	await put(STORES.SNAPSHOTS, snapshot);
	analyticsState.snapshots = [
		snapshot,
		...analyticsState.snapshots.filter((s) => s.id !== snapshot.id)
	];
}

export async function deleteSnapshot(id: string) {
	await remove(STORES.SNAPSHOTS, id);
	analyticsState.snapshots = analyticsState.snapshots.filter((s) => s.id !== id);
}

export const getActiveSession = () => analyticsState.sessions.find((session) => !session.end);

export async function saveSession(session: TestSession) {
	await put(STORES.SESSIONS, session);
	const others = analyticsState.sessions.filter((s) => s.id !== session.id);
	analyticsState.sessions = [session, ...others].sort(byNewest);
}

export async function startSession(kind: SessionKind, gridKwhStart?: number) {
	const start = takeLiveSnapshot(kind === 'charging' ? 'chargingStart' : 'tripStart');
	const session: TestSession = { id: createId(), kind, start, gridKwhStart };
	await saveSnapshot(start);
	await saveSession(session);
	return session;
}

export async function finishSession(session: TestSession) {
	const end = takeLiveSnapshot(session.kind === 'charging' ? 'chargingEnd' : 'tripEnd');
	await saveSnapshot(end);
	const finished: TestSession = { ...$state.snapshot(session), end };
	await saveSession(finished);
	return finished;
}

export async function deleteSession(id: string) {
	await remove(STORES.SESSIONS, id);
	analyticsState.sessions = analyticsState.sessions.filter((s) => s.id !== id);
}

export const exportBackup = () => ({
	app: 'niro-spy',
	format: 'analytics-backup',
	version: 1,
	exportedAt: new Date().toISOString(),
	settings: $state.snapshot(analyticsSettings),
	snapshots: $state.snapshot(analyticsState.snapshots),
	sessions: $state.snapshot(analyticsState.sessions)
});

export async function importBackup(data: unknown) {
	const backup = data as Partial<ReturnType<typeof exportBackup>>;
	if (backup?.format !== 'analytics-backup') throw new Error('Not a Niro Spy analytics backup');

	for (const snapshot of backup.snapshots ?? []) await put(STORES.SNAPSHOTS, snapshot);
	for (const session of backup.sessions ?? []) await put(STORES.SESSIONS, session);
	await loadAnalytics();

	return { snapshots: backup.snapshots?.length ?? 0, sessions: backup.sessions?.length ?? 0 };
}
