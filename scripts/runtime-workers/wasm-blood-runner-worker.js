// Bundled with the shared WASI host by sync:wasm-blood.
import { Directory, File } from '@bjorn3/browser_wasi_shim';
import { executeBrowserClangArtifact } from '@wasm-idle/llvm-core/clang';
import { emitIrArgs, runBlood, runTool } from './blood-toolchain.js';
import { requestStdinChunk } from './pull-stdin.mjs';

// [path, size] of every file in the library image, in image order.
const libraryFiles = __WASM_IDLE_BLOOD_ASSET_LOCK__;
const encoder = new TextEncoder();

function createSharedStdinReader(channel) {
	if (channel?.reader) return (blocking) => channel.reader.readByte(blocking);
	if (
		!channel ||
		channel.protocol !== 'wasm-idle-static-stdin-ring' ||
		channel.protocolVersion !== 2 ||
		channel.controlBytes !== 16 ||
		!Number.isSafeInteger(channel.capacity) ||
		channel.capacity < 1 ||
		channel.capacity > 2 ** 31 ||
		typeof SharedArrayBuffer !== 'function' ||
		!(channel.buffer instanceof SharedArrayBuffer) ||
		channel.buffer.byteLength !== 16 + channel.capacity ||
		typeof Atomics.wait !== 'function'
	)
		throw new Error('Blood stdin requires the shared streaming stdin channel.');
	const control = new Int32Array(channel.buffer, 0, 4);
	// Keep rollover aligned with byte offsets, including non-power-of-two capacities.
	const counterRange = Math.floor(2 ** 32 / channel.capacity) * channel.capacity;
	const bytes = new Uint8Array(channel.buffer, 16, channel.capacity);
	return (blocking = true) => {
		while (true) {
			if (Atomics.load(control, 3) === 1)
				throw new Error('Blood streaming stdin was cancelled.');
			const write = Atomics.load(control, 0) >>> 0;
			const read = Atomics.load(control, 1) >>> 0;
			const available = (write - read + counterRange) % counterRange;
			if (write >= counterRange || read >= counterRange || available > channel.capacity)
				throw new Error('Blood stdin ring is corrupt.');
			if (available > 0) {
				const value = bytes[read % channel.capacity];
				Atomics.store(control, 1, (read + 1) % counterRange);
				return value;
			}
			if (Atomics.load(control, 2) === 1) return null;
			if (!blocking) return undefined;
			self.postMessage({ type: 'stdin-request' });
			// EOF/cancel may notify between the flag check and wait; recheck after a bounded wait.
			Atomics.wait(control, 0, write, 100);
		}
	};
}

/** Each call returns the input that is available now, or null at EOF. */
function createStdin({ stdinChannel, stdin, runId }) {
	if (!stdinChannel) {
		let input = stdin || null;
		return () => {
			const chunk = input;
			input = null;
			return chunk;
		};
	}
	if (stdinChannel.protocol === 'wasm-idle-message-stdin')
		return () => requestStdinChunk(runId, () => self.postMessage({ type: 'stdin-request' }));
	const readByte = createSharedStdinReader(stdinChannel);
	return () => {
		const chunk = [];
		let value = readByte(true);
		while (value !== null && value !== undefined) {
			chunk.push(value);
			value = chunk.length < 65536 ? readByte(false) : undefined;
		}
		return chunk.length ? Uint8Array.from(chunk) : null;
	};
}

function addFile(root, path, data) {
	const parts = path.split('/');
	const name = parts.pop();
	let directory = root;
	for (const part of [...parts, name])
		if (!part || part === '.' || part === '..')
			throw new Error(`Invalid Blood source path: ${path}`);
	for (const part of parts) {
		if (!directory.contents.has(part)) directory.contents.set(part, new Directory([]));
		directory = directory.contents.get(part);
	}
	const file = new File(new Uint8Array());
	file.data = data;
	directory.contents.set(name, file);
}

async function mountLibrary(image) {
	const bytes = new Uint8Array(await image.arrayBuffer());
	const root = new Directory([]);
	let offset = 0;
	for (const [path, size] of libraryFiles)
		addFile(root, path, bytes.subarray(offset, (offset += size)));
	if (offset !== bytes.length) throw new Error('Blood library image does not match its index');
	return Object.fromEntries(root.contents);
}

