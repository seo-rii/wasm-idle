// @vitest-environment node

import { readFile } from 'node:fs/promises';

import { describe, expect, it } from 'vitest';

import {
	runBrowserPreparationScripts,
	runWithBrowserProbeSessionLock,
	shouldReuseProvidedBrowserUrl,
	startBrowserPreviewServer
} from '../../../scripts/browser-preview-server.mjs';
import {
	DEFAULT_GO_BROWSER_EXPECTED_OUTPUT,
	runGoBrowserProbe
} from '../../../scripts/go-browser-probe-lib.mjs';

const goBrowserTestTimeoutMs = Number(process.env.WASM_IDLE_GO_TEST_TIMEOUT_MS || '1500000');

describe('wasm-idle Go browser playwright integration', () => {
	it('expects the output produced by the current Go starter source', () => {
		expect(DEFAULT_GO_BROWSER_EXPECTED_OUTPUT).toBe('fibonacci=11');
	});

	it(
		'runs the real Go page path through the bundled wasm-go browser compiler',
		{
			skip: process.env.WASM_IDLE_RUN_REAL_BROWSER_GO !== '1',
			meta: {
				browser: true,
				requiredBrowser: !(process.env.WASM_IDLE_RUN_REAL_BROWSER_GO !== '1')
			},
			timeout: goBrowserTestTimeoutMs
		},
		async () => {
			expect.hasAssertions();

			await runWithBrowserProbeSessionLock(async () => {
				const configuredBrowserUrl = process.env.WASM_IDLE_BROWSER_URL || '';
				const serverMode =
					process.env.WASM_IDLE_BROWSER_SERVER_MODE === 'dev' ? 'dev' : 'preview';
				const runtimeManifest = JSON.parse(
					await readFile(
						new URL(
							'../../../static/wasm-go/runtime/runtime-manifest.v1.json',
							import.meta.url
						),
						'utf8'
					)
				) as {
					targets: Record<string, unknown>;
				};
				const expectedGoTargets = Object.keys(runtimeManifest.targets) as Array<
					'wasip1/wasm' | 'wasip2/wasm' | 'wasip3/wasm' | 'js/wasm'
				>;
				const useProvidedServer = shouldReuseProvidedBrowserUrl(configuredBrowserUrl);
				const previewServer = useProvidedServer
					? {
							origin: new URL(configuredBrowserUrl).origin,
							browserUrl: configuredBrowserUrl,
							close: async () => {}
						}
					: await (async () => {
							if (serverMode === 'preview') {
								await runBrowserPreparationScripts([
									'sync:wasm-go',
									'build:preview'
								]);
							}
							return await startBrowserPreviewServer(
								configuredBrowserUrl
									? {
											origin: new URL(configuredBrowserUrl).origin,
											basePath: new URL(configuredBrowserUrl).pathname,
											isolated: false,
											serverMode
										}
									: { origin: 'http://127.0.0.1:4373', serverMode, isolated: false }
							);
						})();

				try {
					for (const target of expectedGoTargets) {
						const summary = await runGoBrowserProbe({
							browserUrl: previewServer.browserUrl,
							runTimeoutMs: Number(
								process.env.WASM_IDLE_GO_RUN_TIMEOUT_MS || '300000'
							),
							stdinText: '5\n',
							expectedOutput: DEFAULT_GO_BROWSER_EXPECTED_OUTPUT,
							target,
							stdinMethod: 'keyboard'
						});

						const isolated =
							new URL(previewServer.browserUrl).searchParams.get('isolated') === '1';
						if (!useProvidedServer || isolated) expect(summary.activeState.crossOriginIsolated).toBe(isolated);
						expect(summary.activeState.sharedArrayBuffer).toBe(summary.activeState.crossOriginIsolated);
						expect(summary.activeState.serviceWorkerControlled).toBe(true);
						expect(summary.availableGoTargets).toEqual(expectedGoTargets);
						expect(summary.selectedGoTarget).toBe(target);
						expect(summary.pageErrors).toEqual([]);
						expect(summary.moduleResolutionErrors).toEqual([]);
						expect(summary.goConsoleErrors).toEqual([]);
						expect(summary.transcript).toContain(DEFAULT_GO_BROWSER_EXPECTED_OUTPUT);
						expect(summary.transcript).toContain('Process finished after');
						expect(
							summary.consoleTail.some((entry: string) =>
								entry.includes(
									`[wasm-idle:go-worker] compile start prepare=true target=${target}`
								)
							)
						).toBe(true);
						expect(
							summary.consoleTail.some((entry: string) =>
								entry.includes('[wasm-idle:go-worker] compile settled success=true')
							)
						).toBe(true);
						expect(
							summary.consoleTail.some((entry: string) =>
								entry.includes(
									`[wasm-idle:go-worker] runtime start target=${target}`
								)
							)
						).toBe(true);
						expect(
							summary.consoleTail.some((entry: string) =>
								entry.includes('[wasm-idle:go-worker] wasi run complete exitCode=0')
							)
						).toBe(true);
						expect(
							summary.consoleTail.some((entry: string) =>
								entry.includes('Failed to resolve module specifier')
							)
						).toBe(false);
					}
				} finally {
					await previewServer.close();
				}
			});
		}
	);
});
