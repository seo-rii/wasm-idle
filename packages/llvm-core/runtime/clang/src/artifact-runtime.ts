import { compileArtifactModule } from './artifact-module.js';
import Runtime from './incremental-runtime.js';
import { clangWorkspaceBuildSources } from '../../core/src/clang-profile.js';
import { createDwarfDebugDescriptor } from './dwarf.js';
import {
	normalizeDwarfWorkspacePath,
	normalizeWorkspacePath,
	resolveBuildArtifactNames
} from './workspace.js';
import {
	resolveDebugMode,
	type BrowserClangArtifact,
	type BrowserClangDebugMode,
	type BrowserClangRuntimeRunOptions
} from './types.js';
import type { ClangSourceLanguage } from './runtime.js';
import { resolveWasmMemoryLimit } from './memory-limit.js';

const buildRoot = '__wasm_idle_build';
interface LinkedArtifact {
	key: string;
	bytes: Uint8Array<ArrayBuffer>;
	module?: WebAssembly.Module;
}

/**
 * Public build orchestration. The legacy runtime continues to own compiler invocation,
 * verified assets, sysroots and tracing; this layer owns immutable linked artifacts.
 * It deliberately does not reuse mutable Clang instances or modify WebAssembly globals.
 */
export default class ArtifactRuntime extends Runtime {
	protected override objectCacheEnabled = false;
	/** Auto caches C++ units in multi-file builds; C needs explicit opt-in. */
	cacheTranslationUnits: boolean | 'auto' = 'auto';
	/** Compatibility escape hatch for callers that intentionally consume dynamic exports. */
	exportDynamic = false;
	private minimalLink = false;
	private memoryLimit?: number;
	private linked?: LinkedArtifact;

	private invalidateArtifact() {
		this.linked = undefined;
		this.lastBuildKey = '';
		this.wasm = undefined;
	}

	override async compile(options: any) {
		this.invalidateArtifact();
		return super.compile(options);
	}

	override async link(
		obj: string | readonly string[],
		wasm: string,
		debugModeOrLegacyDebug: BrowserClangDebugMode | boolean = 'none',
		language: ClangSourceLanguage = 'CPP'
	) {
		this.invalidateArtifact();
		const mode =
			typeof debugModeOrLegacyDebug === 'boolean'
				? resolveDebugMode({ debug: debugModeOrLegacyDebug })
				: resolveDebugMode({ debugMode: debugModeOrLegacyDebug });
		const previous = this.minimalLink;
		this.minimalLink = mode === 'none' && !this.exportDynamic;
		try {
			return await super.link(obj, wasm, mode, language);
		} finally {
			this.minimalLink = previous;
		}
	}

	override async run(module: WebAssembly.Module, out: boolean, ...args: string[]) {
		// link() owns this scope; never filter user argv, compiler flags, or debug links.
		if (this.minimalLink && args[0] === 'wasm-ld') {
			args = args.filter((argument) => argument !== '--export-dynamic');
		}
		if (this.memoryLimit !== undefined && args[0] === 'wasm-ld') {
			args = [...args, `--max-memory=${this.memoryLimit}`];
		}
		return super.run(module, out, ...args);
	}

	private async buildBytes(
		code: string,
		options: BrowserClangRuntimeRunOptions
	): Promise<LinkedArtifact> {
		try {
			return await this.buildLinkedBytes(code, options);
		} catch (error) {
			// Validation can fail before the rebuild starts. Never leave an old executable published.
			this.invalidateArtifact();
			throw error;
		}
	}

