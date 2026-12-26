import { describe, expect, it } from 'vitest';
import { newerOwnership, ownershipStats, readOwnership } from './ownership';
import type { Snapshot } from './snapshot';
import type { ChargeEntry, TripEntry } from './stats';

const snapshot = (odometerKm: number, createdAt: number) =>
	({
		id: String(createdAt),
		createdAt,
		kind: 'manual',
		params: { odometerKm: { v: odometerKm, t: createdAt } }
	}) as unknown as Snapshot;
const snapshots = [snapshot(41492, 2), snapshot(40859, 1)];
const trips = [{ distanceKm: 600, netKwh: 120 }] as TripEntry[];
const entries = [{ cost: { total: 30 } }, {}] as ChargeEntry[];

describe('ownership', () => {
	it('counts from the purchase, with assumed consumption before the first snapshot', () => {
		const stats = ownershipStats({ odometerKm: 40404, kwhPer100: 15 }, snapshots, trips, entries)!;
		expect(stats.km).toBe(1088);
		expect(stats.untrackedKm).toBe(455);
		expect(stats.untrackedKwh).toBeCloseTo(68.25);
		expect(stats.kwhPer100).toBeCloseTo((188.25 / 1055) * 100);
		expect(stats.spentPer100).toBeCloseTo((30 / 1088) * 100);
	});

	it('needs the purchase odometer, snapshots, and a purchase before the first snapshot', () => {
		expect(ownershipStats({ kwhPer100: 15 }, snapshots, trips, entries)).toBeUndefined();
		expect(ownershipStats({ odometerKm: 1, kwhPer100: 15 }, [], [], [])).toBeUndefined();
		expect(ownershipStats({ odometerKm: 41000, kwhPer100: 15 }, snapshots, [], [])).toBeUndefined();
	});

	it('the newest edit wins, broken values are ignored', () => {
		const phone = { odometerKm: 40404, kwhPer100: 15, updatedAt: 2 };
		const old = { odometerKm: 40000, kwhPer100: 20, updatedAt: 1 };
		expect(newerOwnership(old, phone)).toBe(phone);
		expect(newerOwnership(phone, old)).toBe(phone);
		expect(newerOwnership({ kwhPer100: 15 }, phone)).toBe(phone);
		expect(readOwnership({ ownership: phone })).toEqual(phone);
		expect(readOwnership({ ownership: { ...phone, kwhPer100: 'x' } })).toBeUndefined();
		expect(readOwnership({ ownership: { kwhPer100: 15 } })).toBeUndefined();
		expect(readOwnership(undefined)).toBeUndefined();
	});
});
