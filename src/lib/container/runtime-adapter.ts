import { ScriptExitError } from '../playground/executionObservation.js';
import {
	assertDebugBreakpointSupport,
	normalizeDebugSourceBreakpoints,
	normalizeLanguageId,
	RuntimeAssetCache,
	validateWorkspaceFiles,
	type DebugSourceBreakpoint,
	type ProgressLike,
	type WorkspaceFile
} from '@wasm-idle/core';
import {
	ContainerError,
	type Container,
	type ContainerProcess,
	type FileVersion,
	type LiveCommandAdapter,
	type MemoryFileSystem
} from '@wasm-idle/container';
import type {
	BoundSandbox,
	PlaygroundBinding,
	SandboxRuntimeAssets
} from '../playground/sandbox.js';
import type { SandboxExecutionOptions } from '../playground/options.js';
import {
	decodeWorkspaceText,
	isRuntimeWorkspacePath,
	runtimeWorkspacePathHint,
	workspaceFileFromBytes,
	workspaceParents
} from './workspace.js';
import type {
	ContainerExecutionSource,
	ContainerWorkerEvent,
	ContainerWorkspaceDelta,
	ContainerWorkspaceEntry,
	ContainerWorkspaceFileMetadata,
	SavedWorkspaceDirectory
} from './protocol.js';

const COMMAND = 'website-playground-engine';
const ADAPTER = 'website-playground-host-v1';
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const defaultSource = (language: string) =>
	({
		C: 'main.c',
		CPP: 'main.cpp',
		PYTHON: 'main.py',
		PYTHON3: 'main.py',
		JAVA: 'Main.java',
		RUST: 'main.rs',
		GO: 'main.go',
		JAVASCRIPT: 'main.js',
		TYPESCRIPT: 'main.ts'
	})[language] ?? 'main.txt';
type EngineSandbox = BoundSandbox & Record<string, unknown>;
interface Warm {
	promise: Promise<void>;
	controller: AbortController;
	/** A job owns a claimed warm-up; cancelling the speculative request no longer aborts it. */
	claimed: boolean;
}
interface Session {
	binding: PlaygroundBinding;
	sandbox: Promise<EngineSandbox>;
	active?: Job;
	warm?: Warm;
	pins: number;
	debugging: boolean;
	failed?: boolean;
	/** The sandbox completed a load and has not been terminated since. */
	loaded?: boolean;
	pendingInput: string[];
	pendingBytes: number;
	pendingEof: boolean;
}
interface Job {
	id: string;
	language: string;
	method: 'load' | 'prepare' | 'run';
	requestId: number;
	code: string;
	log: boolean;
	args: string[];
	options: SandboxExecutionOptions;
	signal: AbortSignal;
	controller: AbortController;
	finished: Promise<void>;
	/** A warm-up this job claimed; it settles before the job uses the sandbox. */
	warm?: Promise<void>;
	progress?: ProgressLike;
	result?: boolean | string;
	error?: unknown;
	process?: ContainerProcess;
	writer?: WritableStreamDefaultWriter<Uint8Array>;
	output?: (data: string) => void;
	readyForInput?: boolean;
}
export type ContainerRuntimeBindingFactory = (
	runtimeAssets: SandboxRuntimeAssets,
	options?: { runtimeAssetCache?: RuntimeAssetCache }
) => PlaygroundBinding;

export interface ContainerRuntimeAdapterOptions {
	runtimeAssets: SandboxRuntimeAssets;
	emit(event: ContainerWorkerEvent): void;
	/** The application chooses its real language registry; the host imports no engines. */
	createBinding: ContainerRuntimeBindingFactory;
	/** Most recently used language bindings. Active jobs and debugger sessions are pinned. */
	maxSessions?: number;
	/** Shared immutable bootstrap asset budget for all languages in this container. */
	maxAssetBytes?: number;
}

