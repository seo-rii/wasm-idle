// @vitest-environment node

import { describe, expect, it } from 'vitest';

import {
	runBrowserPreparationScripts,
	runWithBrowserProbeSessionLock,
	shouldReuseProvidedBrowserUrl,
	startBrowserPreviewServer
} from '../../../scripts/browser-preview-server.mjs';
import { runTinyGoBrowserProbe } from '../../../scripts/tinygo-browser-probe-lib.mjs';

const tinyGoBrowserTestTimeoutMs = Number(process.env.WASM_IDLE_TINYGO_TEST_TIMEOUT_MS || '600000');

describe('wasm-idle TinyGo browser playwright integration', () => {
	it(
		'runs the real TinyGo page path through the browser runtime by default',
		{
			skip: process.env.WASM_IDLE_RUN_REAL_BROWSER_TINYGO !== '1',
			meta: {
				browser: true,
				requiredBrowser: !(process.env.WASM_IDLE_RUN_REAL_BROWSER_TINYGO !== '1')
			},
			timeout: tinyGoBrowserTestTimeoutMs
		},
		async () => {
			expect.hasAssertions();

			await runWithBrowserProbeSessionLock(async () => {
				const configuredBrowserUrl =
					process.env.WASM_IDLE_ORDINARY_BROWSER_URL ||
					process.env.WASM_IDLE_BROWSER_URL ||
					'';
				const isolated = Boolean(
					configuredBrowserUrl &&
					new URL(configuredBrowserUrl).searchParams.get('isolated') === '1'
				);
				const serverMode =
					process.env.WASM_IDLE_BROWSER_SERVER_MODE === 'dev' ? 'dev' : 'preview';
				const previewServer = shouldReuseProvidedBrowserUrl(configuredBrowserUrl)
					? {
							origin: new URL(configuredBrowserUrl).origin,
							browserUrl: configuredBrowserUrl,
							close: async () => {}
						}
					: await (async () => {
							if (serverMode === 'preview') {
								await runBrowserPreparationScripts([
									'sync:wasm-tinygo',
									'build:preview'
								]);
							}
							return await startBrowserPreviewServer(
								configuredBrowserUrl
									? {
											origin: new URL(configuredBrowserUrl).origin,
											basePath: new URL(configuredBrowserUrl).pathname,
											isolated,
											serverMode
										}
									: { origin: 'http://127.0.0.1:4273', serverMode, isolated }
							);
						})();

				try {
					const summary = await runTinyGoBrowserProbe({
						browserUrl: previewServer.browserUrl,
						runTimeoutMs: Number(
							process.env.WASM_IDLE_TINYGO_RUN_TIMEOUT_MS || '300000'
						),
						stdinText: '5\n'
					});

					expect(summary.activeState.crossOriginIsolated).toBe(isolated);
					expect(summary.activeState.sharedArrayBuffer).toBe(isolated);
					expect(summary.activeState.serviceWorkerControlled).toBe(true);
					expect(summary.pageErrors).toEqual([]);
					expect(summary.transcript).not.toContain('artifact probe failed:');
					expect(summary.transcript).toContain('upstream TinyGo toolchain assets loaded');
					expect(summary.transcript).toContain('upstream TinyGo phase: compile');
					expect(summary.transcript).toContain('upstream TinyGo artifact ready:');
					expect(summary.transcript).toContain('fibonacci=11');
					expect(summary.executionState).toMatchObject({
						language: 'TINYGO',
						status: 'completed',
						exitCode: 0
					});
					expect(
						summary.consoleTail.some((entry: string) =>
							entry.includes('[wasm-idle:tinygo-worker] wasi run complete exitCode=0')
						)
					).toBe(true);
				} finally {
					await previewServer.close();
				}
			});
		}
	);
});
