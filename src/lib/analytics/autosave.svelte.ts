import { bluetoothState } from '$lib/bluetooth.store.svelte';
import { paramsState } from '$lib/params.svelte';
import { untrack } from 'svelte';
import { analyticsSettings, saveAutoSnapshot } from './analytics.store.svelte';
import {
	createSnapshot,
	getSnapshotProblems,
	KEY_FIELDS,
	STALE_AFTER_MS,
	type AutoReason
} from './snapshot';

/**
 * Automatic snapshots while the scanner is connected and the app is open:
 * - right after connecting (as soon as the key params are fresh) — full snapshot
 * - every N minutes — compact snapshot (energy, SOC, temperatures, charging)
 * - when the BMS charging flag changes (charging started / stopped) — full snapshot
 * - when the app goes to background / screen turns off — full snapshot
 *
 * Browsers pause pages in the background, so nothing is recorded while the app is hidden.
 */

const CHECK_EVERY_MS = 5_000;
/** Charging flag must hold for this long before it counts as a change (filters flicker). */
const CHARGING_FLAG_DEBOUNCE_MS = 30_000;
const MIN_GAP_FOR_HIDDEN_MS = 60_000;

let started = false;
let lastCheckAt = 0;
let connectSaved = false;
let lastSavedAt = 0;
let lastIntervalAt = 0;
let stableCharging: boolean | undefined;
let pendingCharging: { value: boolean; since: number } | undefined;
let saving = false;

const isReady = () => bluetoothState.elmDeviceStatus === 'ready';

const keyParamsFresh = () =>
	getSnapshotProblems(
		createSnapshot(paramsState.values, 'auto', Date.now(), undefined, [...KEY_FIELDS])
	).ok;

function currentChargingFlag(now: number) {
	const series = paramsState.values.isBatteryCharging;
	const last = series?.[series.length - 1];
	return last && now - last.timestamp <= STALE_AFTER_MS ? Boolean(last.value) : undefined;
}

/** Returns a reason if the charging flag has changed and stayed changed long enough. */
function chargingChange(now: number): AutoReason | undefined {
	const flag = currentChargingFlag(now);
	if (flag === undefined) {
		pendingCharging = undefined;
		return undefined;
	}

	if (stableCharging === undefined) {
		stableCharging = flag;
		return undefined;
	}
	if (flag === stableCharging) {
		pendingCharging = undefined;
		return undefined;
	}
	if (!pendingCharging || pendingCharging.value !== flag) {
		pendingCharging = { value: flag, since: now };
		return undefined;
	}
	if (now - pendingCharging.since < CHARGING_FLAG_DEBOUNCE_MS) return undefined;

	stableCharging = flag;
	pendingCharging = undefined;
	return flag ? 'chargingStarted' : 'chargingStopped';
}

async function save(reason: AutoReason, now: number) {
	saving = true;
	try {
		await saveAutoSnapshot(reason);
		lastSavedAt = now;
		lastIntervalAt = now;
		if (reason === 'connect') connectSaved = true;
	} catch (error) {
		console.error('Auto snapshot failed', error);
	} finally {
		saving = false;
	}
}

async function tick() {
	if (!isReady()) {
		connectSaved = false;
		stableCharging = undefined;
		pendingCharging = undefined;
		return;
	}
	if (!analyticsSettings.autoSnapshots || saving) return;

	const now = Date.now();
	if (now - lastCheckAt < CHECK_EVERY_MS) return;
	lastCheckAt = now;

	if (!keyParamsFresh()) return;

	const chargingReason = chargingChange(now);
	const intervalMs = Math.max(1, analyticsSettings.autoSnapshotIntervalMin) * 60_000;

	const reason: AutoReason | undefined = !connectSaved
		? 'connect'
		: (chargingReason ?? (now - lastIntervalAt >= intervalMs ? 'interval' : undefined));

	if (reason) await save(reason, now);
}

function onVisibilityChange() {
	if (document.visibilityState !== 'hidden') return;
	if (!analyticsSettings.autoSnapshots || !isReady() || saving) return;
	const now = Date.now();
	if (now - lastSavedAt < MIN_GAP_FOR_HIDDEN_MS || !keyParamsFresh()) return;
	save('hidden', now);
}

export function startAutoSave() {
	if (started) return;
	started = true;

	$effect.root(() => {
		$effect(() => {
			void bluetoothState.heartbeat;
			void bluetoothState.elmDeviceStatus;
			untrack(() => tick());
		});
	});

	document.addEventListener('visibilitychange', onVisibilityChange);
}
