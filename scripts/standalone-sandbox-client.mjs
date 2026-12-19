// Browser fixture shared by a page and a nested module Worker.
import { createPlaygroundBinding, fetchPinnedRuntimeAsset } from '@wasm-idle/core';

export async function exercise({ id, rootUrl, receipt, path, source, stdin, invalid }) {
	const assets = { rootUrl };
	if (id === 'COCONUT') assets.python = { baseUrl: location.origin + '/pyodide/' };
	const binding = createPlaygroundBinding(assets, async (language) => {
		if (language !== id) throw new Error('Unexpected language');
		const bytes = await fetchPinnedRuntimeAsset({
			url: rootUrl + '/wasm-' + id.toLowerCase() + '/sandbox.mjs',
			receipt,
			maxAssetBytes: receipt.bytes
		});
		const url = URL.createObjectURL(new Blob([bytes], { type: 'text/javascript' }));
		try {
			const { default: Sandbox } = await import(url);
			return new Sandbox();
		} finally {
			URL.revokeObjectURL(url);
		}
	});
	try {
		const sandbox = await binding.terminalProps.playground.load(id);
		async function run(code, interactive, prepare = false) {
			const begin = performance.now();
			const elapsed = () => Math.round(performance.now() - begin);
			const times = {};
			const progress = {
				report(event) {
					if (event.kind === 'ready' && event.reason === 'started')
						times.started = elapsed();
				}
			};
			let output = '';
			sandbox.output = (value) => {
				output += value;
			};
			const options = {
				activePath: path,
				signal: AbortSignal.timeout(180000),
				limits: { runTimeoutMs: 120000 }
			};
			if (!interactive) options.stdin = stdin;
			await sandbox.load(code, false, [], options);
			times.loaded = elapsed();
			if (prepare) {
				await sandbox.run(code, true, false, undefined, [], options);
				times.prepared = elapsed();
			}
			try {
				const running = sandbox.run(code, false, false, progress, [], options);
				if (interactive) {
					sandbox.write(stdin);
					sandbox.eof();
				}
				const result = await running;
				times.done = elapsed();
				return { ok: result !== false, output, times };
			} catch (error) {
				return { ok: false, output, error: String(error) };
			}
		}
		const valid = await run(source, false, true);
		const terminal = await run(source, true);
		const failure = await run(invalid, false);
		return { valid, terminal, failure };
	} finally {
		await binding.dispose();
	}
}

if (typeof document === 'undefined') {
	self.onmessage = async ({ data }) => {
		try {
			self.postMessage(await exercise(data));
		} catch (error) {
			self.postMessage({ error: String(error) });
		}
	};
}
