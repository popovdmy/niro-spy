export const toast = $state({ message: '', error: false });

let timer: ReturnType<typeof setTimeout> | undefined;

export function flash(message: string, error = false, ms = error ? 6000 : 3000) {
	toast.message = message;
	toast.error = error;
	clearTimeout(timer);
	timer = setTimeout(() => (toast.message = ''), ms);
}

/** Runs an async action, reporting errors in the toast. */
export async function runAction(action: () => Promise<unknown>, success?: string) {
	try {
		await action();
		if (success) flash(success);
	} catch (error) {
		flash(String(error instanceof Error ? error.message : error), true);
	}
}
