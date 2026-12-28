import {
	defaultFileSizeBytes,
	judgeEmulatorArgs,
	judgeEnvironment,
	type JudgeJob
} from './aonohako.js';
import { unkernelAssets } from './asset-lock.js';
import { requestAsset } from './assets.js';
import { measurement } from './measurement.js';
import { forwardOutput } from './output.js';
import untar from '@wasm-idle/core/runtime-tar';
import type {
	Bytes,
	GuestFiles,
	GuestRequest,
	GuestResponse,
	GuestSource,
	OpenedGuest
} from './protocol.js';
import type {
	GuestFileSystem,
	GuestMachine,
	GuestMount,
	GuestSession,
	UnkernelSdk
} from './sdk.js';
import type { UnkernelRunResult } from './types.js';

/**
 * One thread runs one guest and ends with it. A stopped kernel leaves suspended WebAssembly
 * stacks behind, which keep its whole memory alive for as long as the thread lives.
 */
const scope = globalThis as unknown as {
	postMessage(message: GuestResponse, transfer?: ArrayBuffer[]): void;
	onmessage: ((event: MessageEvent<GuestRequest>) => void) | null;
};

const defaultMemoryMiB = 384;
const control = '/run/wasm-idle';
const emulator = '/input/qemu-x86_64';
const launcher = '/input/guest-run';
const program = '/input/program.elf';
/** What the SDK gives a session of `user`. The launcher starts as root and changes the user. */
const ordinaryUser = {
	user: 'root',
	cwd: '/home/user',
	env: {
		HOME: '/home/user',
		LOGNAME: 'user',
		PATH: '/run/kw/bin:/home/user/.local/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/usr/lib/kw/bin',
		USER: 'user'
	}
};

let prepared: { distro: Uint8Array; mounts: Record<string, GuestMount>; durante?: true | bigint };
let sdk: UnkernelSdk;
let vm: GuestMachine;
/** The host side of /input. */
let input: GuestFileSystem;
let pendingRead: ((bytes: Uint8Array | null) => void) | undefined;

async function readBlob(blob: Blob) {
	return new Uint8Array(await blob.arrayBuffer());
}

/** Only pinned files and directories are present. The gconv modules need executable mappings. */
async function mountArchive(archive: Blob): Promise<GuestMount> {
	const fs = new sdk.MemoryFs();
	untar(await readBlob(archive), {
		addDirectory(path) {
			fs.mkdir('/' + path.replace(/\/$/u, ''), 0o755);
		},
		addFile(path, bytes) {
			fs.writeFile('/' + path, bytes, { mode: path.includes('.so') ? 0o555 : 0o444 });
		}
	});
	return { fs, readOnly: true };
}

/** Everything that does not depend on the guest. A thread does this before it is needed. */
async function prepare(files: GuestFiles) {
	const { sdkUrl } = files;
	const [distro, emulator, launcher, locale] = await Promise.all([
		readBlob(files.distro),
		readBlob(files.emulator),
		readBlob(files.launcher),
		Promise.all(
			Array.from(files.locale, async ([path, blob]) => [path, await readBlob(blob)] as const)
		),
		import(/* @vite-ignore */ sdkUrl).then(
			(module) => (sdk = module),
			(error) => {
				throw new Error(`Could not load the unkernel SDK from ${sdkUrl}: ${error.message}`);
			}
		)
	]);
	input = new sdk.MemoryFs();
	input.writeFile('/qemu-x86_64', emulator, { mode: 0o555 });
	input.writeFile('/guest-run', launcher, { mode: 0o555 });
	// The static glibc program needs its locale data even though the distro uses musl.
	const locales = new sdk.MemoryFs();
	locales.mkdir('/C.utf8', 0o755);
	locales.mkdir('/C.utf8/LC_MESSAGES', 0o755);
	for (const [path, bytes] of locale) locales.writeFile(path, bytes, { mode: 0o444 });
	const mounts: Record<string, GuestMount> = {
		'/input': { fs: input, readOnly: true },
		'/usr/lib/locale': { fs: locales, readOnly: true }
	};
	if (files.zoneinfo) mounts['/usr/share/zoneinfo'] = await mountArchive(files.zoneinfo);
	if (files.gconv) mounts['/usr/lib/x86_64-linux-gnu'] = await mountArchive(files.gconv);
	return { distro, mounts, durante: files.durante };
}

