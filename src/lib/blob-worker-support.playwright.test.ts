// @vitest-environment node

import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { build } from 'esbuild';
import { chromium, type Browser } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { resolveChromiumExecutable } from '../../scripts/rust-browser-probe-lib.mjs';

declare global {
	interface Window {
		supportsBlobWorkers: typeof import('../../packages/core/src/blob-worker-support').supportsBlobWorkers;
	}
}

const enabled = process.env.WASM_IDLE_RUN_REAL_BROWSER_ASSET_CACHE === '1';

describe.skipIf(!enabled)('Blob Worker support in Chromium', () => {
	let browser: Browser;
	let server: Server;

	beforeAll(async () => {
		const bundled = await build({
			stdin: {
				contents: `import { supportsBlobWorkers } from './packages/core/src/blob-worker-support.ts';
					window.supportsBlobWorkers = supportsBlobWorkers;`,
				resolveDir: process.cwd()
			},
			bundle: true,
			write: false
		});
		server = createServer((request, response) => {
			const { pathname, searchParams } = new URL(request.url || '/', 'http://fixture.test');
			if (pathname === '/harness.js') {
				response.setHeader('Content-Type', 'text/javascript');
				response.end(bundled.outputFiles[0].text);
				return;
			}
			const policy = searchParams.get('policy');
			if (policy) response.setHeader('Content-Security-Policy', policy);
			response.setHeader('Content-Type', 'text/html');
			response.end('<!doctype html><script src="/harness.js"></script>');
		});
		await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
		browser = await chromium.launch({
			executablePath: await resolveChromiumExecutable(
				process.env.WASM_IDLE_CHROMIUM_EXECUTABLE || ''
			)
		});
	}, 30_000);

	afterAll(async () => {
		await browser?.close();
		if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
	});

	it.each([
		['', true],
		["script-src 'self' blob:; worker-src 'self' blob:; connect-src 'self' blob:", true],
		["worker-src 'self'", false],
		["script-src 'self' blob:; worker-src 'self' blob:; connect-src 'self'", false],
		["script-src 'self'; worker-src 'self' blob:; connect-src 'self' blob:", false]
	])('under the policy "%s" is %s', async (policy, supported) => {
		const page = await browser.newPage();
		const { port } = server.address() as AddressInfo;
		await page.goto(`http://127.0.0.1:${port}/?policy=${encodeURIComponent(policy)}`);
		const start = Date.now();
		expect(await page.evaluate(() => window.supportsBlobWorkers())).toBe(supported);
		// A blocked Worker is noticed at once, not by the time limit.
		expect(Date.now() - start).toBeLessThan(5_000);
		await page.close();
	});
});
