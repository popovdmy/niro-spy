import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { deliveryState } from './delivery.svelte';
import { scheduleSync } from './sync-scheduler';

const { listeners } = vi.hoisted(() => ({ listeners: [] as ((urgent: boolean) => void)[] }));
vi.mock('./analytics.store.svelte', () => ({
	analyticsMeta: {},
	analyticsSettings: { gistToken: '', gistId: '', repositoryToken: '' },
	analyticsState: { snapshots: [], sessions: [], loaded: true },
	onDataChange: (listener: (urgent: boolean) => void) => listeners.push(listener)
}));

const setVisibility = (value: 'visible' | 'hidden') => {
	Object.defineProperty(document, 'visibilityState', { configurable: true, value });
	document.dispatchEvent(new Event('visibilitychange'));
};

describe('sending snapshots', () => {
	let pending = false;
	let fail = false;
	const sync = vi.fn(async () => {
		if (fail) throw new Error('no answer');
		pending = false;
	});
	const change = (urgent = true) => {
		pending = true;
		listeners.at(-1)!(urgent);
	};

	beforeEach(async () => {
		vi.useFakeTimers();
		pending = false;
		fail = false;
		setVisibility('visible');
		scheduleSync(
			() => true,
			() => false,
			sync,
			() => pending
		);
		await vi.advanceTimersByTimeAsync(1_000); // the startup run
		sync.mockClear();
	});
	afterEach(() => {
		vi.clearAllTimers();
		vi.useRealTimers();
	});

	it('goes out a second after the snapshot', async () => {
		change();
		await vi.advanceTimersByTimeAsync(1_000);
		expect(sync).toHaveBeenCalledTimes(1);
	});

	it('is sent when the screen turns off right after the snapshot (29 Dec, 16:44)', async () => {
		change();
		await vi.advanceTimersByTimeAsync(300);
		setVisibility('hidden');
		await vi.advanceTimersByTimeAsync(1);
		expect(sync).toHaveBeenCalledTimes(1);
	});

	it('a snapshot taken while going to the background is sent too', async () => {
		setVisibility('hidden');
		change();
		await vi.advanceTimersByTimeAsync(1_000);
		expect(sync).toHaveBeenCalledTimes(1);
	});

	it('is retried until it is delivered', async () => {
		fail = true;
		change();
		await vi.advanceTimersByTimeAsync(1_000);
		await vi.advanceTimersByTimeAsync(15_000);
		expect(sync).toHaveBeenCalledTimes(2);
		fail = false;
		await vi.advanceTimersByTimeAsync(30_000);
		expect(sync).toHaveBeenCalledTimes(3);
		expect(pending).toBe(false);
	});

	it('does nothing in the background when everything is sent', async () => {
		setVisibility('hidden');
		await vi.advanceTimersByTimeAsync(30 * 60_000);
		expect(sync).not.toHaveBeenCalled();
	});
});

describe('delivery state', () => {
	const base = { configured: true, busy: false, pending: false, online: true };
	it('says "sent" only when nothing is waiting and nothing failed', () => {
		expect(deliveryState(base)).toBe('sent');
		expect(deliveryState({ ...base, pending: true })).toBe('waiting');
		expect(deliveryState({ ...base, pending: true, busy: true })).toBe('sending');
		expect(deliveryState({ ...base, pending: true, online: false })).toBe('offline');
		expect(deliveryState({ ...base, pending: true, error: '401' })).toBe('failed');
		expect(deliveryState({ ...base, error: '401' })).toBe('failed');
		expect(deliveryState({ ...base, configured: false, pending: true })).toBe('off');
	});
	it('the periodic check does not flicker', () => {
		expect(deliveryState({ ...base, busy: true })).toBe('sent');
	});
});
