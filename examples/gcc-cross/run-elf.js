const maxElfBytes = 64 * 1024 * 1024;
const maxStdinBytes = 64 * 1024;
const timeoutMs = 60_000;

function inputBytes(value, remaining) {
	if (typeof value !== 'string' && !(value instanceof Uint8Array)) {
		throw new TypeError('Standard input must contain text or Uint8Array chunks.');
	}
	if (value.length > remaining) throw new Error('Standard input exceeds 64 KiB.');
	const bytes =
		typeof value === 'string' ? new TextEncoder().encode(value) : new Uint8Array(value);
	if (bytes.byteLength > remaining) throw new Error('Standard input exceeds 64 KiB.');
	return bytes;
}

/**
 * Run a static x86-64 ELF with preloaded text or a ReadableStream of text or bytes.
 * Pass aonohako: {} for a fresh judge workspace or specify workRoot and runId to replay one.
 */
export async function runElf(
	bytes,
	stdin = '',
	{ signal, onStarted, onStdout, onStderr, aonohako } = {}
) {
	signal?.throwIfAborted();
	if (!(bytes instanceof Uint8Array) || bytes.byteLength < 64 || bytes.byteLength > maxElfBytes) {
		throw new Error('Expected an ELF executable of at most 64 MiB.');
	}
	const streaming = typeof stdin?.getReader === 'function';
	const input = streaming ? null : inputBytes(stdin, maxStdinBytes);
	// Keep the compiler's artifact available for another run or download.
	const program = new Uint8Array(bytes);
	const assetsUrl = new URL('../../unkernel/', document.baseURI).href;
	const worker = new Worker(new URL('./run-elf.worker.js', import.meta.url), { type: 'module' });
	let timer, abort, reader;
	let active = true;
	let remaining = maxStdinBytes;
	const stdout = [];
	const stderr = [];
	try {
		if (streaming) reader = stdin.getReader();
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
			worker.onmessage = async ({ data }) => {
				try {
					if (data.started) onStarted?.();
					else if (data.read) {
						const { done, value } = await reader.read();
						if (!active) return;
						const chunk = done ? null : inputBytes(value, remaining);
						remaining -= chunk?.byteLength ?? 0;
						worker.postMessage({ stdin: chunk }, chunk ? [chunk.buffer] : []);
					} else if (data.stdout !== undefined) {
						stdout.push(data.stdout);
						onStdout?.(data.stdout);
					} else if (data.stderr !== undefined) {
						stderr.push(data.stderr);
						onStderr?.(data.stderr);
					} else if (data.error !== undefined) reject(new Error(data.error));
					else if (data.result) {
						resolve({
							...data.result,
							stdout: stdout.join(''),
							stderr: stderr.join('')
						});
					}
				} catch (error) {
					reject(error);
				}
			};
			worker.postMessage(
				{ program, input, assetsUrl, aonohako },
				input ? [program.buffer, input.buffer] : [program.buffer]
			);
		});
	} finally {
		active = false;
		clearTimeout(timer);
		signal?.removeEventListener('abort', abort);
		// This also interrupts a guest which is busy in synchronous Wasm or stuck during startup.
		worker.terminate();
		if (reader) {
			void reader.cancel().catch(() => {});
			reader.releaseLock();
		}
	}
}
