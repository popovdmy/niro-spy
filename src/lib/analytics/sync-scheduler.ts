import { onDataChange } from './analytics.store.svelte';

const URGENT_MS = 1_000;
const INTERVAL_SNAPSHOT_MS = 120_000;
const BUSY_RETRY_MS = 2_000;
const FIRST_RETRY_MS = 15_000;
const PERIOD_MS = 5 * 60_000;

/**
 * Sends changes soon after they are made. Unsent data (`pending`) is also sent when the app goes
 * to the background or the screen turns off (the browser still gives a page some seconds then),
 * and is retried until it is delivered. Startup and foreground runs cover what was left from an
 * earlier session or made in another tab.
 */
export function scheduleSync(
	enabled: () => boolean,
	busy: () => boolean,
	sync: () => Promise<unknown>,
	pending: () => boolean
) {
	let timer: ReturnType<typeof setTimeout>;
	let dueAt = Infinity;
	let failures = 0;
	const run = async () => {
		dueAt = Infinity;
		if (!enabled() || !navigator.onLine) return;
		if (document.visibilityState === 'hidden' && !pending()) return;
		if (busy()) {
			queue(BUSY_RETRY_MS);
			return;
		}
		try {
			await sync();
			failures = 0;
		} catch {
			// The status is shown by the delivery bar and the corresponding sync panel.
			if (pending()) queue(Math.min(PERIOD_MS, FIRST_RETRY_MS * 2 ** failures++));
		}
	};
	const queue = (delay: number) => {
		if (!enabled() || Date.now() + delay >= dueAt) return;
		clearTimeout(timer);
		dueAt = Date.now() + delay;
		timer = setTimeout(run, delay);
	};
	onDataChange((urgent) => queue(urgent ? URGENT_MS : INTERVAL_SNAPSHOT_MS));
	window.addEventListener('online', () => queue(0));
	document.addEventListener('visibilitychange', () => {
		if (document.visibilityState === 'visible' || pending()) queue(0);
	});
	setInterval(() => queue(0), PERIOD_MS);
	queue(URGENT_MS);
	return () => queue(URGENT_MS);
}