async function open(source: GuestSource): Promise<OpenedGuest> {
	const { kernelUrl, cpus, memoryMiB, module, snapshot, elf } = source;
	const { distro, mounts, durante } = prepared;
	// This copies the snapshot.
	const restore = snapshot && sdk.decodeSnapshot(snapshot);
	if (snapshot) scope.postMessage({ type: 'returned', snapshot }, [snapshot.buffer]);
	if (!module) {
		const support = await sdk.checkSupport();
		if (!support.ok) throw new Error(support.problems.join('\n'));
	}
	if (elf) input.writeFile('/program.elf', elf, { mode: 0o555 });
	vm = await sdk.createKernel({
		// The kernel runs in this dedicated Worker.
		worker: false,
		cpus,
		memoryMiB: memoryMiB ?? defaultMemoryMiB,
		// A smaller guest can fail to load the same executable. Only allow fallback by default.
		memoryFallbackMiB: memoryMiB === undefined ? undefined : [],
		// A memory-backed read-only disk also works on hosts without byte ranges.
		distro: new sdk.BaseDisk({
			size: distro.byteLength,
			read: (offset, length) => distro.subarray(offset, offset + length)
		}),
		mounts,
		// The SDK derives the kernel for several CPUs from the same file.
		kernel: module ?? (await requestAsset(kernelUrl, unkernelAssets.kernel.integrity)),
		...(restore && { restore })
	});
	if (restore) return { module: vm.module };
	// The SDK can fall back to one CPU when shared memory or nested Workers are unavailable.
	if (cpus > 1 && vm.stats().cpus !== cpus)
		throw new Error(`Unkernel could not start the requested ${cpus} guest CPUs.`);
	// unkernel resolves users through the guest's passwd database, even for numeric UIDs.
	// BusyBox creates the matching group. Passing an existing group with -G would also
	// list the user as a member, so getgroups() would report the same GID twice.
	await setup(
		`adduser -H -D -u 65532 judge
		mkdir ${control}
		cd ${control}
		mkfifo events resume stdout stderr
		: > blocks
		${durante === undefined ? '' : 'printf "%-32s" "$1" > durante'}
		chmod 666 *`,
		durante === undefined ? [] : [durante === true ? '-' : String(durante)]
	);
	return { module: vm.module, snapshot: await capture() };
}

/** Copy the guest and let it run on. */
async function capture() {
	for (let attempt = 1; ; attempt++) {
		try {
			return sdk.encodeSnapshot(await vm.snapshot());
		} catch (error) {
			// The guest may still be closing the previous command's connection.
			if (attempt === 100 || !/ in flight$/.test((error as Error).message)) throw error;
			await new Promise((resolve) => setTimeout(resolve, 2));
		}
	}
}

/** Only fixed commands and the launcher run as root. Never the program. */
async function setup(script: string, args: string[] = []) {
	const { exitCode, stderr } = await vm.exec('/bin/sh', ['-ec', script, 'setup', ...args], {
		user: 'root'
	});
	if (exitCode !== 0) throw new Error(stderr || 'Failed to prepare the guest.');
}

async function load(elf: Bytes, job: JudgeJob | undefined, once: boolean) {
	input.writeFile('/program.elf', elf, { mode: 0o555 });
	const { exitCode, stdout, stderr } = job
		? await startJob(job)
		: await vm.exec(
				launcher,
				['start', control, 'user', emulator, '-checkpoint', control, program],
				ordinaryUser
			);
	if (exitCode !== 0)
		throw new Error(`Could not start the program: ${(stderr || stdout).trim()}`);
	// QEMU mapped the report before the checkpoint. Keep the program from opening
	// the file itself once we resume, including on every restore of this snapshot.
	if (prepared.durante !== undefined) await setup(`chmod 600 ${control}/durante`);
	return once ? undefined : capture();
}

async function startJob(job: JudgeJob) {
	const { directories, environment } = judgeEnvironment(job.root);
	// QEMU records translated blocks on exit under the program's file size limit. Keep
	// that optional file owned and accessible only by root under a smaller limit.
	const skipRecord = job.fileSizeBytes < defaultFileSizeBytes;
	// All writable paths live on the guest's disposable overlay, inside its memory limit.
	// Match Aonohako: the program can traverse the job root but cannot replace box, and it
	// can write to the box but cannot replace its root-owned Main.
	// guest-run opens the output FIFOs as root before changing users. Match the judge's pipes.
	await setup(
		`root=$1
		shift
		chmod 600 ${control}/stdout ${control}/stderr ${skipRecord ? `${control}/blocks` : ''}
		mkdir -p -m 710 "$root"
		chown root:judge "$root"
		mkdir -m 700 "$@"
		chown judge:judge "$@"
		mkdir -m 1777 "$root/box"
		cp ${program} "$root/box/Main"
		chmod 555 "$root/box/Main"`,
		[job.root, ...directories]
	);
	input.rm('/program.elf');
	// ash counts file size in 512-byte blocks, so let guest-run set the exact byte limit.
	// The shell's -v limit uses KiB and includes QEMU's own mappings.
	const script = `
		unset USER LOGNAME PWD SHELL OLDPWD SHLVL TERM _
		ulimit -S -s unlimited
		ulimit -c 0
		ulimit -n 64
		ulimit -l 0
		ulimit -q 0
		if [ -n "$1" ]; then ulimit -v "$1"; fi
		fileSize=$2
		shift 2
		exec ${launcher} start ${control} judge --fsize "$fileSize" ${emulator} -checkpoint ${control} "$@"
	`;
	const addressSpaceKiB =
		job.addressSpaceMiB === undefined ? '' : String(job.addressSpaceMiB * 1024);
	return vm.exec(
		'/bin/sh',
		[
			'-ec',
			script,
			'aonohako',
			addressSpaceKiB,
			String(job.fileSizeBytes),
			...judgeEmulatorArgs(job)
		],
		{ user: 'root', cwd: `${job.root}/box`, env: environment }
	);
}

