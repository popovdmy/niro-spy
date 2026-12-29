import { SESSION_FIELDS, type TestSession } from './sessions';
import type { Snapshot } from './snapshot';

export type History = { snapshots: Snapshot[]; sessions: TestSession[] };

const isObject = (value: unknown) =>
	typeof value === 'object' && value !== null && !Array.isArray(value);
const isId = (id: unknown) => typeof id === 'string' && id.length > 0;
const isSnapshot = (value: Snapshot) =>
	isObject(value) &&
	isId(value.id) &&
	Number.isFinite(value.createdAt) &&
	Math.abs(value.createdAt) <= 8.64e15 &&
	isObject(value.params) &&
	Object.values(value.params).every(
		(param) => isObject(param) && Number.isFinite(param.v) && Number.isFinite(param.t)
	);

export function readHistory(data: unknown): History {
	const history = data as History;
	if (
		!isObject(history) ||
		!Array.isArray(history.snapshots) ||
		!Array.isArray(history.sessions) ||
		!history.snapshots.every(isSnapshot) ||
		!history.sessions.every(
			(session) =>
				isObject(session) &&
				isId(session.id) &&
				(session.kind === 'charging' || session.kind === 'trip') &&
				(session.start === undefined || isSnapshot(session.start)) &&
				(session.end === undefined || isSnapshot(session.end))
		)
	)
		throw new Error('В истории повреждены снимки или сессии. Запись отменена.');
	return { snapshots: history.snapshots, sessions: history.sessions };
}

export function mergeSnapshot(current: Snapshot, incoming: Snapshot): Snapshot {
	const params = { ...current.params };
	for (const [field, param] of Object.entries(incoming.params)) {
		if (!Object.hasOwn(params, field) || param.t > params[field].t) {
			Object.defineProperty(params, field, {
				value: param,
				enumerable: true,
				writable: true,
				configurable: true
			});
		}
	}
	return {
		...current,
		note: current.note ?? incoming.note,
		reason: current.reason ?? incoming.reason,
		params
	};
}

export function mergeSession(current: TestSession, incoming: TestSession): TestSession {
	// Merge individual edits so correcting the end time on one phone does
	// not undo the charger reading entered independently on another.
	const result = { ...current };
	const fieldUpdatedAt: TestSession['fieldUpdatedAt'] = {};
	for (const field of SESSION_FIELDS) {
		const left = current.fieldUpdatedAt?.[field] ?? 0;
		const right = incoming.fieldUpdatedAt?.[field] ?? 0;
		const value =
			right > left || (left === 0 && current[field] === undefined)
				? incoming[field]
				: current[field];
		Object.assign(result, { [field]: value });
		if (left || right) fieldUpdatedAt[field] = Math.max(left, right);
	}
	result.fieldUpdatedAt = Object.keys(fieldUpdatedAt).length ? fieldUpdatedAt : undefined;
	result.updatedAt = Math.max(current.updatedAt ?? 0, incoming.updatedAt ?? 0) || undefined;
	for (const endpoint of ['start', 'end'] as const) {
		const left = current[endpoint];
		const right = incoming[endpoint];
		// Once present, a test endpoint cannot be cleared by a stale copy.
		result[endpoint] = left && right?.id === left.id ? mergeSnapshot(left, right) : (left ?? right);
	}
	return result;
}

function union<T extends { id: string }>(records: T[], merge: (a: T, b: T) => T) {
	const byId = new Map<string, T>();
	for (const record of records) {
		const previous = byId.get(record.id);
		byId.set(record.id, previous ? merge(previous, record) : record);
	}
	return [...byId.values()].sort((a, b) => a.id.localeCompare(b.id));
}

export function mergeHistory(current: History, incoming: History): History {
	return {
		snapshots: union([...current.snapshots, ...incoming.snapshots], mergeSnapshot),
		sessions: union([...current.sessions, ...incoming.sessions], mergeSession)
	};
}

export const emptyHistory = (): History => ({ snapshots: [], sessions: [] });

export const newestSnapshotAt = (snapshots: Snapshot[]) =>
	snapshots.reduce((newest, snapshot) => Math.max(newest, snapshot.createdAt), 0);
