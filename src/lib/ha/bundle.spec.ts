import { build } from 'esbuild';
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { options } from '../../../scripts/build-ha-addon.mjs';

describe('Home Assistant add-on bundle', () => {
	it('is up to date with src (run `npm run build:ha-addon`)', async () => {
		const result = await build({ ...options, write: false, logLevel: 'silent' });
		const committed = fs.readFileSync(options.outfile, 'utf8');
		expect(result.outputFiles?.[0]?.text === committed).toBe(true);
	});
});
