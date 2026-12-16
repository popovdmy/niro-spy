import { analyzeTrip, SESSION_FIELDS, type TestSession } from './sessions';
import { COMPACT_FIELDS, type Snapshot } from './snapshot';
import { buildChargeEntries, buildTripEntries } from './stats';
import { DEFAULT_TARIFF } from './tariff';
import { buildSegments } from './timeline';
import type { History } from './history';

export const PUBLIC_FORMAT = 'niro-spy-vehicle-history';
const fields = new Set([
	...COMPACT_FIELDS,
	'cellVoltageDifference',
	'batteryTemp1',
	'batteryTemp2',
	'batteryTemp3',
	'batteryTemp4'
]);
const kinds = ['manual', 'auto', 'chargingStart', 'chargingEnd', 'tripStart', 'tripEnd'];
const reasons = ['connect', 'interval', 'chargingStarted', 'chargingStopped', 'hidden'];
export const isPublicField = (field: string) =>
	fields.has(field) || /^cellVoltage(?:0[1-9]|[1-8][0-9]|9[0-8])$/.test(field);

const iso = (time?: number) =>
	time !== undefined && Math.abs(time) <= 8.64e15 ? new Date(time).toISOString() : undefined;
const number = (value?: number) => (Number.isFinite(value) ? value : undefined);

