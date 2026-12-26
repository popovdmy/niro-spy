import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { importBackup, receiveOwnership } from './analytics.store.svelte';
import { pushToGist } from './sync.svelte';

const { gistId, deviceId } = vi.hoisted(() => ({
	gistId: '0123456789abcdef0123456789abcdef',
	deviceId: '50a08126-9d62-40da-a4e3-24fb1e0a37ad'
}));

vi.mock('./analytics.store.svelte', () => ({
	analyticsMeta: {},
	analyticsSettings: { gistToken: 'test-token', gistId },
	exportBackup: async () => ({
		app: 'niro-spy',
		format: 'analytics-backup',
		version: 2,
		snapshots: [],
		sessions: []
	}),
	importBackup: vi.fn(),
	onDataChange: vi.fn(),
	receiveOwnership: vi.fn(),
	saveAnalyticsSettings: vi.fn(),
	saveMeta: vi.fn()
}));
vi.mock('./repository-sync.svelte', () => ({ queueRepositorySync: vi.fn() }));

const legacyFile = 'niro-spy-backup.json';
const deviceFile = `niro-spy-device-${deviceId}.json`;
const format = 'analytics-backup';
const legacy = {
	format,
	settings: { ownership: { odometerKm: 40000, kwhPer100: 20, updatedAt: 1 } },
	snapshots: [{ id: 'legacy', createdAt: 0, kind: 'manual', params: {} }],
	sessions: []
};
const other = {
	format,
	settings: { ownership: { odometerKm: 40404, kwhPer100: 15, updatedAt: 2 } },
	snapshots: [{ id: 'other', createdAt: 1, kind: 'manual', params: {} }],
	sessions: []
};

describe('Gist backup sync', () => {
	beforeEach(() => {
		localStorage.setItem('niroSpyGistDeviceId', deviceId);
		Object.defineProperty(navigator, 'locks', {
			configurable: true,
			value: { request: async (_name: string, callback: () => Promise<unknown>) => callback() }
		});
	});
	afterEach(() => {
		localStorage.clear();
		vi.unstubAllGlobals();
	});

	it('merges legacy data and another browser before writing only this browser file', async () => {
		const request = vi.fn(async (_url: string, options?: RequestInit) => {
			if (options?.method === 'PATCH') return Response.json({});
			return Response.json({
				public: false,
				files: {
					[legacyFile]: { content: JSON.stringify(legacy) },
					'niro-spy-device-a7e06cf8-c3ff-4861-b0f6-4f66dcde0ee4.json': {
						content: JSON.stringify(other)
					}
				}
			});
		});
		vi.stubGlobal('fetch', request);
		await pushToGist();
		expect(importBackup).toHaveBeenCalledWith(
			{ format, snapshots: [...legacy.snapshots, ...other.snapshots], sessions: [] },
			false
		);
		// The latest edit of the purchase odometer among all devices.
		expect(receiveOwnership).toHaveBeenCalledWith(other.settings.ownership);
		expect(request.mock.calls).toHaveLength(2);
		expect(Object.keys(JSON.parse(request.mock.calls[1][1]?.body as string).files)).toEqual([
			deviceFile
		]);
	});

	it('does not write when a truncated remote file cannot be downloaded', async () => {
		const request = vi.fn(async (url: string) => {
			if (String(url).startsWith('https://gist.githubusercontent.com'))
				return new Response(null, { status: 503 });
			return Response.json({
				public: false,
				files: {
					[legacyFile]: {
						truncated: true,
						raw_url: 'https://gist.githubusercontent.com/user/gist/raw'
					}
				}
			});
		});
		vi.stubGlobal('fetch', request);
		await expect(pushToGist()).rejects.toThrow('503');
		expect(importBackup).not.toHaveBeenCalled();
		expect(request.mock.calls).toHaveLength(2);
	});
});
