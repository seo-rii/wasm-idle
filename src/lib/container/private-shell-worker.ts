import type { BashProfileConfiguration } from './bash-profile.js';
import type { loadPrivateShellClang } from './private-shell-clang.js';
import { MemoryFileSystem } from '@wasm-idle/container';
import { createWasiHost } from '@wasm-idle/container/adapters/wasi';
import { createWasiClockPoll, fetchPinnedRuntimeAsset } from '@wasm-idle/core';
import { bashPrivateProfile } from '../playground/bashPrivateProfile.js';
import { openPrivateBashImage } from '../playground/privateBashImage.js';
import { limitWasmMemory } from '../playground/wasmMemory.js';
import {
	applyShellChanges,
	containerFiles,
	readShellTree,
	shellChanges,
	type ShellFilesystem,
	type ShellEntry
} from './private-shell-files.js';
import { createMemfsSnapshotCache, type MemfsFileNode } from './private-shell-memfs.js';
import type { PrivateShellRequest, PrivateShellEvent } from './private-shell-protocol.js';

interface Stream {
	node: MemfsFileNode;
}
interface BashFS {
	mkdirTree(path: string): void;
	mkdir(path: string): void;
	chdir(path: string): void;
	cwd(): string;
	readdir(path: string): string[];
	lstat(path: string): { mode: number };
	readFile(path: string): Uint8Array;
	writeFile(path: string, data: string | Uint8Array): void;
	chmod(path: string, mode: number): void;
	unlink(path: string): void;
	rmdir(path: string): void;
	readlink(path: string): string;
	symlink(target: string, path: string): void;
	getStream(fd: number): Stream | null;
	lookupPath(path: string): { node: Stream['node'] };
	isChrdev(mode: number): boolean;
	read(s: Stream, b: Uint8Array, offset: number, len: number): number;
	write(s: Stream, b: Uint8Array, offset: number, len: number): number;
	createDevice(parent: string, name: string, input: null, output: (byte: number) => void): void;
}
interface Module {
	FS: BashFS;
	ENV: Record<string, string>;
	sliccRunMain(args: string[]): Promise<number>;
	_slicc_raise(sig: number): number;
}
const encoder = new TextEncoder();
const empty = new Uint8Array();
const roots = ['/workspace'];
const toolRoots = ['/workspace', '/tmp', '/home/user'];
const send = (event: PrivateShellEvent) => postMessage(event);
let shell: Module,
	tree: ShellFilesystem,
	previous = new Map<string, ShellEntry>();
let syncReply:
	((changes: Extract<PrivateShellRequest, { type: 'sync' }>['changes']) => void) | undefined;
let muted = false,
	promptEof = false;
let prompt = false,
	checkpointNeeded = false,
	started = false,
	eof = false,
	interruptReader = false,
	toolRunning = false;
let wake: (() => void) | undefined;
let toolController: AbortController | undefined;
let pendingBytes = 0;
const input: Uint8Array[] = [];
type Control = Extract<PrivateShellRequest, { type: 'control' }>;
const controls: Control[] = [];
let applying: Control | undefined;
const maxBuffered = 4 * 1024 * 1024;
let out: number[] = [],
	channel: 'stdout' | 'stderr' = 'stdout';
