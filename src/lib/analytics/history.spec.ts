import { describe, expect, it, vi } from 'vitest';
import { emptyHistory, mergeHistory, mergeSession } from './history';
import { serializePublicHistory } from './public-history';
import { publishHistory } from './repository';
import type { Snapshot } from './snapshot';

const snap = (
	id: string,
	createdAt: number,
	charged: number,
	reason?: Snapshot['reason']
): Snapshot => ({
	id,
	createdAt,
	kind: 'auto',
	reason,
	params: Object.fromEntries(
		Object.entries({
			odometerKm: 42000,
			cumulativeEnergyCharged: charged,
			cumulativeEnergyDischarged: 30,
			socDisplay: 40 + charged,
			cellVoltage01: 3.64
		}).map(([field, v]) => [field, { v, t: createdAt }])
	)
});

describe('history merge', () => {
	it('combines snapshots and never drops a field from an incomplete copy', () => {
		const full = snap('first', 10, 4);
		const partial = { ...full, params: { odometerKm: { v: 1, t: 1 } } };
		const merged = mergeHistory(
			{ snapshots: [full, snap('remote', 20, 7)], sessions: [] },
			{ snapshots: [partial, snap('local', 30, 8)], sessions: [] }
		);
		expect(merged.snapshots).toHaveLength(3);
		expect(merged.snapshots[0].params).toEqual(full.params);
	});

	it('preserves independent edits and explicit clears when an old copy resurfaces', () => {
		const legacy = { id: 'charge', kind: 'charging' as const, gridKwh: 20, endedAt: 100 };
		const deviceA = { ...legacy, gridKwh: undefined, fieldUpdatedAt: { gridKwh: 200 } };
		const deviceB = { ...legacy, chargeEndedAt: 90, fieldUpdatedAt: { chargeEndedAt: 300 } };
		const merged = mergeSession(deviceA, deviceB);
		expect(merged.gridKwh).toBeUndefined();
		expect(merged.chargeEndedAt).toBe(90);
		expect(mergeSession(legacy, merged).gridKwh).toBeUndefined();
	});
});

describe('public history', () => {
	it('publishes the allowlisted diagnostics and labels BMS, estimates and charger readings', async () => {
		const start = snap('start', 10, 4, 'chargingStarted');
		start.note = 'secret-note';
		start.params.vin = { v: 12345, t: 10 };
		start.params.latitude = { v: 42, t: 10 };
		start.params.longitude = { v: 11, t: 10 };
		const end = snap('end', 200, 8, 'chargingStopped');
		const history = {
			snapshots: [start, end],
			sessions: [
				{
					id: 'manual',
					kind: 'charging' as const,
					startedAt: 300,
					endedAt: 400,
					gridKwh: 21,
					note: 'secret-note'
				}
			],
			settings: { gistToken: 'secret-token', repositoryToken: 'secret-token' }
		};
		const encoded = JSON.stringify(await serializePublicHistory(history));
		expect(encoded).not.toMatch(/secret-|\b(?:vin|latitude|longitude|settings)\b/);
		const output = JSON.parse(encoded);
		expect(output.snapshots[0].params.cellVoltage01.v).toBe(3.64);
		expect(output.charges).toMatchObject([
			{ gridKwhChargerManual: 21, timeSource: 'charger_times_entered' },
			{ batteryKwhBms: 4, gridKwhEstimated: 4 / 0.9, timeSource: 'bms_transitions_observed' }
		]);
		expect(output.charges[0].gridKwhEstimated).toBeUndefined();
		expect(output.charges[1].gridKwhChargerManual).toBeUndefined();
	});

	it('rereads after a write conflict, retains the competing snapshot and skips unchanged writes', async () => {
		const remote = { snapshots: [snap('remote', 10, 4)], sessions: [] };
		const local = { snapshots: [snap('local', 30, 8)], sessions: [] };
		const format = async (history: typeof remote) =>
			JSON.stringify(await serializePublicHistory(history)) + '\n';
		let file = await format(remote);
		const branchState = vi.fn(async (_url: RequestInfo | URL, options?: RequestInit) => {
			if (options?.method === 'PUT') {
				const request = JSON.parse(options.body as string);
				if (request.sha === 'a'.repeat(40)) {
					file = await format({
						...remote,
						snapshots: [...remote.snapshots, snap('other', 20, 7)]
					});
					return new Response(null, { status: 409 });
				}
				expect(request.sha).toBe('b'.repeat(40));
				file = new TextDecoder().decode(
					Uint8Array.from(atob(request.content), (char) => char.charCodeAt(0))
				);
				return new Response(null, { status: 200 });
			}
			const initial = branchState.mock.calls.length === 1;
			return Response.json({
				type: 'file',
				sha: (initial ? 'a' : 'b').repeat(40),
				encoding: 'base64',
				content: btoa(String.fromCharCode(...new TextEncoder().encode(file)))
			});
		});
		expect(await publishHistory('test-token', local, branchState)).toBe(true);
		expect(JSON.parse(file).snapshots).toHaveLength(3);
		expect(await publishHistory('test-token', local, branchState)).toBe(true);
		expect(branchState.mock.calls).toHaveLength(5);
	});

	it('refuses to write when the existing file is incomplete', async () => {
		const request = vi.fn(async () =>
			Response.json({
				type: 'file',
				sha: 'a'.repeat(40),
				encoding: 'base64',
				content: btoa('{"format":"niro-spy-vehicle-history","version":1,"snapshots":[]}')
			})
		);
		await expect(publishHistory('test-token', emptyHistory(), request)).rejects.toThrow(
			'Запись отменена'
		);
		expect(request).toHaveBeenCalledTimes(1);
	});
});
