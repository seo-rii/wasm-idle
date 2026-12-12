import { createWasiClockPoll, wasiStringImports } from '@wasm-idle/core';
import {
	ConsoleStdout,
	File,
	OpenFile,
	WASI,
	WASIProcExit,
	wasi as wasiConstants
} from '@bjorn3/browser_wasi_shim';
import { GccWasiStreamInput, defaultStreamInputLimit } from './wasi-stdin.js';
import { GccExecutableCache } from './wasm-output.js';
import { parseWasiGccManifest } from './manifest.js';
import { createGccWasiFilesystem } from './wasi-filesystem.js';
import type {
	WasiGccArtifact,
	WasiGccManifest,
	WasiGccRunOptions,
	WasiGccRunResult
} from './types.js';

const encoder = new TextEncoder();

/** Run a single-threaded WASI Preview 1 command with fixed or streaming terminal input. */
export async function runGccWasiArtifact(
	artifact: WasiGccArtifact,
	options: WasiGccRunOptions = {},
	manifest?: WasiGccManifest
): Promise<WasiGccRunResult> {
	return executeWasiCommand(artifact, options, manifest, new GccExecutableCache());
}

export async function executeWasiCommand(
	artifact: WasiGccArtifact,
	options: WasiGccRunOptions = {},
	manifest: WasiGccManifest | undefined,
	cache: GccExecutableCache
): Promise<WasiGccRunResult> {
	if (
		artifact?.target !== 'wasm32-wasi' ||
		artifact.format !== 'wasm-executable' ||
		!(artifact.bytes instanceof Uint8Array)
	)
		throw new Error('GCC run requires a linked wasm32-wasi executable artifact');
	if (artifact.sharedMemory !== undefined)
		throw new Error('GCC shared artifacts require runGccSharedArtifact');
	if (artifact.exceptions !== undefined && typeof artifact.exceptions !== 'boolean')
		throw new Error('Invalid GCC WASI artifact exception profile');
	if (artifact.exceptions === true) {
		const trusted = manifest === undefined ? undefined : parseWasiGccManifest(manifest);
		if (!trusted?.capabilities.exceptions || trusted.qualification.status !== 'verified')
			throw new Error('GCC exception execution requires a qualified capable bundle');
		if (artifact.tls || artifact.atomics || artifact.relaxedSimd || artifact.coverage)
			throw new Error('GCC exception combination is not qualified');
	}
	if (artifact.tls !== undefined && typeof artifact.tls !== 'boolean')
		throw new Error('Invalid GCC WASI artifact TLS profile');
	if (artifact.tls === true) {
		const trusted = manifest === undefined ? undefined : parseWasiGccManifest(manifest);
		if (!trusted?.capabilities.tls || trusted.qualification.status !== 'verified')
			throw new Error('GCC TLS execution requires a qualified capable bundle');
	}
	if (artifact.atomics !== undefined && typeof artifact.atomics !== 'boolean')
		throw new Error('Invalid GCC WASI artifact atomic profile');
	if (artifact.atomics === true) {
		const trusted = manifest === undefined ? undefined : parseWasiGccManifest(manifest);
		if (!trusted?.capabilities.atomics || trusted.qualification.status !== 'verified')
			throw new Error('GCC atomic execution requires a qualified capable bundle');
	}
	if (artifact.relaxedSimd !== undefined && typeof artifact.relaxedSimd !== 'boolean')
		throw new Error('Invalid GCC WASI artifact relaxed SIMD profile');
	if (artifact.relaxedSimd === true) {
		const trusted = manifest === undefined ? undefined : parseWasiGccManifest(manifest);
		if (!trusted?.capabilities.relaxedSimd || trusted.qualification.status !== 'verified')
			throw new Error('GCC WASI relaxed SIMD execution requires a qualified capable bundle');
	}
	if (
		Object.keys(options).some(
			(key) =>
				![
					'stdin',
					'signal',
					'args',
					'env',
					'maxOutputBytes',
					'maxStdinBytes',
					'onOutput',
					'preopens',
					'filesystemLimits'
				].includes(key)
		)
	)
		throw new Error('Unsupported GCC WASI run option');
	options.signal?.throwIfAborted();
	const limit = options.maxOutputBytes ?? 4 * 1024 * 1024;
	if (!Number.isSafeInteger(limit) || limit < 1) throw new Error('Invalid GCC WASI output limit');
	const stdin = options.stdin;
	const live = typeof ReadableStream !== 'undefined' && stdin instanceof ReadableStream;
	const stdinLimit =
		options.maxStdinBytes ?? (live ? defaultStreamInputLimit : Number.MAX_SAFE_INTEGER);
	if (!Number.isSafeInteger(stdinLimit) || stdinLimit < 0)
		throw new RangeError('Invalid GCC WASI stdin limit');
	if (options.onOutput !== undefined && typeof options.onOutput !== 'function')
		throw new TypeError('Invalid GCC WASI output callback');
	if (live && stdin.locked) throw new TypeError('GCC WASI stdin stream is locked');
	if (!live && stdin !== undefined && typeof stdin !== 'string' && !(stdin instanceof Uint8Array))
		throw new Error('Invalid GCC WASI stdin');
	if (options.args !== undefined && (!Array.isArray(options.args) || options.args.length > 1024))
		throw new Error('Invalid GCC WASI arguments');
	const args = ['program.wasm', ...(options.args ?? [])];
	if (args.some((arg) => typeof arg !== 'string' || arg.includes('\0')))
		throw new Error('Invalid GCC WASI argument text');
	if (
		options.env !== undefined &&
		(!options.env || typeof options.env !== 'object' || Array.isArray(options.env))
	)
		throw new Error('Invalid GCC WASI environment');
	const env = Object.entries(options.env ?? {}).map(([key, value]) => {
		if (!key || /[=\0]/u.test(key) || typeof value !== 'string' || value.includes('\0'))
			throw new Error('Invalid GCC WASI environment entry');
		return `${key}=${value}`;
	});
	if (artifact.coverage !== undefined) {
		const coverage = artifact.coverage;
		if (
			!coverage ||
			coverage.format !== 'gcc-gcov' ||
			coverage.directory !== '/profile' ||
			!Array.isArray(coverage.dataPaths) ||
			coverage.dataPaths.length < 1 ||
			coverage.dataPaths.length > 64 ||
			Array.from(coverage.dataPaths).some(
				(path, index) => path !== `/profile/program${index ? `.${index}` : ''}.gcda`
			)
		)
			throw new Error('Invalid GCC WASI executable coverage metadata');
		if (
			!Array.isArray(options.preopens) ||
			!options.preopens.some((mount) => mount?.path === '/profile' && mount.readonly !== true)
		)
			throw new Error('GCC WASI coverage requires an exact writable /profile preopen');
		for (const name of ['GCOV_PREFIX', 'GCOV_PREFIX_STRIP'])
			if (Object.hasOwn(options.env ?? {}, name))
				throw new Error(`GCC WASI coverage does not support ${name} profile redirection`);
	}
	let outputBytes = 0;
	const streams = [
		{
			decoder: new TextDecoder('utf-8', { ignoreBOM: true }),
			text: [] as string[],
			name: 'stdout' as const
		},
		{
			decoder: new TextDecoder('utf-8', { ignoreBOM: true }),
			text: [] as string[],
			name: 'stderr' as const
		}
	];
	const record = (stream: (typeof streams)[number], text: string) => {
		if (!text) return;
		stream.text.push(text);
		options.onOutput?.(stream.name, text);
	};
	const output = (stream: number) =>
		new ConsoleStdout((bytes) => {
			outputBytes += bytes.length;
			if (outputBytes > limit) throw new Error('GCC WASI program exceeded its output limit');
			record(streams[stream], streams[stream].decoder.decode(bytes, { stream: true }));
		});
	const filesystem = createGccWasiFilesystem(options.preopens, options.filesystemLimits);
	const streamInput = live ? new GccWasiStreamInput(stdin, stdinLimit) : undefined;
	if (typeof stdin === 'string' && stdin.length > stdinLimit)
		throw new RangeError('GCC WASI program exceeded its stdin limit');
	const fixed =
		typeof stdin === 'string'
			? encoder.encode(stdin)
			: stdin instanceof Uint8Array
				? stdin
				: new Uint8Array();
	if (fixed.byteLength > stdinLimit)
		throw new RangeError('GCC WASI program exceeded its stdin limit');
	const input = streamInput ?? new OpenFile(new File(Uint8Array.from(fixed), { readonly: true }));
	// The shim does not enforce readonly for these allocation paths.
	input.fd_allocate = input.fd_filestat_set_size = () => wasiConstants.ERRNO_BADF;
	const wasi = new WASI(args, env, [input, output(0), output(1), ...filesystem.fds], {
		debug: false
	});
	const { module, inspection } = await cache.compile(artifact.bytes, {
		exceptions: artifact.exceptions === true,
		relaxedSimd: artifact.relaxedSimd === true,
		atomics: artifact.atomics === true,
		tls: artifact.tls === true
	});
	for (const entry of inspection.imports)
		if (
			!Object.hasOwn(wasi.wasiImport, entry.name) ||
			typeof wasi.wasiImport[entry.name] !== 'function'
		)
			throw new Error(`Unsupported WASI Preview 1 function: ${entry.name}`);
	let memory: WebAssembly.Memory;
	// The shim appends every opened fd, even after close. Reuse vacancies so an
	// open/close loop cannot grow the descriptor table beyond the live-fd limit.
	const pathOpen = wasi.wasiImport.path_open;
	wasi.wasiImport.path_open = (...args: Parameters<typeof pathOpen>) => {
		const vacant = wasi.fds.findIndex((fd) => fd === undefined);
		const ret = pathOpen(...args);
		if (ret === 0 && vacant >= 0) {
			wasi.fds[vacant] = wasi.fds.pop()!;
			new DataView(memory.buffer).setUint32(args[8], vacant, true);
		}
		return ret;
	};
	const renumber = wasi.wasiImport.fd_renumber;
	wasi.wasiImport.fd_renumber = (from: number, to: number) =>
		from === to ? (wasi.fds[from] ? 0 : wasiConstants.ERRNO_BADF) : renumber(from, to);
	Object.assign(
		wasi.wasiImport,
		wasiStringImports(() => memory.buffer, args, env)
	);
	const jspi = WebAssembly as typeof WebAssembly & {
		Suspending?: new (
			fn: (fd: number, iovs: number, count: number, nread: number) => number | Promise<number>
		) => WebAssembly.ImportValue;
		promising?: (fn: () => unknown) => () => Promise<unknown>;
	};
	const imports: WebAssembly.ModuleImports = { ...wasi.wasiImport };
	if (streamInput) {
		if (!jspi.Suspending || !jspi.promising)
			throw new Error('Live GCC WASI stdin requires WebAssembly JSPI');
		imports.fd_read = new jspi.Suspending((fd, iovs, count, nread) =>
			streamInput.read(wasi, fd, iovs, count, nread)
		);
	}
	const clock =
		inspection.imports.some((entry) => entry.name === 'poll_oneoff') &&
		!!jspi.Suspending &&
		!!jspi.promising;
	if (clock) {
		imports.poll_oneoff = new jspi.Suspending!(
			createWasiClockPoll(() => memory.buffer, wasi.wasiImport.poll_oneoff, options.signal)
		);
	}
	const instance = await WebAssembly.instantiate(module, { wasi_snapshot_preview1: imports });
	memory = instance.exports.memory as WebAssembly.Memory;
	const start = performance.now();
	let exitCode = 0;
	const guest = instance as unknown as Parameters<WASI['start']>[0];
	if (streamInput || clock) {
		wasi.inst = guest;
		try {
			await jspi.promising!(guest.exports._start)();
		} catch (error) {
			if (!(error instanceof WASIProcExit)) throw error;
			exitCode = error.code;
		} finally {
			streamInput?.close();
		}
	} else {
		exitCode = wasi.start(guest);
	}
	for (const stream of streams) record(stream, stream.decoder.decode());

	return {
		exitCode,
		stdout: streams[0].text.join(''),
		stderr: streams[1].text.join(''),
		milliseconds: performance.now() - start,
		peakMemoryBytes: memory.buffer.byteLength,
		files: filesystem.files()
	};
}
