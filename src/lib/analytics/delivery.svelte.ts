import { isInDemoMode } from '$lib/demo-mode.svelte';
import { flash } from '$lib/components/analytics/toast.svelte';
import { i18n } from '$lib/i18n/i18n';
import { analyticsMeta, analyticsSettings, analyticsState } from './analytics.store.svelte';
import { fmt } from './format';
import {
	publishToRepository,
	repositoryConfigured,
	repositoryPending,
	repositorySync
} from './repository-sync.svelte';
import { getValue } from './snapshot';
import { gistConfigured, gistPending, pushToGist, syncState } from './sync.svelte';

/**
 * One answer to "did my data leave this phone?" over both destinations: the private Gist (other
 * devices) and the public history on GitHub (Home Assistant).
 */
export type DeliveryState = 'off' | 'sending' | 'offline' | 'failed' | 'waiting' | 'sent';

export function deliveryState(input: {
	configured: boolean;
	busy: boolean;
	pending: boolean;
	online: boolean;
	error?: string;
}): DeliveryState {
	if (!input.configured) return 'off';
	if (input.busy && (input.pending || input.error)) return 'sending';
	if (input.pending && !input.online) return 'offline';
	if (input.error) return 'failed';
	return input.pending ? 'waiting' : 'sent';
}

const network = $state({ online: true });

const pending = () => gistPending() || repositoryPending();
const error = () =>
	(gistConfigured() ? analyticsMeta.lastSyncError : undefined) ??
	(repositoryConfigured() ? repositorySync.error : undefined);

export const delivery = {
	get state(): DeliveryState {
		return deliveryState({
			configured:
				!isInDemoMode && analyticsState.loaded && (gistConfigured() || repositoryConfigured()),
			busy: syncState.busy || repositorySync.busy,
			pending: pending(),
			online: network.online,
			error: error()
		});
	},
	get error() {
		return error();
	},
	/** Snapshots taken after the last one that reached every destination. */
	get unsentSnapshots() {
		const sentAt = Math.min(
			gistConfigured() ? (analyticsMeta.sentSnapshotAt ?? 0) : Infinity,
			repositoryConfigured() ? (analyticsMeta.publishedSnapshotAt ?? 0) : Infinity
		);
		return analyticsState.snapshots.filter((snapshot) => snapshot.createdAt > sentAt).length;
	}
};

/** "29.12, 16:44 · 44 % · 41574 km" of the newest snapshot that has the main values. */
export function lastSnapshotLabel() {
	const last = analyticsState.snapshots.find(
		(snapshot) =>
			getValue(snapshot, 'socDisplay') !== undefined &&
			getValue(snapshot, 'odometerKm') !== undefined
	);
	if (!last) return undefined;
	return i18n.t('delivery.snapshot', {
		at: new Date(last.createdAt).toLocaleString(i18n.dateLocale, {
			day: '2-digit',
			month: '2-digit',
			hour: '2-digit',
			minute: '2-digit'
		}),
		soc: fmt(getValue(last, 'socDisplay'), 0),
		km: fmt(getValue(last, 'odometerKm'), 0)
	});
}

/** The button: sends to every destination now and says how it went. */
export async function sendNow() {
	try {
		if (gistConfigured()) await pushToGist();
		if (repositoryConfigured()) await publishToRepository(true);
	} catch (reason) {
		flash(
			i18n.t('delivery.failedToast', {
				error: reason instanceof Error ? reason.message : String(reason)
			}),
			true
		);
	}
}

/* System notifications: the only thing visible once the app is closed or the screen is off. */

const TAG = 'niro-spy-delivery';
export const notifications = $state<{ permission: NotificationPermission | 'unsupported' }>({
	permission: 'unsupported'
});

export async function askForNotifications() {
	notifications.permission = await Notification.requestPermission();
}

async function notify(title: string, body: string) {
	if (notifications.permission !== 'granted') return;
	const registration = await navigator.serviceWorker?.getRegistration();
	await registration?.showNotification(title, {
		body,
		tag: TAG,
		silent: true,
		icon: 'web-app-manifest-192x192.png'
	});
}

async function clearNotification() {
	const registration = await navigator.serviceWorker?.getRegistration();
	for (const shown of (await registration?.getNotifications({ tag: TAG })) ?? []) shown.close();
}

let started = false;

export function startDelivery() {
	if (started || isInDemoMode) return;
	started = true;
	network.online = navigator.onLine;
	if ('Notification' in window) notifications.permission = Notification.permission;
	window.addEventListener('online', () => (network.online = true));
	window.addEventListener('offline', () => (network.online = false));

	const isUnsent = () => delivery.state !== 'off' && delivery.state !== 'sent';
	/** A notification saying "not sent yet" is on the phone and has to be resolved. */
	let warned = false;
	document.addEventListener('visibilitychange', () => {
		if (document.visibilityState === 'visible') {
			warned = false;
			void clearNotification().catch(() => undefined);
		} else if (isUnsent() && pending()) {
			warned = true;
			void notify(i18n.t('delivery.pushWaiting'), i18n.t('delivery.pushWaitingText')).catch(
				() => undefined
			);
		}
	});

	$effect.root(() => {
		let wasPending = false;
		$effect(() => {
			const state = delivery.state;
			if (state === 'off') return;
			if (state !== 'sent') {
				wasPending ||= pending();
				return;
			}
			if (!wasPending) return;
			wasPending = false;
			const label = lastSnapshotLabel() ?? '';
			if (document.visibilityState === 'hidden') {
				if (warned) void notify(i18n.t('delivery.pushSent'), label).catch(() => undefined);
				warned = false;
			} else if (analyticsState.snapshots[0]?.reason !== 'interval') {
				// Snapshots every few minutes only update the bar.
				flash(i18n.t('delivery.sentToast', { snapshot: label }), false, 5000);
			}
		});
	});
}

/** Automatic sending is off: data leaves the phone only with the button. */
export const sendsAutomatically = () =>
	(!gistConfigured() || analyticsSettings.gistAutoSync) &&
	(!repositoryConfigured() || analyticsSettings.repositoryAutoSync);
