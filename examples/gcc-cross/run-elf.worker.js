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

function runDirectory(options) {
	if (options === undefined) return;
	if (
		!options ||
		Object.getPrototypeOf(options) !== Object.prototype ||
		Object.keys(options).some((key) => key !== 'workRoot' && key !== 'runId')
	)
		throw new TypeError('Expected Aonohako options with optional workRoot and runId.');
	const { workRoot = '/work', runId = crypto.getRandomValues(new Uint32Array(1))[0] } = options;
	if (workRoot !== '/work' && workRoot !== '/tmp')
		throw new TypeError('Aonohako workRoot must be /work or /tmp.');
	if (!Number.isInteger(runId) || runId < 0 || runId > 0xffffffff)
		throw new TypeError('Aonohako runId must be an unsigned 32-bit integer.');
	return `${workRoot}/aonohako-run-${runId}`;
}

async function prepareWorkspace(vm, root) {
	// All writable paths live on the guest's disposable overlay, inside its memory limit.
	// Only fixed setup commands run as root. Never run the ELF as root.
	async function setup(file, args) {
		const { exitCode, stderr } = await vm.exec(file, args, { user: 'root' });
		if (exitCode !== 0) throw new Error(stderr || 'Failed to prepare Aonohako workspace.');
	}
	const cwd = `${root}/box`;
	const home = `${root}/.home`;
	const tmp = `${root}/.tmp`;
	const cache = `${root}/.cache`;
	// Match Aonohako: the guest can traverse the job root but cannot replace box.
	await setup('/bin/mkdir', ['-p', '-m', '710', root]);
	await setup('/bin/chown', ['root:user', root]);
	await setup('/bin/mkdir', ['-m', '700', home, tmp, cache]);
	await setup('/bin/chown', ['user:user', home, tmp, cache]);
	// The guest user can write to the box but cannot replace its root-owned Main.
	// Keep one copy of the executable on the read-only input mount.
	await setup('/bin/mkdir', ['-m', '1777', cwd]);
	await setup('/bin/ln', ['-s', '/input/program.elf', `${cwd}/Main`]);
	return {
		cwd,
		env: {
			LANG: 'C.UTF-8',
			LC_ALL: 'C.UTF-8',
			ONLINE_JUDGE: '1',
			OMP_NUM_THREADS: '1',
			HOME: home,
			XDG_CACHE_HOME: cache,
			TMPDIR: tmp,
			TMP: tmp,
			TEMP: tmp,
			TEMPDIR: tmp
		}
	};
}

async function run({ program, input, assetsUrl, aonohako }) {
	const root = runDirectory(aonohako);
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
		const workspace = root && (await prepareWorkspace(vm, root));
		const executable = workspace ? `${workspace.cwd}/Main` : '/input/program.elf';
		const child = await vm.spawn('/input/qemu-x86_64', [executable], {
			...workspace,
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
