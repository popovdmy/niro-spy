import { onDataChange } from './analytics.store.svelte';

const URGENT_MS = 5_000;
const PERIOD_MS = 5 * 60_000;

/** Startup and foreground retries also cover updates saved before a reload or in another tab. */
export function scheduleSync(
	enabled: () => boolean,
	busy: () => boolean,
	sync: () => Promise<unknown>
) {
	let timer: ReturnType<typeof setTimeout>;
	let dueAt = Infinity;
	const queue = (delay: number) => {
		if (!enabled() || Date.now() + delay >= dueAt) return;
		clearTimeout(timer);
		dueAt = Date.now() + delay;
		timer = setTimeout(() => {
			dueAt = Infinity;
			if (!enabled() || !navigator.onLine || document.visibilityState === 'hidden') return;
			if (busy()) {
				queue(URGENT_MS);
				return;
			}
			void sync().catch(() => undefined); // Status is shown by the corresponding sync panel.
		}, delay);
	};
	onDataChange((urgent) => queue(urgent ? URGENT_MS : 120_000));
	window.addEventListener('online', () => queue(0));
	document.addEventListener('visibilitychange', () => {
		if (document.visibilityState === 'visible') queue(0);
	});
	setInterval(() => queue(0), PERIOD_MS);
	queue(URGENT_MS);
	return () => queue(URGENT_MS);
}