	private async buildLinkedBytes(
		code: string,
		options: BrowserClangRuntimeRunOptions
	): Promise<LinkedArtifact> {
		const {
			language = 'CPP',
			fileName,
			activePath,
			workspaceFiles = [],
			args = [],
			compileArgs = args,
			cppVersion,
			cVersion,
			breakpoints = [],
			pauseOnEntry = false,
			debugBuffer,
			interruptBuffer,
			watchBuffer,
			watchResultBuffer,
			precompiledHeader
		} = options;
		const debugMode = resolveDebugMode(options);
		const memoryLimit = resolveWasmMemoryLimit(options.maxWasmMemoryBytes);
		const normalize =
			debugMode === 'lldb' ? normalizeDwarfWorkspacePath : normalizeWorkspacePath;
		const files = workspaceFiles.map((file) => ({ ...file, path: normalize(file.path) }));
		const { input, wasm } = resolveBuildArtifactNames(
			language,
			normalize(activePath || '') || normalize(fileName || '') || undefined
		);
		const byPath = new Map<string, { path: string; content: string }>();
		for (const file of [...files, { path: input, content: code }]) {
			if (!file.path) continue;
			if (file.path === buildRoot || file.path.startsWith(`${buildRoot}/`)) {
				throw new Error(
					`Workspace path uses reserved build namespace ${JSON.stringify(buildRoot)}`
				);
			}
			byPath.set(file.path, file);
		}
		const snapshot = [...byPath.values()].sort((a, b) =>
			a.path < b.path ? -1 : a.path > b.path ? 1 : 0
		);
		this.guestFiles = snapshot;
		const { units, cOnly } = clangWorkspaceBuildSources(snapshot, input, language, compileArgs);
		if (debugMode === 'trace' && units.length > 1) {
			throw new Error('Trace debug mode does not support multiple C/C++ translation units');
		}
		this.beginTrace(debugMode === 'trace');
		this.debugBreakpoints = new Set(debugMode === 'trace' ? breakpoints : []);
		this.debugPauseOnEntry = debugMode === 'trace' && pauseOnEntry;
		this.debugCommands = debugMode === 'trace' ? options.debugCommands : undefined;
		this.debugBuffer = debugBuffer;
		this.debugInterruptBuffer = interruptBuffer;
		this.debugWatchBuffer = watchBuffer;
		this.debugWatchResultBuffer = watchResultBuffer;
		// The snapshot includes the active source at its resolved input path.
		const key = JSON.stringify({
			input,
			wasm,
			language,
			compileArgs,
			workspaceFiles: snapshot,
			cppVersion,
			cVersion,
			debugMode,
			memoryLimit,
			exportDynamic: this.exportDynamic
		});
		if (this.linked?.key === key) {
			this.lastArtifactPath = wasm;
			this.trace(`reuse ${wasm}`);
			return this.linked;
		}
		// Invalidate before any operation that can fail; a previous program must not survive a failed rebuild.
		this.invalidateArtifact();
		this.precompiledHeaderPlan = undefined;
		this.usedPrecompiledHeader = false;
		void this.getModule(this.assetUrls.lld).catch(() => undefined);
		const common = {
			compileArgs,
			cppVersion,
			cVersion,
			debugMode,
			precompiledHeader,
			persistentCache: options.persistentCache,
			onBufferedOutput: options.onBufferedOutput
		};
		const objects: string[] = [];
		await this.ready;
		// Each build supplies a complete workspace snapshot. In particular, deleting
		// an optional header must change __has_include on the next preprocessing pass.
		for (const [path, previous] of this.mountedWorkspace) {
			if (byPath.has(path)) continue;
			if (previous) this.memfs.setFile(path, previous);
			else this.memfs.removeFile(path);
			this.mountedWorkspace.delete(path);
		}
		for (const { path } of snapshot) {
			if (!this.mountedWorkspace.has(path)) {
				this.mountedWorkspace.set(
					path,
					this.memfs.hasFile(path)
						? Uint8Array.from(this.memfs.getFileContents(path))
						: undefined
				);
			}
		}
		this.memfs.addDirectory(buildRoot);
		this.memfs.addDirectory(`${buildRoot}/objects`);
		const output = `${buildRoot}/${wasm}`;
		if (units.length === 1) {
			const obj = `${buildRoot}/objects/0000.o`;
			await this.compile({
				...common,
				input,
				code,
				obj,
				language: units[0].language,
				workspaceFiles: files
			});
			objects.push(obj);
		} else {
			this.addWorkspaceFiles(snapshot);
			// Single-file edit-on-every-run workloads pay no extra preprocessing pass.
			// PCH, debugging, transformations and unknown arguments retain the base path.
			const previous = this.objectCacheEnabled;
			try {
				for (const [index, unit] of units.entries()) {
					// The pinned browser corpus showed a preprocessing penalty for tiny C units.
					this.objectCacheEnabled =
						debugMode === 'none' &&
						(this.cacheTranslationUnits === true ||
							(this.cacheTranslationUnits === 'auto' && unit.language === 'CPP'));
					const object = `${buildRoot}/objects/${index.toString().padStart(4, '0')}.o`;
					await this.compile({
						...common,
						input: unit.path,
						code: unit.content,
						obj: object,
						language: unit.language,
						workspaceFiles: [],
						sourceAlreadyMounted: true
					});
					objects.push(object);
				}
			} finally {
				this.objectCacheEnabled = previous;
			}
		}
		// Clear the previous output so close-time/link failures cannot expose stale bytes.
		this.memfs.addFile(output, new Uint8Array(0));
		const previousLimit = this.memoryLimit;
		this.memoryLimit = memoryLimit;
		try {
			await this.link(objects, output, debugMode, cOnly ? 'C' : 'CPP');
		} finally {
			this.memoryLimit = previousLimit;
		}
		const bytes = Uint8Array.from(this.memfs.getFileContents(output));
		if (!bytes.length) throw new Error(`Linker produced an empty artifact: ${wasm}`);
		this.lastArtifactPath = wasm;
		this.lastBuildKey = key;
		return (this.linked = { key, bytes });
	}

