import { recordClangOperators, loadRuntimeManifest } from '@wasm-idle/llvm-core/clang';

const base = new URL('./', self.location.href);
async function run({ code, language, stdin }) {
	if (language === 'PY') {
		const { loadPyodide } = await import('./python/pyodide.mjs');
		const py = await loadPyodide({ indexURL: new URL('python/', base).href });
		const tracer = await (await fetch(new URL('record.py', base))).text();
		py.globals.set('_input_text', stdin);
		py.globals.set('_source_text', code);
		return JSON.parse(py.runPython(tracer));
	}
	const manifest = await loadRuntimeManifest(new URL('runtime-manifest.v1.json', base));
	return recordClangOperators({ runtimeBaseUrl: base, manifest }, { code, language, stdin });
}

self.onmessage = async ({ data }) => {
	try {
		self.postMessage({ result: await run(data) });
	} catch (error) {
		self.postMessage({ error: String(error) });
	}
};