async function run(stdin: Uint8Array | null, job?: JudgeJob): Promise<UnkernelRunResult> {
	const args = ['resume', control];
	// The judge gives a program its input as a regular file.
	if (job && stdin) args.push(`${job.root}/.tmp/stdin-0`);
	const child = await vm.spawn(launcher, args, { pty: false, user: 'root' });
	scope.postMessage({ type: 'started' });
	const output = { stdout: '', stderr: '' };
	const forward = (type: 'stdout' | 'stderr') =>
		forwardOutput(
			child[type] as ReadableStream<Uint8Array> & AsyncIterable<Uint8Array>,
			type,
			job?.[`${type}Bytes`],
			(text) => {
				output[type] += text;
				scope.postMessage({ type, text });
			},
			job?.stdoutCaptureBytes
		);
	const [end, stdoutTruncated, stderrTruncated] = await Promise.race([
		Promise.all([child.ended, forward('stdout'), forward('stderr')]),
		feedInput(child, stdin)
	]);
	if (end.type !== 'exit' && end.type !== 'signal')
		throw new Error('The guest disconnected before the program exited.');
	const exitCode = end.type === 'exit' ? end.code : null;
	const { durante } = prepared;
	return {
		exitCode,
		signal: end.type === 'signal' ? end.signal : null,
		...output,
		...(durante !== undefined && { durante: await readMeasurement(durante, exitCode) }),
		...(job && { stdoutTruncated, stderrTruncated })
	};
}

async function readMeasurement(mode: true | bigint, exitCode: number | null) {
	// The measurement must not consume the program's stdout/stderr quotas. Bound even
	// a guest-modified file and reject extra bytes, including on a warm snapshot.
	const report = await vm.spawn('/bin/busybox', ['head', '-c', '33', `${control}/durante`], {
		pty: false,
		user: 'root'
	});
	const [end, bytes] = await Promise.all([
		report.ended,
		new Response(report.stdout).arrayBuffer()
	]);
	return measurement(bytes, mode, end.type === 'exit' && end.code === 0 ? exitCode : null);
}

/** Never resolves. Rejects unless the program merely closed its input. */
async function feedInput({ stdin }: GuestSession, input: Uint8Array | null): Promise<never> {
	const writer = stdin.getWriter();
	try {
		if (input) {
			if (input.byteLength) await writer.write(input);
		} else {
			for (;;) {
				const bytes = await new Promise<Uint8Array | null>((resolve) => {
					pendingRead = resolve;
					scope.postMessage({ type: 'read' });
				});
				if (bytes === null) break;
				if (bytes.byteLength) await writer.write(bytes);
			}
		}
		await writer.close();
	} catch (error) {
		// Programs may exit early or close stdin while the terminal is waiting for input.
		if ((error as { code?: string })?.code !== 'EPIPE') throw error;
	} finally {
		writer.releaseLock();
	}
	return new Promise(() => {});
}

async function readBlocks() {
	const child = await vm.spawn('/bin/cat', [`${control}/blocks`], { pty: false, user: 'root' });
	return new Uint8Array(await new Response(child.stdout).arrayBuffer());
}

async function warm(blocks: Bytes) {
	// The pinned SDK starts allocating host ports at 49152 after each restore.
	// On SMP a guest may still be closing the previous kwtty session. Skip the ports
	// used by setup and start on a restored base, leaving the first free for resume.
	const reserved = [];
	try {
		if ((vm.stats().cpus ?? 1) > 1) {
			reserved.push(vm.vsock.listen(49152));
			reserved.push(vm.vsock.listen(49153));
			// Loading a metered program also closes access to its report.
			if (prepared.durante !== undefined) reserved.push(vm.vsock.listen(49154));
		}
		const { exitCode } = await vm.exec(launcher, ['warm', control], {
			user: 'root',
			input: blocks
		});
		if (exitCode !== 0) return;
	} finally {
		for (const listener of reserved) listener.close();
	}
	return capture();
}

function perform(request: Exclude<GuestRequest, { type: 'prepare' | 'input' }>) {
	switch (request.type) {
		case 'open':
			return open(request.source);
		case 'load':
			return load(request.elf, request.job, request.once);
		case 'run':
			return run(request.input, request.job);
		case 'blocks':
			return readBlocks();
		case 'warm':
			return warm(request.blocks);
	}
}

scope.onmessage = async ({ data }) => {
	if (data.type === 'input') {
		pendingRead?.(data.bytes);
		pendingRead = undefined;
		return;
	}
	try {
		if (data.type === 'prepare') {
			prepared = await prepare(data.files);
			return scope.postMessage({ type: 'prepared' });
		}
		const result = await perform(data);
		const bytes = result && 'module' in result ? result.snapshot : result;
		scope.postMessage(
			{ type: 'done', result },
			bytes instanceof Uint8Array ? [bytes.buffer] : []
		);
	} catch (error) {
		scope.postMessage({
			type: 'error',
			message: error instanceof Error ? error.message : String(error)
		});
	}
};
