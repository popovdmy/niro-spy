import {
	connect as realConnect,
	mockConnect,
	mockStartDataReading,
	startDataReading as realStartDataReading
} from '$lib/bluetooth.store.svelte';
import { isInDemoMode } from '$lib/demo-mode.svelte';

/** Connects to the OBD scanner (or the demo) and starts reading data. Needs a user tap. */
export async function connectAndStartDataReading() {
	const connect = isInDemoMode ? mockConnect : realConnect;
	const startDataReading = isInDemoMode ? mockStartDataReading : realStartDataReading;
	const isConnectedSuccessfully = await connect();
	if (isConnectedSuccessfully) startDataReading();
	return Boolean(isConnectedSuccessfully);
}