function flush() {
	if (out.length) send({ type: 'output', stream: channel, bytes: Uint8Array.from(out) });
	out = [];
}
function output(stream: 'stdout' | 'stderr', byte: number) {
	if (muted) return;
	if (channel !== stream) flush();
	channel = stream;
	out.push(byte);
	if (byte === 10 || out.length >= 4096) flush();
}
function queue(bytes: Uint8Array, first = false) {
	if (pendingBytes + bytes.length > maxBuffered)
		throw new Error('Shell input queue limit exceeded');
	if (bytes.length) {
		if (first) input.unshift(bytes);
		else input.push(bytes);
		pendingBytes += bytes.length;
	}
	wake?.();
}
function bashFiles(fs: BashFS): ShellFilesystem {
	const cache = createMemfsSnapshotCache();
	return {
		readdir: (path) => fs.readdir(path),
		entry(path) {
			const type = fs.lstat(path).mode & 0o170000;
			if (type === 0o040000) return { path, type: 'directory' };
			if (type === 0o100000)
				return cache.read(fs.lookupPath(path).node, path, () => fs.readFile(path));
			if (type === 0o120000) return { path, type: 'symlink', target: fs.readlink(path) };
			throw new Error('Unsupported file type in GNU Bash workspace');
		},
		put(entry) {
			if (entry.type === 'directory') fs.mkdirTree(entry.path);
			else if (entry.type === 'file') {
				fs.writeFile(entry.path, entry.data!);
				cache.put(fs.lookupPath(entry.path).node, entry);
			} else fs.symlink(entry.target!, entry.path);
		},
		remove(entry) {
			if (entry.type === 'directory') fs.rmdir(entry.path);
			else fs.unlink(entry.path);
		}
	};
}
async function checkpoint() {
	const current = readShellTree(tree, roots);
	const changes = shellChanges(previous, current);
	const reply = new Promise<Extract<PrivateShellRequest, { type: 'sync' }>['changes']>(
		(resolve) => (syncReply = resolve)
	);
	send({ type: 'sync', changes });
	const fromOwner = await reply;
	previous = applyShellChanges(tree, current, fromOwner, roots);
}
function nextControl() {
	if (!prompt || applying || !controls.length) return;
	applying = controls.shift()!;
	const c = applying;
	if (c.action === 'directory') {
		if (!/^\/workspace\/[A-Z][A-Z0-9_]*$/.test(c.cwd ?? ''))
			throw new Error('Invalid shell directory');
		shell.FS.mkdirTree(c.cwd!);
	}
	shell.FS.writeFile(
		'/.wasm-idle-control',
		[c.action, c.cwd ?? '-', String(c.columns ?? 0), String(c.rows ?? 0)].join(' ') + '\n'
	);
	queue(Uint8Array.of(24, 29), true); // A Readline bind-x handler preserves the unfinished line.
}
async function readInput(capacity: number) {
	flush();
	if (!capacity) return empty;
	if (checkpointNeeded && !toolRunning) {
		checkpointNeeded = false;
		await checkpoint();
		if (!started) {
			started = true;
			send({ type: 'ready' });
		}
	}
	for (;;) {
		if (!toolRunning) {
			nextControl();
			if (prompt && eof && !input.length && !applying && !promptEof) {
				// Bash must run its EXIT trap without accepting the unfinished Readline buffer.
				promptEof = true;
				shell.FS.writeFile('/.wasm-idle-control', 'eof - 0 0\n');
				queue(Uint8Array.of(24, 29), true);
			}
		}
		if (toolRunning && interruptReader) throw new Error('Shell command interrupted');
		if (input.length || eof) break;
		await new Promise<void>((resolve) => (wake = resolve));
		wake = undefined;
	}
	const head = input[0];
	if (!head) return empty;
	const bytes = head.subarray(0, capacity);
	if (head.length === bytes.length) input.shift();
	else input[0] = head.subarray(bytes.length);
	pendingBytes -= bytes.length;
	if (!toolRunning && prompt && bytes.includes(10)) {
		prompt = false;
		await checkpoint();
	}
	return bytes;
}
const busyboxDigest = '30ea0ce3a36013b343dddc0045c72f490c468268c1a1fd2050fdc8702f97bd40';
async function loadBusybox(root: string) {
	const bytes = await fetchPinnedRuntimeAsset({
		url: new URL('container-app/objects/' + busyboxDigest + '/busybox.wasm', root).href,
		receipt: { bytes: 634885, sha256: busyboxDigest },
		maxAssetBytes: 634885
	});
	return await WebAssembly.compile(bytes as Uint8Array<ArrayBuffer>);
}
let pendingToolchain: PromiseWithResolvers<BashProfileConfiguration> | undefined;
function requestToolchain() {
	if (!pendingToolchain) {
		pendingToolchain = Promise.withResolvers<BashProfileConfiguration>();
		send({ type: 'toolchain' });
	}
	return pendingToolchain.promise;
}
function shellKernel(root: string, commands: readonly string[]) {
	let program: Promise<WebAssembly.Module> | undefined;
	let busyboxDisk: MemoryFileSystem | undefined;
	const newDisk = () => new MemoryFileSystem({ maxBytes: 256 * 1024 * 1024, maxInodes: 16384 });
	let compiler: ReturnType<typeof loadPrivateShellClang> | undefined;
	const exits = new Map<number, number>();
	let pid = 10000;
	return {
		select(read: number[], write: number[], timeoutMs: number) {
			// Readline polls for typeahead before redisplaying a key. A blocking
			// read can suspend through JSPI, but this poll must return immediately.
			if (timeoutMs !== 0 || write.length || read.length !== 1) return null;
			const fs = shell.FS;
			if (fs.getStream(read[0])?.node !== fs.lookupPath('/dev/stdin').node) return null;
			return { read: pendingBytes || eof ? read : [], write: [] };
		},
		async spawn(
			path: string,
			argv: string[],
			env: Record<string, string>,
			cwd: string | null,
			fds: number[],
			dup: number[][]
		) {
			const fs = shell.FS;
			const name = path.split('/').at(-1)!;
			const registered =
				path === '/usr/local/bin/' + name &&
				(commands.includes(name) || name === 'clang' || name === 'wasm-run');
			const artifact =
				!registered && (path.startsWith('./') || path.startsWith('/workspace/'));
			if (!registered && !artifact) return -44;
			const streams = fds.map((n) => fs.getStream(n));
			for (const [from, to] of dup) if (to >= 0 && to <= 2) streams[to] = fs.getStream(from);
			const read = (length: number) => {
				const stream = streams[0];
				if (!stream) return empty;
				if (fs.isChrdev(stream.node.mode)) return readInput(length);
				const bytes = new Uint8Array(length);
				return bytes.subarray(0, fs.read(stream, bytes, 0, length));
			};
			const write = (fd: 1 | 2, data: Uint8Array) => {
				const stream = streams[fd];
				if (!stream) return 0;
				return fs.write(stream, data, 0, data.length);
			};
			try {
				const before = readShellTree(tree, toolRoots);
				const directory = cwd ?? fs.cwd();
				const contextEnv = env ?? {};
				toolRunning = true;
				interruptReader = false;
				toolController = new AbortController();
				const clang =
					name === 'clang' && registered
						? await (compiler ??= import('./private-shell-clang.js')
								.then(async (m) =>
									m.loadPrivateShellClang(await requestToolchain())
								)
								.catch((e) => {
									compiler = undefined;
									throw e;
								}))
						: undefined;
				const guest = artifact || name === 'wasm-run';
				// BusyBox may only modify the three synchronized mounts. Reconcile them
				// before every invocation. User-provided executables keep a fresh VFS.
				const disk = clang?.fs ?? (guest ? newDisk() : (busyboxDisk ??= newDisk()));
				const files = containerFiles(disk);
				const old = readShellTree(files, toolRoots);
				applyShellChanges(files, old, shellChanges(old, before), toolRoots);
				let fed = empty as Uint8Array,
					offset = 0,
					outputBytes = 0;
				const io = {
					isOpen: (fd: number) => !!streams[fd],
					read(length: number) {
						const b = fed.subarray(offset, offset + length);
						offset += b.length;
						return b;
					},
					write(fd: 1 | 2, b: Uint8Array) {
						outputBytes += b.length;
						if (outputBytes > 16 * 1024 * 1024)
							throw new Error('Shell command output limit exceeded');
						return write(fd, b);
					},
					capture: () => ({ stdout: empty, stderr: empty })
				};
				let status = 1;
				try {
					if (clang) {
						// The synchronous native compiler consumes stdin for explicit '-' inputs.
						if (argv.slice(1).includes('-')) {
							const chunks: Uint8Array[] = [];
							let size = 0;
							for (;;) {
								const b = await read(65536);
								if (!b.length) break;
								size += b.length;
								if (size > 16 * 1024 * 1024)
									throw new Error('Compiler stdin limit exceeded');
								chunks.push(b);
							}
							fed = new Uint8Array(size);
							let pos = 0;
							for (const b of chunks) {
								fed.set(b, pos);
								pos += b.length;
							}
						}
						status = clang.run(argv.slice(1), directory, contextEnv, io);
					} else {
						const executable = artifact ? path : argv[1];
						if (guest && !executable)
							throw new Error('wasm-run requires a workspace path');
						let image: WebAssembly.Module;
						if (guest) {
							const bytes = disk.readFile(executable, { cwd: directory });
							const checked = await limitWasmMemory(
								Uint8Array.from(bytes),
								256 * 1024 * 1024,
								{ runtimeLabel: 'Terminal WASI program' }
							);
							image = await WebAssembly.compile(checked.bytes);
						} else {
							program ??= loadBusybox(root).catch((e) => {
								program = undefined;
								throw e;
							});
							image = await program;
						}
						const host = createWasiHost({
							fs: disk,
							args: guest
								? artifact
									? argv
									: argv.slice(1)
								: [name, ...argv.slice(1)],
							env: contextEnv,
							cwd: directory,
							stdin: empty,
							maxOutputBytes: 16 * 1024 * 1024,
							stdio: io
						});
						try {
							toolController.signal.throwIfAborted();
							status = (
								await host.runInteractive(image, read, {
									createClockPoll: createWasiClockPoll,
									signal: toolController.signal
								})
							).code;
						} finally {
							host.dispose();
						}
					}
				} catch (e) {
					if (interruptReader) status = 130;
					else write(2, encoder.encode(name + ': ' + String(e) + '\n'));
				} finally {
					if (interruptReader) send({ type: 'interrupted' });
					toolRunning = false;
				}
				const changed = shellChanges(before, readShellTree(files, toolRoots));
				applyShellChanges(tree, readShellTree(tree, toolRoots), changed, toolRoots);
				if (clang && status === 0) {
					for (const { after } of changed) {
						const b = after?.data;
						if (after && b && b[0] === 0 && b[1] === 97 && b[2] === 115 && b[3] === 109)
							fs.chmod(after.path, 0o755);
					}
				}
				const child = ++pid;
				exits.set(child, status << 8);
				return child;
			} catch (error) {
				toolRunning = false;
				write(2, encoder.encode(name + ': ' + String(error) + '\n'));
				return -29;
			} finally {
				toolController = undefined;
			}
		},
		wait(wanted: number) {
			const child = wanted > 0 ? wanted : exits.keys().next().value;
			if (!child || !exits.has(child)) return -12;
			const status = exits.get(child)!;
			exits.delete(child);
			return [child, status];
		}
	};
}
async function start(m: Extract<PrivateShellRequest, { type: 'start' }>) {
	const base = new URL('wasm-bash-private/', m.root);
	const get = (key: 'glue' | 'wasm') => {
		const receipt = bashPrivateProfile[key];
		return fetchPinnedRuntimeAsset({
			url: new URL(receipt.filename + '?v=' + receipt.sha256, base).href,
			receipt,
			maxAssetBytes: 8 * 1024 * 1024
		});
	};
	const [glue, wasm] = await Promise.all([get('glue'), get('wasm')]);
	const { factory, binary } = await openPrivateBashImage({ glue, wasm }, 8 * 1024 * 1024);
	const checked = await limitWasmMemory(binary, 256 * 1024 * 1024, { runtimeLabel: 'GNU Bash' });
	const image = await WebAssembly.compile(checked.bytes);
	const ready = Promise.withResolvers<void>();
	const options = {
		jspi: true,
		wasmBinary: checked.bytes,
		thisProgram: '/bin/bash',
		stdin: () => null,
		readInput,
		stdout: (b: number) => output('stdout', b),
		stderr: (b: number) => output('stderr', b),
		onRuntimeInitialized: ready.resolve,
		onAbort: ready.reject,
		sliccKernel: shellKernel(m.root, m.commands),
		instantiateWasm(
			imports: WebAssembly.Imports,
			receive: (i: WebAssembly.Instance, m: WebAssembly.Module) => void
		) {
			// Slicc's native POSIX spawn returns the child PID after the command is admitted.
			const jspi = WebAssembly as typeof WebAssembly & {
				Suspending: new (fn: (...args: number[]) => unknown) => WebAssembly.ImportValue;
			};
			const env = imports.env;
			env.slicc_spawn_capture_js = new jspi.Suspending(
				env.slicc_spawn_capture_js as (...args: number[]) => unknown
			);
			void WebAssembly.instantiate(image, imports).then(
				(i) => receive(i, image),
				ready.reject
			);
		}
	};
	factory(options);
	await ready.promise;
	shell = options as unknown as Module;
	const fs = shell.FS;
	tree = bashFiles(fs);
	for (const dir of [...toolRoots, '/usr/local/bin']) fs.mkdirTree(dir);
	for (const entry of m.files) tree.put(entry);
	previous = readShellTree(tree, roots);
	for (const name of [...m.commands, 'clang', 'wasm-run']) {
		const path = '/usr/local/bin/' + name;
		fs.writeFile(path, '');
		fs.chmod(path, 0o755);
	}
	fs.chdir(m.cwd);
	fs.createDevice('/dev', 'wasm-idle-prompt', null, (b) => {
		if (b === 80) {
			prompt = true;
			checkpointNeeded = true;
		}
		if (b === 65 && applying) {
			if (applying.action === 'suspend' || applying.action === 'resume') {
				flush();
				muted = applying.action === 'suspend';
				send({ type: 'output', stream: 'stdout', bytes: encoder.encode('\r\n') });
			}
			send({ type: 'control', id: applying.id, cwd: fs.cwd() });
			applying = undefined;
		}
	});
	// The rcfile runs in the real interactive Bash, after libc's initial environment copy.
	const quote = (s: string) => "'" + s.replaceAll("'", "'\\''") + "'";
	const env = { ...m.env, HOME: '/home/user', PATH: '/usr/local/bin:/usr/bin:/bin', PWD: m.cwd };
	fs.mkdirTree('/home/user');
	const rc = [
		...Object.entries(env)
			.filter(([k]) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(k) && k !== 'PROMPT_COMMAND')
			.map(([k, v]) => 'export ' + k + '=' + quote(v)),
		'set +m',
		'PROMPT_COMMAND="builtin printf P > /dev/wasm-idle-prompt"',
		'__wasm_idle_control() { local saved_status=$? action dest cols rows; IFS=" " builtin read -r action dest cols rows < /.wasm-idle-control;',
		'case "$action" in eof) builtin exit "$saved_status";; directory) builtin cd -- "$dest";; resize) COLUMNS=$cols; LINES=$rows;; esac;',
		'builtin printf A > /dev/wasm-idle-prompt; }',
		'bind -x \'"\\C-x\\C-]":__wasm_idle_control\'',
		'COLUMNS=' + m.columns,
		'LINES=' + m.rows
	].join('\n');
	fs.writeFile('/.wasm-idle-rc', rc + '\n');
	const code = await shell.sliccRunMain(['--noprofile', '--rcfile', '/.wasm-idle-rc', '-i']);
	flush();
	await checkpoint();
	send({ type: 'exit', code });
}
self.onmessage = ({ data: m }: MessageEvent<PrivateShellRequest>) => {
	try {
		if (m.type === 'toolchain') {
			if ('error' in m) pendingToolchain?.reject(new Error(m.error));
			else pendingToolchain?.resolve(m.config);
			pendingToolchain = undefined;
		} else if (m.type === 'start')
			void start(m).catch((e) => send({ type: 'error', message: String(e) }));
		else if (m.type === 'sync') {
			const reply = syncReply;
			syncReply = undefined;
			reply?.(m.changes);
		} else if (m.type === 'input' && !eof) queue(m.bytes);
		else if (m.type === 'eof') {
			eof = true;
			wake?.();
		} else if (m.type === 'control') {
			controls.push(m);
			wake?.();
		} else if (m.type === 'cancel') {
			const i = controls.findIndex((c) => c.id === m.id);
			if (i !== -1) controls.splice(i, 1);
		} else if (m.type === 'interrupt') {
			if (toolRunning) {
				interruptReader = true;
				toolController?.abort();
				wake?.();
				return;
			} else if (shell) {
				shell._slicc_raise(2);
				queue(Uint8Array.of(10));
			}
			send({ type: 'interrupted' });
		}
	} catch (e) {
		send({ type: 'error', message: String(e) });
	}
};