async function publicId(id: string) {
	if (/^(?:detected-)?[a-z0-9]{7,9}-[a-z0-9]{1,6}$/.test(id) || /^import-[a-f0-9]{64}$/.test(id))
		return id;
	const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(id)));
	return 'import-' + Array.from(hash, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function publicSnapshot(snapshot: Snapshot): Promise<Snapshot> {
	return {
		id: await publicId(snapshot.id),
		kind: kinds.includes(snapshot.kind) ? snapshot.kind : 'manual',
		createdAt: snapshot.createdAt,
		reason: snapshot.reason && reasons.includes(snapshot.reason) ? snapshot.reason : undefined,
		params: Object.fromEntries(
			Object.keys(snapshot.params)
				.filter(isPublicField)
				.sort()
				.flatMap((field) => {
					const { v, t } = snapshot.params[field];
					return Number.isFinite(v) && Number.isFinite(t) ? [[field, { v, t }]] : [];
				})
		)
	};
}

async function publicSession(session: TestSession): Promise<TestSession> {
	return {
		id: await publicId(session.id),
		kind: session.kind,
		source: session.source === 'auto' || session.source === 'manual' ? session.source : 'test',
		updatedAt: number(session.updatedAt),
		fieldUpdatedAt: Object.fromEntries(
			// Prices stay private: the public file knows only that a charge was public and AC/DC.
			SESSION_FIELDS.filter(
				(field) =>
					field !== 'note' &&
					field !== 'nightShareOverride' &&
					field !== 'pricePerKwh' &&
					field !== 'totalCost'
			).flatMap((field) => {
				const version = number(session.fieldUpdatedAt?.[field]);
				return version === undefined ? [] : [[field, version]];
			})
		),
		start: session.start && (await publicSnapshot(session.start)),
		end: session.end && (await publicSnapshot(session.end)),
		startedAt: number(session.startedAt),
		endedAt: number(session.endedAt),
		chargeEndedAt: number(session.chargeEndedAt),
		chargeStartedAt: number(session.chargeStartedAt),
		gridKwh: number(session.gridKwh),
		gridKwhEstimated: session.gridKwhEstimated === true ? true : undefined,
		gridKwhStart: number(session.gridKwhStart),
		gridKwhEnd: number(session.gridKwhEnd),
		socStart: number(session.socStart),
		socEnd: number(session.socEnd),
		odometer: number(session.odometer),
		location: session.location === 'public' ? 'public' : undefined,
		chargerType:
			session.chargerType === 'AC' || session.chargerType === 'DC' ? session.chargerType : undefined
	};
}

/** The only input to public serialization. Private backup fields are never copied. */
export async function projectPublicHistory(history: History): Promise<History> {
	const [snapshots, sessions] = await Promise.all([
		Promise.all(history.snapshots.map(publicSnapshot)),
		Promise.all(history.sessions.map(publicSession))
	]);
	return { snapshots, sessions };
}

export async function serializePublicHistory(history: History) {
	const { snapshots, sessions } = await projectPublicHistory(history);
	const segments = buildSegments(snapshots);
	const charges = buildChargeEntries(sessions, segments, snapshots, {
		tariff: DEFAULT_TARIFF,
		nominalCapacityKwh: 64,
		defaultChargingEfficiency: 0.9
	}).map((entry) => ({
		id: entry.id,
		source: entry.source,
		startAt: iso(entry.startAt),
		endAt: iso(entry.endAt),
		timeSource: entry.timeSource,
		bmsChargingAtLastSnapshot: entry.bmsChargingAtLastSnapshot,
		snapshotIds: entry.segment
			? [entry.segment.start.id, entry.segment.end.id]
			: [entry.session?.start?.id, entry.session?.end?.id].filter(Boolean),
		odometerKm: entry.odometer,
		socStartPct: entry.socStart,
		socEndPct: entry.socEnd,
		socChangePercentagePoints:
			entry.socStart !== undefined && entry.socEnd !== undefined
				? entry.socEnd - entry.socStart
				: undefined,
		batteryKwhBms: entry.batteryKwh,
		gridKwhChargerManual: entry.gridEstimated ? undefined : entry.gridKwh,
		gridKwhEstimated: entry.gridEstimated ? entry.gridKwh : undefined,
		capacityKwhEstimated: entry.capacity
	}));
	const trips: {
		source: 'detected' | 'test';
		startAt?: string;
		endAt?: string;
		snapshotIds: string[];
		distanceKm?: number;
		netKwhBms?: number;
		regenKwhBms?: number;
		kwhPer100Km?: number;
	}[] = buildTripEntries(segments).map((trip) => ({
		source: 'detected',
		startAt: iso(trip.segment.start.createdAt),
		endAt: iso(trip.segment.end.createdAt),
		snapshotIds: [trip.segment.start.id, trip.segment.end.id],
		distanceKm: trip.distanceKm,
		netKwhBms: trip.netKwh,
		regenKwhBms: trip.regenKwh,
		kwhPer100Km: trip.consumption
	}));
	for (const session of sessions) {
		if (session.kind !== 'trip' || !session.start || !session.end) continue;
		const trip = analyzeTrip(session, 64);
		if (!trip.done) continue;
		trips.push({
			source: 'test',
			startAt: iso(session.start.createdAt),
			endAt: iso(session.end.createdAt),
			snapshotIds: [session.start.id, session.end.id],
			distanceKm: trip.distanceKm,
			netKwhBms: trip.netKwh,
			regenKwhBms: trip.regenerated,
			kwhPer100Km: trip.consumption
		});
	}
	return {
		format: PUBLIC_FORMAT,
		version: 1,
		units: {
			odometerKm: 'km',
			vehicleSpeed: 'km/h',
			socBms: '%',
			socDisplay: '%',
			soh: '%',
			batteryPower: 'W',
			batteryCurrent: 'A',
			batteryVoltage: 'V',
			cellVoltageNN: 'V',
			cumulativeEnergyCharged: 'kWh',
			cumulativeEnergyDischarged: 'kWh',
			cumulativeCapacityCharged: 'Ah',
			cumulativeCapacityDischarged: 'Ah',
			temperature: '°C',
			timestamps: 'Unix milliseconds or ISO 8601 UTC'
		},
		snapshots: snapshots.map((snapshot) => ({ ...snapshot, takenAt: iso(snapshot.createdAt) })),
		sessions,
		charges,
		trips
	};
}
