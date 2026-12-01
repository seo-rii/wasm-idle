const maxElfBytes = 64 * 1024 * 1024;
const maxStdinBytes = 64 * 1024;
const timeoutMs = 60_000;

/** Run a compiled static x86-64 ELF in a fresh, disposable browser Worker. */
export async function runElf(bytes, stdin = '', { signal, onStarted } = {}) {
	signal?.throwIfAborted();
	if (!(bytes instanceof Uint8Array) || bytes.byteLength < 64 || bytes.byteLength > maxElfBytes) {
		throw new Error('Expected an ELF executable of at most 64 MiB.');
	}
	if (typeof stdin !== 'string' || stdin.length > maxStdinBytes) {
		throw new Error('Standard input must be text of at most 64 KiB.');
	}
	const input = new TextEncoder().encode(stdin);
	if (input.byteLength > maxStdinBytes) throw new Error('Standard input exceeds 64 KiB.');

	// Keep the compiler's artifact available for another run or download.
	const program = new Uint8Array(bytes);
	const assetsUrl = new URL('../../unkernel/', document.baseURI).href;
	const worker = new Worker(new URL('./run-elf.worker.js', import.meta.url), { type: 'module' });
	let timer, abort;
	try {
		return await new Promise((resolve, reject) => {
			abort = () => reject(signal.reason);
			signal?.addEventListener('abort', abort, { once: true });
			timer = setTimeout(
				() => reject(new Error('Execution timed out after 60 seconds.')),
				timeoutMs
			);
			worker.onerror = (event) =>
				reject(new Error(event.message || 'The execution Worker failed.'));
			worker.onmessageerror = () => reject(new Error('Could not read the execution result.'));
			worker.onmessage = ({ data }) => {
				if (data.started) onStarted?.();
				else if (data.error !== undefined) reject(new Error(data.error));
				else resolve(data.result);
			};
			worker.postMessage({ program, input, assetsUrl }, [program.buffer, input.buffer]);
		});
	} finally {
		clearTimeout(timer);
		signal?.removeEventListener('abort', abort);
		// This also interrupts a guest which is busy in synchronous Wasm or stuck during startup.
		worker.terminate();
	}
}
