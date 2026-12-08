import type { Page } from 'playwright-core';

/** Exercise a runtime worker with the same shared-memory or service-worker transport as the demo. */
export async function openWorkerBrowserPage(page: Page, base: string, isolated: boolean) {
	const probe = new URL('__worker_probe__', base).href;
	await page.route(probe, (route) =>
		route.fulfill({
			contentType: 'text/html',
			headers: isolated
				? {
						'Cross-Origin-Opener-Policy': 'same-origin',
						'Cross-Origin-Embedder-Policy': 'require-corp'
					}
				: {},
			body: '<!doctype html><title>Runtime integration</title>'
		})
	);
	await page.goto(probe);
	if ((await page.evaluate(() => crossOriginIsolated)) !== isolated) {
		throw new Error('Unexpected worker test isolation state.');
	}
	await page.evaluate(async (url) => {
		await navigator.serviceWorker.register(new URL('worker.js', url));
		await navigator.serviceWorker.ready;
	}, base);
	await page.waitForFunction(() => !!navigator.serviceWorker.controller);
	if (isolated) return;
	await page.evaluate(async (url) => {
		const channels = await new Function('url', 'return import(url)')(url);
		if (channels.syncChannelAvailable()) return;
		await new Promise<void>((resolve) => {
			const unsubscribe = channels.syncChannelStatus.subscribe((available: boolean) => {
				if (available) {
					unsubscribe();
					resolve();
				}
			});
		});
	}, new URL('src/lib/playground/syncWorkerChannel.ts', base).href);
}
