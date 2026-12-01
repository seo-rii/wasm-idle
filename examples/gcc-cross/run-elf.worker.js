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
		loadAsset('qemu-x86_64.apk', assetsUrl)
	]);
	// The pinned image is under 4 MiB. A memory-backed read-only disk also works
	// on static hosts that don't serve byte ranges.
	const distro = new BaseDisk({
		size: alpine.byteLength,
		read: (offset, length) => alpine.subarray(offset, offset + length)
	});
	const files = new MemoryFs();
	files.writeFile('/qemu-x86_64.apk', qemu);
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
		const install = await vm.exec(
			'/sbin/apk',
			['--no-network', 'add', '/input/qemu-x86_64.apk'],
			{
				user: 'root',
				maxBuffer
			}
		);
		if (install.exitCode !== 0)
			throw new Error(`Could not install QEMU: ${install.stderr || install.stdout}`);
		self.postMessage({ started: true });
		return await vm.exec('/usr/bin/qemu-x86_64', ['/input/program.elf'], {
			input,
			user: 'user',
			maxBuffer
		});
	} finally {
		await vm.stop();
	}
}

self.onmessage = async ({ data }) => {
	try {
		self.postMessage({ result: await run(data) });
	} catch (error) {
		self.postMessage({ error: error instanceof Error ? error.message : String(error) });
	}
};
