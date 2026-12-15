import { isInDemoMode } from '$lib/demo-mode.svelte';
import { parseChargerSessions, type OcppSession } from './wallbox';

/**
 * Wallbox sessions published by the Home Assistant add-on into the private Gist
 * (`niro-spy-charger.json`). Read during every Gist sync, kept in this browser.
 */

const KEY = isInDemoMode ? 'niroSpyChargerSessionsDemo' : 'niroSpyChargerSessions';

type Stored = { sessions: OcppSession[]; receivedAt?: number };

function load(): Stored {
	try {
		const stored = JSON.parse(localStorage.getItem(KEY) ?? 'null');
		return stored
			? {
					sessions: parseChargerSessions({
						...stored,
						format: 'niro-spy-charger-sessions',
						version: 1
					}),
					receivedAt: stored.receivedAt
				}
			: { sessions: [] };
	} catch {
		return { sessions: [] };
	}
}

export const wallboxState = $state<Stored>(load());

/** Stores the sessions from the Gist file; a broken file never wipes known sessions. */
export function receiveChargerFile(data: unknown) {
	const sessions = parseChargerSessions(data);
	wallboxState.sessions = sessions;
	wallboxState.receivedAt = Date.now();
	localStorage.setItem(KEY, JSON.stringify({ sessions, receivedAt: wallboxState.receivedAt }));
}