/** Existing real engines keep their private runtime FS; their source snapshot is the common VFS. */
export class ContainerRuntimeAdapter {
	readonly adapter: LiveCommandAdapter;
	readonly commands = {
		[COMMAND]: { adapter: ADAPTER, bytes: new Uint8Array(), argv0: COMMAND }
	};
	readonly filesystemProfile = 'shared-source-snapshot; runtime-private-files-not-exported';
	#container?: Container;
	#sessions = new Map<string, Session>();
	#runtimeAssetCache: RuntimeAssetCache;
	#maxSessions: number;
	#retiring = new Set<Promise<void>>();
	// Keep only the last project. Versions remain valid across changes in unrelated directories.
	#source?: {
		language: string;
		activePath: string;
		generation: number;
		code: string;
		files: Map<string, { version: FileVersion; content: WorkspaceFile['content'] }>;
	};
	#jobs = new Map<string, Job>();
	#published = new Map<string, Set<string>>();
	#implicitDirectories = new Map<string, Map<string, number>>();
	#workspaceReads = new Map<string, { revision: number; versions: Map<string, FileVersion> }>();
	#nextJob = 0;
	#disposed = false;

	constructor(private readonly settings: ContainerRuntimeAdapterOptions) {
		this.#maxSessions = settings.maxSessions ?? 3;
		if (!Number.isSafeInteger(this.#maxSessions) || this.#maxSessions < 1)
			throw new TypeError('maxSessions must be a positive safe integer');
		this.#runtimeAssetCache = new RuntimeAssetCache(settings.maxAssetBytes);
		this.adapter = {
			id: ADAPTER,
			filesystem: 'live',
			start: async (request) => {
				const job = this.#jobs.get(request.invocation.args[0]);
				if (
					!job ||
					request.invocation.args.length !== 1 ||
					request.fs !== this.fs ||
					request.invocation.cwd !== this.directory(job.language)
				)
					throw new ContainerError('INVALID_ARGUMENT', 'Unknown application runtime job');
				let output!: ReadableStreamDefaultController<Uint8Array>,
					errors!: ReadableStreamDefaultController<Uint8Array>;
				let closed = false,
					bytes = 0;
				const stdout = new ReadableStream<Uint8Array>({
					start(controller) {
						output = controller;
					}
				});
				const stderr = new ReadableStream<Uint8Array>({
					start(controller) {
						errors = controller;
					}
				});
				const session = this.#sessions.get(job.language);
				if (session?.active !== job)
					throw new ContainerError('INVALID_ARGUMENT', 'Runtime job lost its session');
				job.output = (data) => {
					if (closed || request.signal.aborted) return;
					const chunk = encoder.encode(data);
					bytes += chunk.byteLength;
					if (bytes > request.limits.maxOutputBytes) {
						job.error = new ContainerError(
							'RESOURCE_LIMIT',
							'Runtime output exceeds the container limit'
						);
						job.controller.abort(job.error);
						return;
					}
					if (chunk.byteLength) output.enqueue(chunk);
				};
				const abort = () => {
					session.loaded = false;
					void session.sandbox.then((sandbox) => sandbox.terminate()).catch(() => {});
				};
				request.signal.addEventListener('abort', abort, { once: true });
				return {
					stdin: new WritableStream<Uint8Array>({
						write: (chunk) =>
							this.write(job.language, decoder.decode(chunk, { stream: true })),
						close: () => (job.method === 'run' ? this.eof(job.language) : undefined)
					}),
					stdout,
					stderr,
					run: async () => {
						try {
							// A failed warm-up leaves the load to this job, as without prewarming.
							await job.warm?.catch(() => {});
							const sandbox = await session.sandbox;
							request.signal.throwIfAborted();
							const options = { ...job.options, signal: request.signal };
							if (job.method === 'load') {
								session.loaded = false;
								await sandbox.load(
									job.code,
									job.log,
									job.args,
									options,
									job.progress
								);
								session.loaded = true;
								job.result = true;
							} else {
								const running = sandbox.run(
									job.code,
									job.method === 'prepare',
									job.log,
									job.progress,
									job.args,
									options
								);
								if (job.method === 'run') {
									job.readyForInput = true;
									await this.flushInput(session, sandbox);
								}
								job.result = await running;
							}
							if (job.error) throw job.error;
							return { code: job.result === false ? 1 : 0 };
						} catch (error) {
							job.error = error;
							if (job.method === 'load') session.failed = true;
							if (error instanceof ScriptExitError) return { code: error.exitCode };
							throw error;
						}
					},
					dispose: async () => {
						if (closed) return;
						closed = true;
						request.signal.removeEventListener('abort', abort);
						job.readyForInput = false;
						if (request.signal.aborted) {
							session.loaded = false;
							await session.sandbox
								.then((sandbox) => sandbox.terminate())
								.catch(() => {});
						}
						output.close();
						errors.close();
					}
				};
			}
		};
	}
	attach(container: Container) {
		if (this.#container) throw new Error('Runtime adapter is already attached');
		this.#container = container;
	}
	get fs(): MemoryFileSystem {
		if (!this.#container) throw new Error('Container not attached');
		return this.#container.fs;
	}
	private directoryPath(language: string) {
		if (
			typeof language !== 'string' ||
			!/^[A-Z][A-Z0-9_]{0,63}$/u.test(language) ||
			!normalizeLanguageId(language)
		)
			throw new TypeError('Unsupported workspace language');
		return `/workspace/${language}`;
	}
	directory(language: string) {
		const path = this.directoryPath(language);
		this.fs.mkdir(path, { recursive: true });
		return path;
	}
	private retireSession(language: string, session: Session): Promise<void> {
		if (this.#sessions.get(language) !== session) return Promise.resolve();
		this.#sessions.delete(language);
		const closing = Promise.resolve()
			.then(() => session.binding.dispose?.())
			.finally(() => this.#retiring.delete(closing));
		this.#retiring.add(closing);
		return closing;
	}
	private session(language: string): Session {
		if (this.#disposed) throw new Error('Runtime owner disposed');
		let session = this.#sessions.get(language);
		if (session) {
			this.#sessions.delete(language);
			this.#sessions.set(language, session);
			return session;
		}
		if (this.#sessions.size >= this.#maxSessions) {
			const idle = [...this.#sessions].find(
				([, candidate]) =>
					!candidate.active &&
					!candidate.warm &&
					!candidate.debugging &&
					!candidate.pins &&
					!candidate.pendingInput.length &&
					!candidate.pendingEof
			);
			if (!idle) throw new ContainerError('RESOURCE_LIMIT', 'All runtime sessions are busy');
			void this.retireSession(...idle).catch(() => {});
		}
		const binding = this.settings.createBinding(this.settings.runtimeAssets, {
			runtimeAssetCache: this.#runtimeAssetCache
		});
		session = {
			binding,
			sandbox: undefined as unknown as Promise<EngineSandbox>,
			pins: 0,
			debugging: false,
			pendingInput: [],
			pendingBytes: 0,
			pendingEof: false
		};
		const owner = session;
		session.sandbox = binding.load(language).then((value) => {
			const sandbox = value as EngineSandbox;
			sandbox.output = (data) => owner.active?.output?.(data);
			for (const [property, name] of [
				['ondebug', 'debug'],
				['oncompilerdiagnostic', 'diagnostic'],
				['image', 'image']
			] as const)
				sandbox[property] = (data: unknown) => {
					if (this.#sessions.get(language) !== owner) return;
					if (name === 'debug') {
						const type = (data as { type?: string })?.type;
						if (type === 'pause') owner.debugging = true;
						if (type === 'stop') owner.debugging = false;
					}
					this.settings.emit({
						language,
						name,
						data,
						requestId: owner.active?.requestId
					});
				};
			return sandbox;
		});
		void session.sandbox.catch(() => {
			owner.failed = true;
			if (!owner.active) void this.retireSession(language, owner).catch(() => {});
		});
		this.#sessions.set(language, session);
		return session;
	}
	syncWorkspace(
		language: string,
		files: readonly WorkspaceFile[],
		expectedBaseFiles?: readonly WorkspaceFile[],
		project?: readonly ContainerWorkspaceFileMetadata[],
		restoreDirectories?: readonly SavedWorkspaceDirectory[] | null
	) {
		const path = this.directoryPath(language);
		const limits = {
			maxFiles: 2048,
			// The container accepts a 4096-byte absolute path, including its project directory.
			maxPathBytes: 4096 - path.length - 1,
			maxFileBytes: 16 * 1024 * 1024,
			maxTotalBytes: 64 * 1024 * 1024,
			caseSensitive: true
		};
		const validated = validateWorkspaceFiles(files, limits, 'posix');
		const next = new Set(validated.map((file) => file.path));
		let publishedNext = next;
		if (project !== undefined) {
			if (expectedBaseFiles === undefined || !Array.isArray(project) || project.length > 2048)
				throw new TypeError('Invalid workspace delta metadata');
			// Keep whole-project path/count/size admission without sending unchanged bodies.
			const paths = validateWorkspaceFiles(
				project.map((file) => ({ path: file.path, content: '' })),
				limits,
				'posix'
			);
			const sizes = new Map<string, number>();
			let total = 0;
			for (let index = 0; index < paths.length; index++) {
				const size = project[index].bytes;
				if (!Number.isSafeInteger(size) || size < 0 || size > 16 * 1024 * 1024)
					throw new TypeError('Invalid workspace file size');
				total += size;
				sizes.set(paths[index].path, size);
			}
			if (total > 64 * 1024 * 1024) throw new TypeError('Workspace exceeds total size limit');
			for (const file of validated) {
				const size =
					typeof file.content === 'string'
						? encoder.encode(file.content).length
						: file.content.length;
				if (sizes.get(file.path) !== size)
					throw new TypeError('Workspace delta size mismatch');
			}
			publishedNext = new Set(sizes.keys());
		}
		const asBytes = (content: WorkspaceFile['content']) =>
			typeof content === 'string' ? encoder.encode(content) : content;
		const equal = (left: Uint8Array | undefined, right: Uint8Array | undefined) =>
			left === undefined || right === undefined
				? left === right
				: left.length === right.length &&
					left.every((byte, index) => byte === right[index]);
		const base =
			expectedBaseFiles === undefined
				? undefined
				: new Map(
						validateWorkspaceFiles(expectedBaseFiles, limits, 'posix').map((file) => [
							file.path,
							asBytes(file.content)
						])
					);
		const previousPaths = base?.keys() ?? this.#published.get(language) ?? [];
		const deletions = [...previousPaths].filter((previous) => !next.has(previous));
		if (project && deletions.some((name) => publishedNext.has(name)))
			throw new TypeError('Deleted workspace file remains in project metadata');
		const context = { root: path, cwd: path };
		const implicit = this.#implicitDirectories.get(language) ?? new Map<string, number>();
		const writes = validated.filter(
			(file) => !base?.has(file.path) || !equal(base.get(file.path), asBytes(file.content))
		);
		const deletedPaths = new Set(deletions);
		const missingDirectories = new Set<string>();
		const replace = new Set(
			writes.map((file) => file.path).filter((name) => implicit.has(name))
		);
		const replaceEmptyDirectories = replace.size
			? [...implicit]
					.filter(
						([name]) =>
							replace.has(name) ||
							[...workspaceParents(name)].some((parent) => replace.has(parent))
					)
					.map(([name, inode]) => ({ path: name, inode }))
			: [];
		const replaceableInodes = new Map(
			replaceEmptyDirectories.map(({ path, inode }) => [path, inode])
		);
		// The backup owns named project directories as well as files. Remove only
		// still-empty directory inodes; other shell entries remain independently owned.
		const restored = new Map<string, boolean>();
		if (restoreDirectories !== undefined) {
			const keep = new Set([...publishedNext].flatMap((file) => [...workspaceParents(file)]));
			for (const entry of restoreDirectories ?? []) {
				const fullPath = typeof entry === 'string' ? entry : entry.path;
				const name = fullPath.slice(language.length + 1);
				for (const parent of workspaceParents(name)) {
					keep.add(parent);
					if (!restored.has(parent)) restored.set(parent, false);
				}
				keep.add(name);
				restored.set(name, typeof entry !== 'string');
			}
			for (const entry of this.listWorkspaceFiles()) {
				if (entry.type !== 'directory' || !entry.path.startsWith(language + '/')) continue;
				const name = entry.path.slice(language.length + 1);
				// Older backups only describe files. They can replace an empty tree
				// with an incoming file but have no authority over unrelated directories.
				if (
					restoreDirectories === null &&
					!publishedNext.has(name) &&
					![...workspaceParents(name)].some((parent) => publishedNext.has(parent))
				)
					continue;
				if (!keep.has(name) && !replaceableInodes.has(name))
					replaceableInodes.set(name, this.fs.lstat(name, context).inode);
			}
		}

		for (const parent of new Set(writes.flatMap((file) => [...workspaceParents(file.path)]))) {
			try {
				const stat = this.fs.lstat(parent, context);
				if (stat.type === 'file' && deletedPaths.has(parent))
					missingDirectories.add(parent);
			} catch (error) {
				if (!['ENOENT', 'ENOTDIR'].includes((error as { code: string }).code)) throw error;
				missingDirectories.add(parent);
			}
		}
		const current = (name: string, addition = false) => {
			try {
				return this.fs.readFile(name, { root: path, cwd: path });
			} catch (error) {
				const code = (error as { code?: string }).code;
				if (
					code === 'EISDIR' &&
					addition &&
					this.fs.lstat(name, context).inode === replaceableInodes.get(name)
				)
					return undefined;
				if (
					code === 'ENOTDIR' &&
					addition &&
					[...workspaceParents(name)].some((parent) => deletedPaths.has(parent))
				)
					return undefined;
				if (code !== 'ENOENT') throw error;
				return undefined;
			}
		};
		// Compare all touched files before publishing even the first edit. Shell-created
		// paths outside the editor's baseline are retained unless explicitly supplied.
		if (base) {
			for (const file of validated) {
				const before = base.get(file.path),
					after = asBytes(file.content);
				if (equal(before, after)) continue;
				const present = current(file.path, before === undefined);
				if (!equal(present, before) && !equal(present, after))
					throw new ContainerError(
						'FILESYSTEM_CONFLICT',
						`Workspace changed while editing ${file.path}`
					);
			}
			for (const file of deletions)
				if (current(file) !== undefined && !equal(current(file), base.get(file)))
					throw new ContainerError(
						'FILESYSTEM_CONFLICT',
						`Workspace changed before deleting ${file}`
					);
		}
		this.fs.applyFileChanges(
			{
				remove: deletions,
				replaceEmptyDirectories: [...replaceableInodes].map(([path, inode]) => ({
					path,
					inode
				})),
				createDirectories: [...restored.keys()],
				write: writes.map((file) => ({ path: file.path, bytes: asBytes(file.content) }))
			},
			{ root: path, cwd: path, createRoot: true }
		);
		// Publish provenance only after the atomic VFS operation has succeeded.
		for (const name of replaceableInodes.keys()) implicit.delete(name);
		for (const name of missingDirectories) {
			const stat = this.fs.lstat(name, context);
			if (stat.type === 'directory') implicit.set(name, stat.inode);
		}
		for (const [name, editorOwned] of restored) {
			if (editorOwned) implicit.set(name, this.fs.lstat(name, context).inode);
			else implicit.delete(name);
		}
		this.#implicitDirectories.set(language, implicit);
		this.#published.set(language, publishedNext);
	}
	readWorkspaceDelta(language: string, since?: number): ContainerWorkspaceDelta {
		const root = this.directoryPath(language);
		const previous = this.#workspaceReads.get(language);
		const reset = !previous || since !== previous.revision;
		const versions = new Map<string, FileVersion>();
		const files: WorkspaceFile[] = [];
		const visit = (path: string) => {
			for (const name of this.fs.readdir(path || '.', { root, cwd: root })) {
				const relative = path ? `${path}/${name}` : name;
				const options = { root, cwd: root };
				const stat = this.fs.lstat(relative, options);
				if (stat.type === 'directory') visit(relative);
				else if (stat.type === 'file') {
					const version = this.fs.captureFileVersion(relative, options);
					versions.set(relative, version);
					if (reset || previous?.versions.get(relative) !== version)
						files.push({
							path: relative,
							content: this.fs.readFile(relative, options)
						});
				}
			}
		};
		// Projects can be removed or replaced by a shell file. Only the directory
		// represents project contents; unrelated read failures must remain retryable.
		let isDirectory = false;
		try {
			isDirectory = this.fs.lstat(root).type === 'directory';
		} catch (error) {
			if ((error as { code?: string }).code !== 'ENOENT') throw error;
		}
		if (isDirectory) visit('');
		const deleted = reset
			? []
			: [...previous!.versions.keys()].filter((path) => !versions.has(path));
		const revision = (previous?.revision ?? 0) + 1;
		this.#workspaceReads.set(language, { revision, versions });
		return { revision, reset, files, deleted };
	}
	readWorkspace(language: string) {
		const root = this.directory(language),
			files: { path: string; content: Uint8Array }[] = [];
		const visit = (path: string) => {
			for (const name of this.fs.readdir(path || '.', { root, cwd: root })) {
				const relative = path ? `${path}/${name}` : name;
				const stat = this.fs.lstat(relative, { root, cwd: root });
				if (stat.type === 'directory') visit(relative);
				else if (stat.type === 'file')
					files.push({
						path: relative,
						content: this.fs.readFile(relative, { root, cwd: root })
					});
			}
		};
		visit('');
		return files;
	}
	restoreWorkspaceDirectories(directories: readonly SavedWorkspaceDirectory[]) {
		const options = { root: '/workspace', cwd: '/workspace', recursive: true };
		for (const directory of directories) {
			const path = typeof directory === 'string' ? directory : directory.path;
			this.fs.mkdir(path, options);
			if (typeof directory === 'string') continue;
			const slash = path.indexOf('/');
			const project = path.slice(0, slash);
			const implicit = this.#implicitDirectories.get(project) ?? new Map<string, number>();
			implicit.set(path.slice(slash + 1), this.fs.lstat(path, options).inode);
			this.#implicitDirectories.set(project, implicit);
		}
	}
	/** Enumerate the common namespace without copying file bodies or following links. */
	listWorkspaceFiles(): ContainerWorkspaceEntry[] {
		const entries: ContainerWorkspaceEntry[] = [];
		const options = { root: '/workspace', cwd: '/workspace' };
		const visit = (parent: string) => {
			for (const name of this.fs.readdir(parent || '.', options)) {
				const path = parent ? `${parent}/${name}` : name;
				const stat = this.fs.lstat(path, options);
				if (stat.type !== 'file' && stat.type !== 'directory' && stat.type !== 'symlink')
					continue;
				const entry: ContainerWorkspaceEntry = { path, type: stat.type, size: stat.size };
				if (stat.type === 'directory') {
					const slash = path.indexOf('/');
					const implicit = this.#implicitDirectories.get(path.slice(0, slash));
					if (slash > 0 && implicit?.get(path.slice(slash + 1)) === stat.inode)
						entry.editorOwned = true;
				}
				entries.push(entry);
				if (stat.type === 'directory') visit(path);
			}
		};
		visit('');
		return entries;
	}
	inputs(language: string, code: ContainerExecutionSource, options: SandboxExecutionOptions) {
		const root = code === null ? this.directoryPath(language) : this.directory(language);
		const activePath = options.activePath ?? defaultSource(language);
		if (!isRuntimeWorkspacePath(activePath)) throw new Error(runtimeWorkspacePathHint);
		// A published file may have been removed by the shell. Let the read fail
		// in that case. Bootstrapping from a partial request could delete siblings.
		if (code !== null) {
			try {
				this.fs.stat(activePath, { root, cwd: root });
			} catch (error) {
				if ((error as { code?: string }).code !== 'ENOENT') throw error;
				this.syncWorkspace(language, [
					...new Map(
						[
							...(options.workspaceFiles ?? []),
							{ path: activePath, content: code }
						].map((entry) => [entry.path, entry])
					).values()
				]);
			}
		}
		const previous =
			this.#source?.language === language && this.#source.activePath === activePath
				? this.#source
				: undefined;
		const snapshot =
			previous && previous.generation === this.fs.generation
				? previous
				: this.snapshotProject(language, activePath, root, previous?.files);
		this.#source = snapshot;
		return {
			code: snapshot.code,
			options: {
				...options,
				activePath,
				// Sandbox callbacks may mutate or transfer their inputs. Never expose the
				// cached array or its binary storage even on a prepare -> run cache hit.
				workspaceFiles: [...snapshot.files].map(([path, { content }]) => ({
					path,
					content: typeof content === 'string' ? content : content.slice()
				}))
			} as unknown as SandboxExecutionOptions
		};
	}
	private snapshotProject(
		language: string,
		activePath: string,
		root: string,
		previous?: Map<string, { version: FileVersion; content: WorkspaceFile['content'] }>
	) {
		const options = { root, cwd: root };
		const files = new Map<
			string,
			{ version: FileVersion; content: WorkspaceFile['content'] }
		>();
		const readSource = () => {
			const bytes = this.fs.readFile(activePath, options);
			const binaryWasm =
				language === 'WASM' &&
				bytes[0] === 0 &&
				bytes[1] === 0x61 &&
				bytes[2] === 0x73 &&
				bytes[3] === 0x6d;
			return binaryWasm
				? workspaceFileFromBytes(activePath, bytes).content
				: new TextDecoder('utf-8', { fatal: true }).decode(bytes);
		};
		const visit = (parent: string) => {
			for (const name of this.fs.readdir(parent || '.', options)) {
				const path = parent ? parent + '/' + name : name;
				const { type } = this.fs.lstat(path, options);
				if (type === 'directory') visit(path);
				if (type !== 'file' || !isRuntimeWorkspacePath(path)) continue;
				const version = this.fs.captureFileVersion(path, options);
				const cached = previous?.get(path);
				if (cached?.version === version) files.set(path, cached);
				else if (path === activePath) files.set(path, { version, content: readSource() });
				else {
					const bytes = this.fs.readFile(path, options);
					files.set(path, {
						version,
						content: decodeWorkspaceText(path, bytes) ?? bytes
					});
				}
			}
		};
		visit('');
		// A symlink can be the selected source but is never a workspace file.
		const selected = files.get(activePath)?.content;
		const code = typeof selected === 'string' ? selected : readSource();
		return { language, activePath, generation: this.fs.generation, files, code };
	}
	async execute(
		method: Job['method'],
		language: string,
		code: ContainerExecutionSource = '',
		log = true,
		args: string[] = [],
		options: SandboxExecutionOptions = {},
		signal: AbortSignal,
		progress?: ProgressLike,
		requestId = 0
	) {
		signal.throwIfAborted();
		const session = this.session(language);
		if (session.active)
			throw new ContainerError(
				'RESOURCE_LIMIT',
				`${language} already has an active runtime job`
			);
		const source = this.inputs(language, code, options);
		const controller = new AbortController();
		signal = AbortSignal.any([signal, controller.signal]);
		let finish!: () => void;
		const finished = new Promise<void>((resolve) => {
			finish = resolve;
		});
		const warm = session.warm;
		if (warm) warm.claimed = true;
		const job: Job = {
			id: String(++this.#nextJob),
			language,
			method,
			code: source.code,
			log,
			args: [...args],
			options: source.options,
			signal,
			controller,
			finished,
			warm: warm?.promise,
			progress,
			requestId
		};
		session.active = job;
		// Hosts queue input for a run only after its preparation. Anything that is still
		// here arrived after the previous program ended.
		if (method !== 'run') this.discardInput(session);
		this.#jobs.set(job.id, job);
		try {
			const process = await this.#container!.spawn(COMMAND, [job.id], {
				cwd: this.directory(language),
				env: options.env,
				signal
			});
			job.process = process;
			if (signal.aborted) {
				await process.terminate();
				signal.throwIfAborted();
			}
			const drain = async (stream: ReadableStream<Uint8Array>) => {
				const reader = stream.getReader(),
					text = new TextDecoder();
				try {
					for (;;) {
						const { value, done } = await reader.read();
						if (done) break;
						const data = text.decode(value, { stream: true });
						if (data) this.settings.emit({ language, name: 'output', data, requestId });
					}
					const tail = text.decode();
					if (tail)
						this.settings.emit({ language, name: 'output', data: tail, requestId });
				} finally {
					reader.releaseLock();
				}
			};
			const [result] = await Promise.all([
				process.exited,
				drain(process.stdout),
				drain(process.stderr)
			]);
			if (signal.aborted)
				throw signal.reason ?? new DOMException('Runtime cancelled', 'AbortError');
			if (job.error) throw job.error;
			if (result.reason !== 'exited') throw new Error(`Runtime ended with ${result.reason}`);
			return method === 'load' ? undefined : (job.result ?? result.code === 0);
		} catch (error) {
			signal.throwIfAborted();
			throw error;
		} finally {
			if (session.active === job) session.active = undefined;
			if (method === 'run') this.discardInput(session);
			this.#jobs.delete(job.id);
			if (session.failed) void this.retireSession(language, session).catch(() => {});
			finish();
		}
	}
	/**
	 * Speculatively load a language runtime, as the core playground prewarmer does.
	 * A job for the language claims an in-flight warm-up instead of racing it, and
	 * cancelling the request then no longer aborts it. An unclaimed warm-up that is
	 * cancelled or fails retires its session, so a run starts from a fresh sandbox.
	 */
	async prewarm(language: string, signal: AbortSignal): Promise<boolean> {
		signal.throwIfAborted();
		let session: Session;
		try {
			session = this.session(language);
		} catch (error) {
			if (error instanceof ContainerError && error.code === 'RESOURCE_LIMIT') return false;
			throw error;
		}
		if (session.active || session.pins || session.debugging) return false;
		if (session.loaded) return true;
		const warm = (session.warm ??= this.warm(language, session));
		const abort = () => {
			if (!warm.claimed) warm.controller.abort(signal.reason);
		};
		signal.addEventListener('abort', abort, { once: true });
		try {
			await warm.promise;
			return !signal.aborted;
		} catch {
			return false;
		} finally {
			signal.removeEventListener('abort', abort);
		}
	}
	private warm(language: string, session: Session): Warm {
		const controller = new AbortController();
		const warm: Warm = {
			controller,
			claimed: false,
			promise: (async () => {
				const sandbox = await session.sandbox;
				controller.signal.throwIfAborted();
				await sandbox.load('', false, [], {
					signal: controller.signal
				} as SandboxExecutionOptions);
				controller.signal.throwIfAborted();
				session.loaded = true;
			})()
		};
		void warm.promise
			.then(
				() => {
					if (session.warm === warm) session.warm = undefined;
				},
				async () => {
					if (session.warm === warm) session.warm = undefined;
					// A cancelled load can leave its sandbox mid-initialization.
					if (warm.claimed || session.active || this.#sessions.get(language) !== session)
						return;
					await this.retireSession(language, session);
				}
			)
			.catch(() => {});
		return warm;
	}
	private discardInput(session: Session) {
		session.pendingInput.length = 0;
		session.pendingBytes = 0;
		session.pendingEof = false;
	}
	private async flushInput(session: Session, sandbox: EngineSandbox) {
		if (!session.active?.readyForInput) return;
		for (const value of session.pendingInput.splice(0)) sandbox.write?.(value);
		session.pendingBytes = 0;
		if (session.pendingEof) {
			session.pendingEof = false;
			sandbox.eof();
		}
	}
	async write(language: string, value: string) {
		if (typeof value !== 'string') throw new TypeError('Runtime input must be text');
		const session = this.session(language);
		if (session.pendingEof) throw new Error('Runtime input is closed');
		const size = encoder.encode(value).byteLength;
		if (session.pendingBytes + size > 8 * 1024 * 1024)
			throw new Error('Pending runtime input exceeds the container limit');
		session.pendingInput.push(value);
		session.pendingBytes += size;
		if (session.active?.readyForInput) await this.flushInput(session, await session.sandbox);
	}
	async eof(language: string) {
		const session = this.session(language);
		session.pendingEof = true;
		if (session.active?.readyForInput) await this.flushInput(session, await session.sandbox);
	}
	async stop(language: string) {
		const session = this.#sessions.get(language);
		if (!session) return;
		session.debugging = false;
		this.discardInput(session);
		const job = session.active;
		if (job) {
			job.controller.abort(new DOMException('Runtime cancelled', 'AbortError'));
			// Admission may not have returned a process handle yet. Its signal owns
			// cleanup, and Stop completes only after this exact job releases ownership.
			await job.finished;
			return;
		}
		if (session.warm && !session.warm.claimed)
			session.warm.controller.abort(new DOMException('Runtime cancelled', 'AbortError'));
		session.loaded = false;
		await session.sandbox
			.then((sandbox) => {
				if (this.#sessions.get(language) === session && !session.active)
					return sandbox.terminate();
			})
			.catch(() => {});
	}
	async clear(language: string) {
		const session = this.#sessions.get(language);
		if (!session) return;
		session.pins++;
		try {
			await session.warm?.promise.catch(() => {});
			if (this.#sessions.get(language) === session) await (await session.sandbox).clear();
		} finally {
			session.loaded = false;
			session.debugging = false;
			session.pins--;
		}
	}
	async restart(language: string) {
		const session = this.#sessions.get(language);
		await this.stop(language);
		if (session && !session.active) await this.retireSession(language, session);
	}
	async debug(language: string, method: string, args: unknown[]) {
		const allowed = new Set([
			'debugCommand',
			'debugPause',
			'setBreakpoints',
			'setSourceBreakpoints',
			'debugEvaluate',
			'debugEvaluateValue',
			'debugSetSteppingOptions',
			'debugVariables',
			'debugScopes',
			'debugFrameScopes',
			'debugFrameName',
			'debugReadMemory',
			'debugWriteMemory',
			'debugDataBreakpointInfo',
			'debugSetDataBreakpoints'
		]);
		if (!allowed.has(method)) throw new TypeError('Unknown debugger method');
		const specifications =
			method === 'setSourceBreakpoints'
				? normalizeDebugSourceBreakpoints(args[0] as DebugSourceBreakpoint[])
				: undefined;
		const sourcePath = specifications ? args[1] : undefined;
		if (sourcePath !== undefined && typeof sourcePath !== 'string')
			throw new TypeError('Invalid debugger source path');
		const session = this.session(language);
		session.pins++;
		try {
			const sandbox = await session.sandbox;
			const handler = sandbox[method];
			if (
				specifications &&
				typeof handler !== 'function' &&
				typeof sandbox.setBreakpoints === 'function'
			) {
				assertDebugBreakpointSupport(specifications, {});
				return await sandbox.setBreakpoints(
					specifications
						.filter((value) => value.enabled !== false)
						.map((value) => value.line),
					sourcePath
				);
			}
			if (typeof handler !== 'function')
				throw new Error(`The ${language} runtime does not support ${method}`);
			return await handler.apply(
				sandbox,
				specifications ? [specifications, sourcePath] : args
			);
		} finally {
			session.pins--;
		}
	}
	inspect() {
		return [...this.#jobs.values()].map((job) => ({
			language: job.language,
			pid: job.process?.pid,
			phase: job.method,
			filesystem: this.filesystemProfile
		}));
	}
	async dispose() {
		if (this.#disposed) return;
		this.#disposed = true;
		await Promise.allSettled(
			[...this.#sessions].map(async ([language, session]) => {
				const stopping = session.active ? this.stop(language) : Promise.resolve();
				// Disposing the binding can release a sandbox load that job cleanup awaits.
				await Promise.all([stopping, this.retireSession(language, session)]);
			})
		);
		await Promise.allSettled(this.#retiring);
		this.#runtimeAssetCache.dispose();
		this.#source = undefined;
		this.#sessions.clear();
		this.#jobs.clear();
		this.#workspaceReads.clear();
	}
}

export { ContainerRuntimeAdapter as WebsiteRuntimeAdapter };