	override async compileLink(code: string, options: BrowserClangRuntimeRunOptions = {}) {
		return this.compileLinkedModule(await this.buildBytes(code, options));
	}

	private async compileLinkedModule(linked: LinkedArtifact) {
		try {
			if (!linked.module) {
				linked.module = await this.hostLogAsync(
					`Compiling ${this.lastArtifactPath}`,
					compileArtifactModule(linked.bytes)
				);
			}
			this.wasm = linked.module;
			return linked.module;
		} catch (error) {
			this.invalidateArtifact();
			throw error;
		}
	}

	override async compileArtifact(
		code: string,
		options: BrowserClangRuntimeRunOptions = {}
	): Promise<BrowserClangArtifact> {
		// WAMR consumes linked bytes, not a browser-compiled Module. Normal/trace callers retain
		// the existing ready-to-execute Module contract and can reuse its compilation.
		const linked = await this.buildBytes(code, options);
		const debugMode = resolveDebugMode(options);
		let wasm: WebAssembly.Module | undefined;
		if (debugMode !== 'lldb' && !options.bytesOnly) {
			// BrowserClangRuntime is public. Preserve dispatch for custom compileLink overrides.
			wasm =
				this.compileLink === ArtifactRuntime.prototype.compileLink
					? await this.compileLinkedModule(linked)
					: await this.compileLink(code, options);
		}
		const bytes = Uint8Array.from(linked.bytes);
		const language = options.language || 'CPP';
		return {
			bytes,
			...(wasm ? { wasm } : {}),
			target: 'wasm32-wasi',
			format: 'wasi-core-wasm',
			fileName: this.lastArtifactPath,
			language,
			...(debugMode === 'trace'
				? {
						debugMetadata: {
							variableMetadata: this.debugVariableMetadata,
							globalVariableMetadata: this.debugGlobalMetadata,
							functionMetadata: this.debugFunctionMetadata
						}
					}
				: {}),
			...(debugMode === 'lldb'
				? {
						debug: await createDwarfDebugDescriptor(
							{
								code,
								language,
								fileName: options.fileName,
								activePath: options.activePath,
								workspaceFiles: options.workspaceFiles,
								compileArgs: options.compileArgs ?? options.args,
								cppVersion: options.cppVersion,
								cVersion: options.cVersion,
								debugMode
							},
							bytes,
							this.compilerConfig?.provenance
						)
					}
				: {})
		};
	}
}
