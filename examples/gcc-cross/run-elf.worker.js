import { assertStaticElf64ProgramHeaders } from '@wasm-idle/core';

const maxBuffer = 1024 * 1024;

function checkProgram(program) {
	const view = new DataView(program.buffer, program.byteOffset, program.byteLength);
	if (
		view.getUint32(0) !== 0x7f454c46 ||
		program[4] !== 2 ||
		program[5] !== 1 ||
		program[6] !== 1 ||
		view.getUint16(16, true) !== 2 ||
		view.getUint16(18, true) !== 62 ||
		view.getUint32(20, true) !== 1 ||
		view.getUint16(52, true) !== 64
	)
		throw new Error('Expected a static x86-64 Linux ELF executable.');
	assertStaticElf64ProgramHeaders(view);
}

async function loadAsset(name, assetsUrl) {
	const response = await fetch(new URL(name, assetsUrl));
	if (!response.ok) throw new Error(`Could not load ${name} (HTTP ${response.status}).`);
	return new Uint8Array(await response.arrayBuffer());
}

let pendingRead;

async function feedInput(stream, input) {
	const writer = stream.getWriter();
	try {
		if (input !== null) {
			if (input.byteLength) await writer.write(input);
		} else {
			for (;;) {
				const bytes = await new Promise((resolve) => {
					pendingRead = resolve;
					self.postMessage({ read: true });
				});
				if (bytes === null) break;
				if (bytes.byteLength) await writer.write(bytes);
			}
		}
		await writer.close();
	} finally {
		writer.releaseLock();
	}
}

async function forwardOutput(stream, name) {
	const decoder = new TextDecoder();
	let total = 0;
	for await (const bytes of stream) {
		total += bytes.byteLength;
		if (total > maxBuffer) throw new Error(`Guest ${name} exceeds 1 MiB.`);
		const text = decoder.decode(bytes, { stream: true });
		if (text) self.postMessage({ [name]: text });
	}
	const tail = decoder.decode();
	if (tail) self.postMessage({ [name]: tail });
}

async function run({ program, input, assetsUrl }) {
	checkProgram(program);
	const sdkUrl = new URL('sdk/dist/web.mjs', assetsUrl);
	const { BaseDisk, checkSupport, createKernel, MemoryFs } = await import(
		/* @vite-ignore */ sdkUrl.href
	).catch((error) => {
		throw new Error(
			`Could not load unkernel. Run node scripts/prepare-gcc-cross-unkernel.mjs and serve the prepared assets. ${error.message}`
		);
	});
	const support = await checkSupport();
	if (!support.ok) throw new Error(support.problems.join('\n'));

	const [alpine, qemu] = await Promise.all([
		loadAsset('alpine.erofs', assetsUrl),
		loadAsset('qemu-x86_64-11.0.5', assetsUrl)
	]);
	// The pinned image is under 4 MiB. A memory-backed read-only disk also works
	// on static hosts that don't serve byte ranges.
	const distro = new BaseDisk({
		size: alpine.byteLength,
		read: (offset, length) => alpine.subarray(offset, offset + length)
	});
	const files = new MemoryFs();
	files.writeFile('/qemu-x86_64', qemu, { mode: 0o555 });
	files.writeFile('/program.elf', program, { mode: 0o555 });
	// Run the kernel in this dedicated Worker. The page owns its lifetime.
	const vm = await createKernel({
		worker: false,
		cpus: 1,
		memoryMiB: 384,
		distro,
		mounts: { '/input': { fs: files, readOnly: true } }
	});
	try {
		const child = await vm.spawn('/input/qemu-x86_64', ['/input/program.elf'], {
			pty: false,
			user: 'user'
		});
		self.postMessage({ started: true });
		// Programs may exit early or close stdin while the terminal is waiting for input.
		void feedInput(child.stdin, input).catch((error) => {
			if (error?.code !== 'EPIPE')
				self.postMessage({ error: error?.message || String(error) });
		});
		try {
			const [end] = await Promise.all([
				child.ended,
				forwardOutput(child.stdout, 'stdout'),
				forwardOutput(child.stderr, 'stderr')
			]);
			if (end.type === 'exit') return { exitCode: end.code, signal: null };
			if (end.type === 'signal') return { exitCode: null, signal: end.signal };
			throw new Error('The guest disconnected before the program exited.');
		} catch (error) {
			child.kill('KILL');
			throw error;
		} finally {
			pendingRead?.(null);
			pendingRead = undefined;
		}
	} finally {
		await vm.stop();
	}
}

self.onmessage = async ({ data }) => {
	if ('stdin' in data) {
		pendingRead?.(data.stdin);
		pendingRead = undefined;
		return;
	}
	try {
		self.postMessage({ result: await run(data) });
	} catch (error) {
		self.postMessage({ error: error instanceof Error ? error.message : String(error) });
	}
};
