import type { ParamValue } from '$lib/params.svelte';

/** Latest value of a single parameter at the moment the snapshot was taken. */
export type SnapshotParam = {
	/** Raw numeric value */
	v: number;
	/** Timestamp (ms) when the value was received from the car */
	t: number;
};

export type SnapshotKind = 'manual' | 'chargingStart' | 'chargingEnd' | 'tripStart' | 'tripEnd';

export type Snapshot = {
	id: string;
	kind: SnapshotKind;
	createdAt: number;
	note?: string;
	params: Record<string, SnapshotParam>;
};

export type ParamMeta = { field: string; unit?: string };

/** Values older than this at snapshot time are treated as stale. */
export const STALE_AFTER_MS = 60_000;

/** Parameters that analytics depend on (all must be present and fresh). */
export const KEY_FIELDS = [
	'socBms',
	'socDisplay',
	'cumulativeEnergyCharged',
	'cumulativeEnergyDischarged',
	'odometerKm'
] as const;

export const createId = () =>
	`${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

export function createSnapshot(
	values: Record<string, ParamValue[] | undefined>,
	kind: SnapshotKind = 'manual',
	now: number = Date.now(),
	note?: string
): Snapshot {
	const params: Record<string, SnapshotParam> = {};

	for (const [field, series] of Object.entries(values)) {
		const last = series?.[series.length - 1];
		if (!last || typeof last.value !== 'number' || Number.isNaN(last.value)) continue;
		params[field] = { v: last.value, t: last.timestamp };
	}

	return { id: createId(), kind, createdAt: now, note, params };
}

export const getValue = (snapshot: Snapshot | undefined, field: string): number | undefined =>
	snapshot?.params[field]?.v;

export const getAgeMs = (snapshot: Snapshot, field: string): number | undefined => {
	const param = snapshot.params[field];
	return param ? snapshot.createdAt - param.t : undefined;
};

/** Key fields that are missing or stale in the snapshot. */
export function getSnapshotProblems(snapshot: Snapshot, staleAfterMs = STALE_AFTER_MS) {
	const missing: string[] = [];
	const stale: string[] = [];

	for (const field of KEY_FIELDS) {
		const age = getAgeMs(snapshot, field);
		if (age === undefined) missing.push(field);
		else if (age > staleAfterMs) stale.push(field);
	}

	return { missing, stale, ok: missing.length === 0 && stale.length === 0 };
}

/** Cell voltages (cellVoltage01..98), in cell-number order. */
export function getCellVoltages(snapshot: Snapshot): { no: number; v: number }[] {
	return Object.entries(snapshot.params)
		.filter(([field]) => /^cellVoltage\d+$/.test(field))
		.map(([field, param]) => ({ no: Number(field.replace('cellVoltage', '')), v: param.v }))
		.sort((a, b) => a.no - b.no);
}

export function getCellStats(snapshot: Snapshot) {
	const cells = getCellVoltages(snapshot).filter((cell) => cell.v > 0);
	if (!cells.length) return undefined;

	let min = cells[0];
	let max = cells[0];
	for (const cell of cells) {
		if (cell.v < min.v) min = cell;
		if (cell.v > max.v) max = cell;
	}

	return {
		count: cells.length,
		min,
		max,
		spreadMv: Math.round((max.v - min.v) * 1000),
		avg: cells.reduce((sum, cell) => sum + cell.v, 0) / cells.length
	};
}

/** Self-describing JSON export of a single snapshot (readable by humans and LLMs). */
export function snapshotToExportJson(snapshot: Snapshot, metas: ParamMeta[]) {
	const unitByField = new Map(metas.map((meta) => [meta.field, meta.unit ?? '']));

	return {
		id: snapshot.id,
		kind: snapshot.kind,
		takenAt: new Date(snapshot.createdAt).toISOString(),
		note: snapshot.note,
		params: Object.fromEntries(
			Object.entries(snapshot.params).map(([field, param]) => [
				field,
				{
					value: param.v,
					unit: unitByField.get(field) ?? '',
					ageSec: Math.round((snapshot.createdAt - param.t) / 1000)
				}
			])
		)
	};
}

const csvEscape = (value: unknown) => {
	const text = value === undefined || value === null ? '' : String(value);
	return /[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
};

export const toCsv = (rows: unknown[][]) =>
	rows.map((row) => row.map(csvEscape).join(',')).join('\n') + '\n';

/** Wide CSV: one row per snapshot, one column per parameter. */
export function snapshotsToCsv(snapshots: Snapshot[], metas: ParamMeta[]) {
	const knownOrder = metas.map((meta) => meta.field);
	const present = new Set(snapshots.flatMap((snapshot) => Object.keys(snapshot.params)));
	const fields = [
		...knownOrder.filter((field) => present.has(field)),
		...[...present].filter((field) => !knownOrder.includes(field)).sort()
	];

	const unitByField = new Map(metas.map((meta) => [meta.field, meta.unit ?? '']));
	const header = [
		'takenAt',
		'kind',
		'note',
		...fields.map((field) =>
			unitByField.get(field) ? `${field} [${unitByField.get(field)}]` : field
		)
	];

	const rows = snapshots.map((snapshot) => [
		new Date(snapshot.createdAt).toISOString(),
		snapshot.kind,
		snapshot.note ?? '',
		...fields.map((field) => snapshot.params[field]?.v ?? '')
	]);

	return toCsv([header, ...rows]);
}
