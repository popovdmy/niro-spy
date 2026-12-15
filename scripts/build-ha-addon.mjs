// Bundles the shared analytics (src/lib/ha/ha-core.ts) into the Home Assistant add-on.
// The add-on folder is built by Home Assistant on its own, so the bundle is committed.
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));

/**
 * Shared with the freshness test (src/lib/ha/bundle.spec.ts).
 * @type {import('esbuild').BuildOptions & { outfile: string }}
 */
export const options = {
	entryPoints: [`${root}src/lib/ha/ha-core.ts`],
	outfile: `${root}ha-addon/niro_spy/niro-core.mjs`,
	bundle: true,
	format: 'esm',
	platform: 'node',
	target: 'node20',
	alias: { $lib: `${root}src/lib` },
	banner: {
		js: '// Сгенерировано из src/lib/ha/ha-core.ts командой `npm run build:ha-addon`. Не редактировать вручную.'
	},
	logLevel: 'info'
};

if (process.argv[1] === fileURLToPath(import.meta.url)) await build(options);