// Same rule as the judge: a program without its own package.blood starts at the active file's
// `main`, qualified by the `namespace` header when it has one.
const namespaceHeader =
	/^(?:\uFEFF)?(?:#![^\n]*(?:\n|$))?(?:\s|\/\/[^\n]*(?:\n|$))*namespace\s+((?:r#)?[A-Za-z_][A-Za-z0-9_]*(?:\s*\.\s*(?:r#)?[A-Za-z_][A-Za-z0-9_]*)*)/u;

function createPackage({ activePath, code, workspaceFiles }) {
	const work = new Directory([]);
	const sources = new Map(workspaceFiles.map(({ path, content }) => [path, content]));
	sources.set(activePath, code);
	if (!sources.has('package.blood')) {
		const namespace = namespaceHeader.exec(code)?.[1].replace(/\s/gu, '');
		const entry = namespace ? `${namespace}.main` : 'main';
		sources.set(
			'package.blood',
			`Package {\n    name: "submission"\n    version: "0.1.0"\n    entry: "${entry}"\n}\n`
		);
	}
	for (const [path, content] of sources)
		if (path.endsWith('.blood')) addFile(work, path, encoder.encode(content));
	return work;
}

async function runLlvm(module, name, args, work) {
	const { exitCode, output } = await runTool(module, name, args, { work });
	if (exitCode) throw new Error(`${name} rejected Blood's output (${exitCode})\n${output}`);
}

const clangArgs = [
	'-cc1',
	'-triple',
	'wasm32-unknown-wasip1',
	'-emit-obj',
	'-x',
	'ir',
	'-O2',
	...['simd128', 'bulk-memory', 'mutable-globals', 'sign-ext', 'nontrapping-fptoint'].flatMap(
		(feature) => ['-target-feature', `+${feature}`]
	),
	'-ffunction-sections',
	'-fdata-sections',
	'-Wno-override-module'
];

function progress(percent, stage) {
	self.postMessage({ progress: { percent, stage } });
}

/** Returns the linked program, or undefined after reporting the compiler's diagnostics. */
async function compile(data) {
	const { compiler, clang, lld, library } = data.runtimePreflight;
	progress(10, 'Compiling with Blood');
	const work = createPackage(data);
	const root = { ...(await mountLibrary(library)), work };
	const { exitCode, output } = await runBlood(compiler, emitIrArgs, root, '/work');
	if (exitCode) {
		self.postMessage({ output: output || 'Blood compilation failed\n', stream: 'stderr' });
		return undefined;
	}
	const units = [...work.contents.get('out').contents.keys()]
		.filter((name) => name.endsWith('.ll'))
		.sort();
	const objects = [];
	for (const [index, unit] of units.entries()) {
		progress(40 + (50 * index) / units.length, 'Generating WebAssembly');
		const object = `/work/out/${unit}.o`;
		await runLlvm(clang, 'clang', [...clangArgs, `/work/out/${unit}`, '-o', object], work);
		objects.push(object);
	}
	const args = [
		'--gc-sections',
		'--stack-first',
		'--strip-all',
		'-z',
		'stack-size=8388608',
		`--max-memory=${memoryLimit(data)}`,
		...objects,
		'-o',
		'/work/out/program.wasm'
	];
	await runLlvm(lld, 'wasm-ld', args, work);
	return work.contents.get('out').contents.get('program.wasm').data;
}

const memoryLimit = ({ limits }) => Math.floor(limits.maxWasmMemoryBytes / 65536) * 65536;

async function run(data) {
	const { prepared } = data.runtimePreflight;
	// The toolchain is pinned. Input and arguments belong to the execution, not to the program.
	const inputs = JSON.stringify([
		memoryLimit(data),
		data.activePath,
		data.code,
		...data.workspaceFiles.map(({ path, content }) => [path, content])
	]);
	const cacheKey = Array.from(
		new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(inputs))),
		(byte) => byte.toString(16).padStart(2, '0')
	).join('');
	let program = prepared?.cacheKey === cacheKey ? prepared.bytes : undefined;
	if (!program) {
		program = await compile(data);
		if (!program) return false;
		self.postMessage({ evidence: { cacheKey, bytes: program } });
	}
	if (data.prepare) return true;
	const stdin = createStdin(data);
	self.postMessage({ type: 'execution-ready' });
	const { exitCode } = await executeBrowserClangArtifact(
		{
			bytes: program,
			wasm: await WebAssembly.compile(program),
			target: 'wasm32-wasi',
			format: 'wasi-core-wasm',
			fileName: 'main'
		},
		{
			args: data.args,
			stdin,
			captureOutput: false,
			maxWasmMemoryBytes: data.limits.maxWasmMemoryBytes,
			stdout: (output) => self.postMessage({ output, stream: 'stdout' }),
			stderr: (output) => self.postMessage({ output, stream: 'stderr' })
		}
	);
	if (exitCode)
		self.postMessage({
			output: `Blood program exited with status ${exitCode}\n`,
			stream: 'stderr'
		});
	return exitCode === 0;
}

let started = false;
self.onmessage = async ({ data, isTrusted }) => {
	if (!isTrusted || !data?.run || started) return;
	started = true;
	try {
		self.postMessage({ results: await run(data) });
	} catch (error) {
		self.postMessage({ error: `Blood execution failed: ${error.message || error}` });
	}
};
