import { selectStdinTransport } from './language-registry';
import { createDebugSessionController } from '@wasm-idle/debug/controller';
import { normalizeWorkspaceFilePath, workspaceFilePath } from './workspacePath';
import { createProjectBreakpointSelection, workspaceDebugPath } from './workspaceBreakpoints';
import layoutSource from './+layout.svelte?raw';
import clientHook from '../hooks.client.ts?raw';
import pageSource from './+page.svelte?raw';
import { createApplicationRuntimeAssets } from '$lib/playground/applicationAssets';
import { emptyProjectDirectories } from '$lib/container/workspace';
import { mergeContainerWorkspace, sameWorkspaceFiles } from '$lib/playground/container/workspace';
import type { WorkspaceFile } from './workspaceCodec';
import { runInNewContext } from 'node:vm';
import { stripTypeScriptTypes } from 'node:module';
import { normalizeWorkspaceTabs, serializeStoredWorkspace } from './workspaceSnapshot';
import { compile, parse } from 'svelte/compiler';
import { SvelteSet } from 'svelte/reactivity';
import { describe, expect, it, vi } from 'vitest';
import { createExecutionPreflightGate } from './executionPreflight';
import {
	captureWorkspaceImportDestination,
	WorkspaceImportCancelled
} from './workspaceImportDestination';
import { createWorkspaceStorage } from './workspaceStorage';
import {
	argsHelpLanguages,
	compilerDiagnosticLanguages,
	editorLanguages,
	editorOnlyLanguages,
	languageLabels,
	normalizeRequestedLanguage,
	playgroundLanguages,
	type PlaygroundLanguage
} from './language-registry';

const source = pageSource.replaceAll('\r\n', '\n');

it('keeps literal POSIX debug filenames distinct from nested project paths', () => {
	const literal = { path: 'names\\entry.cpp' };
	const nested = { path: 'names/entry.cpp' };
	const source = '/workspace/' + literal.path;
	expect(workspaceDebugPath(source, [nested, literal])).toBe(literal.path);
	expect(workspaceDebugPath('/workspace/' + nested.path, [literal, nested])).toBe(nested.path);
	expect(workspaceDebugPath(source, [nested])).toBe(nested.path);
	expect(workspaceDebugPath('/external/file.cpp', [literal, nested])).toBeUndefined();
});

it('moves an edited breakpoint and keeps an occupied destination intact', async () => {
	const debug = createDebugSessionController({ sourcePath: '/workspace/main.py' });
	await debug.setStructuredBreakpoints([
		{ line: 3, enabled: false, condition: 'n > 1' },
		{ line: 8 }
	]);
	const state = {
		debug,
		language: 'PYTHON',
		currentWorkspaceStorageKey: 'demo',
		editingBreakpoint: null,
		breakpointEditOpen: false,
		breakpointLine: 1,
		breakpointEnabled: true,
		breakpointCondition: '',
		breakpointHitCondition: '',
		breakpointLogMessage: '',
		debugInteractionError: ''
	};
	const start = source.indexOf('function editDebugBreakpoint(');
	const end = source.indexOf('let memoryReference', start);
	const ops = runInNewContext(
		stripTypeScriptTypes(source.slice(start, end)) +
			'\n({ editDebugBreakpoint, saveDebugBreakpoint })',
		state
	);
	ops.editDebugBreakpoint(3);
	state.breakpointLine = 8;
	await ops.saveDebugBreakpoint();
	expect(state.debugInteractionError).toContain('already');
	expect(debug.structuredBreakpoints.map((spec) => spec.line)).toEqual([3, 8]);
	state.breakpointLine = 4;
	await ops.saveDebugBreakpoint();
	expect([...debug.structuredBreakpoints].sort((left, right) => left.line - right.line)).toEqual([
		{ line: 4, enabled: false, condition: 'n > 1' },
		{ line: 8 }
	]);
	ops.editDebugBreakpoint(4);
	// Two gutter clicks enable the disabled breakpoint and then remove it while the form is open.
	debug.setBreakpoints([4, 8], { preserveDisabled: true });
	debug.setBreakpoints([8], { preserveDisabled: true });
	state.breakpointLine = 8;
	await ops.saveDebugBreakpoint();
	expect(debug.structuredBreakpoints).toEqual([{ line: 8 }]);
	expect(state.debugInteractionError).toContain('removed');

	ops.editDebugBreakpoint(6);
	debug.setSourcePath('/workspace/helper.py');
	await ops.saveDebugBreakpoint();
	expect(state.debugInteractionError).toContain('current file');
	expect(debug.structuredBreakpoints).toEqual([]);
	debug.setSourcePath('/workspace/main.py');
	state.currentWorkspaceStorageKey = 'other-project';
	await ops.saveDebugBreakpoint();
	expect(state.debugInteractionError).toContain('current file');
	state.currentWorkspaceStorageKey = 'demo';
	await ops.saveDebugBreakpoint();
	expect(debug.structuredBreakpoints.map((entry) => entry.line)).toEqual([8, 6]);
});

it('moves structured breakpoints on rename and clears them on deletion and filename reuse', async () => {
	const debug = createDebugSessionController({ sourcePath: '/workspace/main.py' });
	const specs = [
		{ line: 2, condition: 'x > 0', hitCondition: '3' },
		{ line: 5, enabled: false, logMessage: 'x={x}' }
	];
	await debug.setStructuredBreakpoints(specs);
	await debug.setStructuredBreakpoints([{ line: 3 }], '/workspace/other.py');
	const main = { path: 'main.py', content: 'original' };
	const other = { path: 'other.py', content: 'other' };
	const state = {
		activeFile: main,
		activePath: main.path,
		openTabs: [main.path, other.path],
		files: [main, other],
		runningMode: null,
		editorComponent: { prepareFileRename: vi.fn() },
		debug,
		prompt: () => 'renamed.py',
		confirm: () => true,
		basename: (path: string) => path,
		selectFile: vi.fn(),
		normalizeWorkspaceFilePath,
		workspaceFilePath,
		reservedProjectDirectories: new Set<string>(),
		saveStatus: ''
	};
	const action = (name: string, following: string) => {
		const start = source.indexOf('function ' + name + '()');
		const end = source.indexOf('function ' + following + '(', start);
		const fn = runInNewContext(
			stripTypeScriptTypes(source.slice(start, end)) + '\n' + name,
			state
		);
		fn();
	};
	action('renameActiveFile', 'duplicateActiveFile');
	expect(state.editorComponent.prepareFileRename).toHaveBeenCalledWith('main.py', 'renamed.py');
	debug.setSourcePath('/workspace/' + state.activePath);
	expect(debug.structuredBreakpoints).toEqual(specs);
	expect(debug.effectiveBreakpoints).toEqual([2]);
	debug.setSourcePath('/workspace/main.py');
	expect(debug.structuredBreakpoints).toEqual([]);
	debug.setSourcePath('/workspace/renamed.py');
	action('deleteActiveFile', 'closeTab');
	expect(debug.structuredBreakpoints).toEqual([]);
	debug.setSourcePath('/workspace/other.py');
	expect(debug.breakpoints).toEqual([3]);
});

it('restores enabled and disabled breakpoints only for the selected workspace and language', async () => {
	const path = '/workspace/shared.h';
	const debug = createDebugSessionController({ sourcePath: path });
	const select = createProjectBreakpointSelection(debug);
	const disabled = [{ line: 2, enabled: false, logMessage: 'n={n}' }];
	const conditional = [{ line: 4, hitCondition: '2', condition: 'ready' }];
	select('original:C');
	await debug.setStructuredBreakpoints(disabled);
	await debug.setStructuredBreakpoints(conditional, '/workspace/other.h');
	select('original:CPP');
	expect(debug.structuredBreakpoints).toEqual([]);
	debug.setBreakpoints([3]);
	select('copy:CPP');
	expect(debug.structuredBreakpoints).toEqual([]);
	select('original:C');
	expect(debug.structuredBreakpoints).toEqual(disabled);
	expect(debug.effectiveBreakpoints).toEqual([]);
	expect(debug.sourceBreakpoints).toContainEqual({
		sourcePath: '/workspace/other.h',
		lines: [4],
		breakpoints: conditional
	});
	select('original:CPP');
	expect(debug.structuredBreakpoints).toEqual([{ line: 3 }]);
	await debug.setStructuredBreakpoints([], path);
	select('original:C');
	expect(debug.structuredBreakpoints).toEqual(disabled);
	select('original:CPP');
	expect(debug.structuredBreakpoints).toEqual([]);
});

const applicationRuntimeAssets = createApplicationRuntimeAssets('/wasm-idle');

const expectEditorLanguage = (language: PlaygroundLanguage, editorLanguage: string) => {
	expect(editorLanguages[language]).toBe(editorLanguage);
};

const expectPlaygroundLanguage = (language: PlaygroundLanguage) => {
	expect(playgroundLanguages).toContain(language);
	expect(languageLabels[language]).toBeTruthy();
};

describe('workspace ZIP export status', () => {
	const handler = source.slice(
		source.indexOf('async function downloadZip('),
		source.indexOf('async function extractImportedZip(')
	);

	it.each(['switch workspace', 'retry'])(
		'keeps a delayed ZIP error with its request after %s',
		async (action) => {
			const previous = Promise.withResolvers<never>();
			const state = {
				editorWorkspaceKey: 'original',
				zipExportRequest: 0,
				saveStatus: 'Ready',
				files: [],
				Blob,
				Error,
				downloadBlob: vi.fn(),
				runWorkspaceArchive: vi
					.fn()
					.mockReturnValueOnce(previous.promise)
					.mockResolvedValue({ type: 'created', archive: new ArrayBuffer(0) })
			};
			const download = runInNewContext(
				stripTypeScriptTypes(handler) + '\ndownloadZip',
				state
			);
			const pending = download();
			if (action === 'retry') await download();
			else {
				state.editorWorkspaceKey = 'new';
				state.saveStatus = 'Workspace restored';
			}
			previous.reject(new Error('Earlier export failed'));
			await pending;
			expect(state.saveStatus).toBe(
				action === 'retry' ? 'ZIP downloaded' : 'Workspace restored'
			);
		}
	);
});

describe('active editor workspace publication', () => {
	const publish = source.indexOf('void publishContainerWorkspace(selectedLanguage, values)');
	const effect = source.slice(
		source.lastIndexOf('\n\t$effect(', publish),
		source.indexOf('\n\t});', publish) + '\n\t});'.length
	);

	it.each(['before dispatch', 'during sync', 'current'] as const)(
		'keeps publication errors with their workspace owner (%s)',
		async (switchAt) => {
			const pending = Promise.withResolvers<void>();
			const publishContainerWorkspace = vi.fn(() => pending.promise);
			const context = {
				browser: true,
				workspaceInitialized: true,
				playground: {},
				language: 'CPP',
				files: [{ path: 'main.cpp', content: 'original editor' }],
				runningMode: null,
				saveStatus: '2 files imported',
				publishContainerWorkspace,
				Error,
				$effect: (callback: () => void) => callback(),
				setTimeout: vi.fn((_callback: () => void, _delay: number) => 1),
				clearTimeout: vi.fn()
			};
			runInNewContext(effect, context);
			if (switchAt === 'before dispatch') context.playground = {};
			const [dispatch] = context.setTimeout.mock.calls[0];
			dispatch();
			if (switchAt === 'before dispatch') {
				expect(publishContainerWorkspace).not.toHaveBeenCalled();
			} else {
				expect(publishContainerWorkspace).toHaveBeenCalledExactlyOnceWith(
					'CPP',
					context.files
				);
				if (switchAt === 'during sync') context.playground = {};
				pending.reject(new Error('write failed'));
				await pending.promise.catch(() => {});
			}
			expect(context.saveStatus).toBe(
				switchAt === 'current' ? 'Workspace sync failed: write failed' : '2 files imported'
			);
		}
	);
});

describe('shared workspace refresh scheduling', () => {
	const refreshStart = source.indexOf('async function refreshContainerWorkspace(');
	const refreshSource = source.slice(
		refreshStart,
		source.indexOf('\n\tfunction sharedFileProject(', refreshStart)
	);
	function fixture() {
		const baseline: WorkspaceFile[] = [{ path: 'main.c', content: 'int main(){}' }];
		const remote = [...baseline, { path: 'during-run.txt', content: 'created by guest\n' }];
		const binding = {
			listWorkspaceFiles: vi.fn(async () => [
				{ path: 'C/during-run.txt', type: 'file', size: 17 }
			]),
			publishedWorkspace: (_language: string) => baseline,
			readWorkspace: vi.fn(async (_language: string) => remote),
			acceptWorkspace: vi.fn((_language: string, _files: WorkspaceFile[]) => {}),
			async reconcileWorkspace(
				selectedLanguage: string,
				reconcile: (baseline: WorkspaceFile[], remote: WorkspaceFile[]) => boolean
			): Promise<boolean> {
				const remote = await this.readWorkspace(selectedLanguage);
				if (reconcile(this.publishedWorkspace(selectedLanguage), remote))
					this.acceptWorkspace(selectedLanguage, remote);
				return true;
			}
		};
		const context = {
			browser: true,
			workspaceInitialized: true,
			runningMode: 'run' as string | null,
			containerRefresh: undefined as Promise<void> | undefined,
			containerRefreshPending: false,
			containerRefreshForcePending: false,
			containerEditorRefreshDeferred: false,
			sharedWorkspaceFiles: [] as Array<{ path: string }>,
			savedDirectories: [] as string[],
			emptyProjectDirectories,
			playground: binding,
			language: 'C',
			files: [...baseline],
			activePath: 'main.c',
			openTabs: ['main.c'],
			activeFile: baseline[0],
			debug: { active: false },
			SvelteSet,
			containerWorkspaceConflicts: new SvelteSet<string>(),
			changedContainerProjects: new SvelteSet<string>(),
			containerChangeRevision: 0,
			containerReadRevision: 0,
			scheduleWorkspaceSave: vi.fn(),
			containerRescanPending: false,
			containerReady: false,
			playgroundLanguages: ['C', 'PYTHON'],
			languageWorkspaces: {
				PYTHON: {
					activePath: 'main.py',
					openTabs: ['main.py'],
					files: [{ path: 'main.py', content: 'example' }]
				}
			},
			createDefaultWorkspace: (project: string) => ({
				files: project === 'C' ? baseline : [{ path: 'main.py', content: 'example' }]
			}),
			sameWorkspaceFiles,
			normalizeWorkspaceTabs,
			saveStatus: '',
			editorFiles: (values: unknown) => values,
			mergeContainerWorkspace
		};
		const refresh = runInNewContext(
			`${stripTypeScriptTypes(refreshSource)}\nrefreshContainerWorkspace`,
			context
		) as (force?: boolean) => Promise<void>;
		return { context, binding, refresh };
	}
	function selectionFixture() {
		const values = fixture();
		const { context, refresh } = values;
		context.runningMode = null;
		const currentWorkspace = () => ({
			files: context.files,
			activePath: context.activePath,
			openTabs: context.openTabs
		});
		const activateWorkspace = vi.fn((workspace: ReturnType<typeof currentWorkspace>) => {
			context.files = workspace.files;
			context.activePath = workspace.activePath;
		});
		const selectionContext = Object.assign(context, {
			sharedWorkspaceOpening: false,
			sharedFileProject: () => ({ language: 'C', path: 'main.c' }),
			currentWorkspace,
			activateWorkspace,
			selectFile: vi.fn(),
			confirm: vi.fn(() => false),
			refreshContainerWorkspace: refresh
		});
		const start = source.indexOf('async function selectSharedWorkspaceFile(');
		const action = source
			.slice(start, source.indexOf('\n\tfunction activateWorkspace(', start))
			.replace('entry: ContainerWorkspaceEntry', 'entry');
		const select = runInNewContext(
			`${action}\nselectSharedWorkspaceFile`,
			selectionContext
		) as (entry: { path: string }) => Promise<void>;
		return { ...values, context: selectionContext, select };
	}

	it('keeps restored status and editor metadata when terminal bytes are unchanged', async () => {
		const { context, binding, refresh } = fixture();
		context.runningMode = null;
		context.saveStatus = 'Workspace backup restored';
		binding.readWorkspace.mockResolvedValueOnce([
			{ path: 'main.c', content: 'int main(){}', encoding: 'utf-8' }
		]);
		await refresh();
		expect(context.files).toEqual([{ path: 'main.c', content: 'int main(){}' }]);
		expect(context.saveStatus).toBe('Workspace backup restored');
		expect(binding.acceptWorkspace).toHaveBeenCalledOnce();
	});

	it('reconciles a changed inactive project through saves and retains its starter when only a sibling was created', async () => {
		const { context, binding, refresh } = fixture();
		context.runningMode = null;
		context.changedContainerProjects.add('PYTHON');
		binding.publishedWorkspace = (project: string) =>
			project === 'PYTHON' ? [] : context.files;
		binding.readWorkspace.mockImplementation(async (project) =>
			project === 'PYTHON'
				? [{ path: 'scratch.py', content: 'written by shell' }]
				: context.files
		);
		await refresh();
		expect(context.languageWorkspaces.PYTHON.files).toEqual([
			{ path: 'main.py', content: 'example' },
			{ path: 'scratch.py', content: 'written by shell' }
		]);
		expect(context.activePath).toBe('main.c');
	});

	it('retries a failed inactive read even when the project disappeared from the latest listing', async () => {
		const { context, binding, refresh } = fixture();
		context.runningMode = null;
		context.changedContainerProjects.add('PYTHON');
		context.containerChangeRevision = 8;
		const removed = context.languageWorkspaces.PYTHON.files;
		const active = context.files;
		binding.publishedWorkspace = (project) => (project === 'PYTHON' ? removed : active);
		vi.spyOn(binding, 'reconcileWorkspace')
			.mockResolvedValueOnce(false) // The inactive read was superseded by a queued publish.
			.mockResolvedValueOnce(true) // Active project completed on that pass.
			.mockRejectedValueOnce(new Error('interrupted read'));
		await expect(refresh()).rejects.toThrow('interrupted read');
		expect(context.containerReadRevision).toBe(0);
		expect(context.containerRefresh).toBeUndefined();
		expect(context.changedContainerProjects.has('PYTHON')).toBe(true);
		binding.readWorkspace.mockImplementation(async (project) =>
			project === 'PYTHON' ? [] : active
		);
		await refresh();
		expect(context.languageWorkspaces.PYTHON.files).toEqual([]);
		expect(context.containerReadRevision).toBe(8);
	});

	it('publishes guest-created file metadata during Run and replays editor reconciliation on Stop', async () => {
		const { context, binding, refresh } = fixture();
		await refresh();
		expect(context.sharedWorkspaceFiles).toEqual([
			{ path: 'C/during-run.txt', type: 'file', size: 17 }
		]);
		expect(binding.readWorkspace).not.toHaveBeenCalled();
		expect(context.files).toHaveLength(1);
		expect(context.containerEditorRefreshDeferred).toBe(true);

		let replay: () => void = () => {};
		const effect = source.match(
			/\$effect\(\(\) => \{\s*if \(!browser \|\| !workspaceInitialized \|\| runningMode \|\| !containerEditorRefreshDeferred\)[\s\S]*?\n\t\}\);/
		)?.[0];
		expect(effect).toBeTruthy();
		Object.assign(context, {
			untrack: (operation: () => unknown) => operation(),
			captureEffect: (operation: () => void) => {
				replay = operation;
			}
		});
		runInNewContext(effect!.replace('$effect(', 'captureEffect('), context);
		context.runningMode = null;
		replay();
		await context.containerRefresh;
		expect(binding.readWorkspace).toHaveBeenCalledExactlyOnceWith('C');
		expect(context.files.some((file) => file.path === 'during-run.txt')).toBe(true);
		expect(context.containerEditorRefreshDeferred).toBe(false);
	});

	it('defers a file snapshot if Run starts while that snapshot is in flight', async () => {
		const { context, binding, refresh } = fixture();
		context.runningMode = null;
		let resolve!: (files: Array<{ path: string; content: string }>) => void;
		binding.readWorkspace.mockImplementationOnce(
			() =>
				new Promise((value) => {
					resolve = value;
				})
		);
		const pending = refresh();
		await vi.waitFor(() => expect(binding.readWorkspace).toHaveBeenCalledOnce());
		context.runningMode = 'run';
		resolve([{ path: 'main.c', content: 'do not replace the running editor' }]);
		await pending;
		expect(context.files[0].content).toBe('int main(){}');
		expect(binding.acceptWorkspace).not.toHaveBeenCalled();
		expect(context.containerEditorRefreshDeferred).toBe(true);
	});

	it('does not mistake a queued editor publish for a terminal conflict', async () => {
		const { context, binding, refresh } = fixture();
		context.runningMode = null;
		let published = [{ path: 'main.c', content: 'base' }];
		binding.publishedWorkspace = () => published;
		context.files = [{ path: 'main.c', content: 'second edit' }];
		binding.readWorkspace.mockImplementationOnce(async () => {
			// The binding drains an earlier publish before reading the remote files.
			published = [{ path: 'main.c', content: 'first edit' }];
			return published;
		});
		await refresh();
		expect(context.files).toEqual([{ path: 'main.c', content: 'second edit' }]);
		expect(context.containerWorkspaceConflicts.size).toBe(0);
		expect(binding.acceptWorkspace).toHaveBeenCalledOnce();
	});

	it('retries a snapshot superseded by a publish and keeps explicit conflict confirmation', async () => {
		const { context, binding, refresh } = fixture();
		context.runningMode = null;
		context.files = [{ path: 'main.c', content: 'editor' }];
		binding.readWorkspace.mockResolvedValue([{ path: 'main.c', content: 'terminal' }]);
		const confirm = vi.fn(() => true);
		Object.assign(context, { confirm });
		const reconcile = vi.spyOn(binding, 'reconcileWorkspace').mockResolvedValueOnce(false);
		await refresh(true);
		await vi.waitFor(() => expect(reconcile).toHaveBeenCalledTimes(2));
		await context.containerRefresh;
		expect(confirm).toHaveBeenCalledOnce();
		expect(context.files).toEqual([{ path: 'main.c', content: 'terminal' }]);
		expect(context.containerWorkspaceConflicts.size).toBe(0);
		expect(binding.acceptWorkspace).toHaveBeenCalledOnce();
		expect(context.containerRefresh).toBeUndefined();
	});

	it('preserves all editor buffers and does not retry genuine terminal conflicts', async () => {
		const { context, binding, refresh } = fixture();
		context.runningMode = null;
		context.files = [
			{ path: 'main.c', content: 'editor' },
			{ path: 'notes.txt', content: 'unsaved notes' }
		];
		binding.readWorkspace.mockResolvedValue([{ path: 'main.c', content: 'terminal' }]);
		const confirm = vi.fn(() => false);
		Object.assign(context, { confirm });
		await refresh();
		expect(context.containerWorkspaceConflicts.has('C')).toBe(true);
		expect(context.files).toEqual([
			{ path: 'main.c', content: 'editor' },
			{ path: 'notes.txt', content: 'unsaved notes' }
		]);
		expect(binding.acceptWorkspace).not.toHaveBeenCalled();
		expect(binding.readWorkspace).toHaveBeenCalledOnce();
		expect(context.containerRefreshPending).toBe(false);
		expect(confirm).not.toHaveBeenCalled();
		await refresh(true);
		expect(confirm).toHaveBeenCalledOnce();
		expect(context.files[0].content).toBe('editor');
		expect(binding.acceptWorkspace).not.toHaveBeenCalled();
	});

	it('opens a shared file after retrying a superseded snapshot without dropping terminal files', async () => {
		const { context, binding, select } = selectionFixture();
		const reconcile = vi.spyOn(binding, 'reconcileWorkspace').mockResolvedValueOnce(false);
		await select({ path: 'C/main.c' });
		expect(reconcile).toHaveBeenCalledTimes(2);
		expect(context.files).toContainEqual({
			path: 'during-run.txt',
			content: 'created by guest\n'
		});
		expect(context.selectFile).toHaveBeenCalledExactlyOnceWith('main.c');
		expect(binding.acceptWorkspace).toHaveBeenCalledOnce();
		expect(context.sharedWorkspaceOpening).toBe(false);
	});

	it('keeps shared-file conflicts and unrelated editor buffers until replacement is accepted', async () => {
		const { context, binding, select } = selectionFixture();
		context.files = [
			{ path: 'main.c', content: 'editor' },
			{ path: 'notes.txt', content: 'unsaved notes' }
		];
		binding.readWorkspace.mockResolvedValue([{ path: 'main.c', content: 'terminal' }]);
		await select({ path: 'C/main.c' });
		expect(context.confirm).toHaveBeenCalledOnce();
		expect(context.files).toEqual([
			{ path: 'main.c', content: 'editor' },
			{ path: 'notes.txt', content: 'unsaved notes' }
		]);
		expect(context.activateWorkspace).not.toHaveBeenCalled();
		expect(binding.acceptWorkspace).not.toHaveBeenCalled();
		expect(context.sharedWorkspaceOpening).toBe(false);
		context.confirm.mockReturnValueOnce(true);
		await select({ path: 'C/main.c' });
		expect(context.files).toEqual([
			{ path: 'main.c', content: 'terminal' },
			{ path: 'notes.txt', content: 'unsaved notes' }
		]);
		expect(binding.acceptWorkspace).toHaveBeenCalledOnce();
	});

	it('leaves shared-file selection untouched when Run starts during its read', async () => {
		const { context, binding, select } = selectionFixture();
		binding.readWorkspace.mockImplementationOnce(async () => {
			context.runningMode = 'run';
			return [{ path: 'main.c', content: 'terminal' }];
		});
		await select({ path: 'C/main.c' });
		expect(context.files).toEqual([{ path: 'main.c', content: 'int main(){}' }]);
		expect(context.activateWorkspace).not.toHaveBeenCalled();
		expect(binding.acceptWorkspace).not.toHaveBeenCalled();
		expect(binding.readWorkspace).toHaveBeenCalledOnce();
		expect(context.sharedWorkspaceOpening).toBe(false);
	});

	function zipImportFixture() {
		const { context, binding, refresh } = fixture();
		context.runningMode = null;
		const entries = new Map([['source', 'last saved source']]);
		const withLock = vi.fn(async (_key: string, persist: () => boolean) => persist());
		const write = vi.fn((snapshot: string, key: string) => {
			entries.set(key, snapshot);
		});
		const workspaceStorage = createWorkspaceStorage(write, () => {}, {
			read: (key) => entries.get(key) ?? null,
			initialStorageIdentity: 'source',
			initialSnapshot: entries.get('source')!,
			withLock
		});
		const archive = [{ path: 'from-zip.c', content: 'zip contents' }];
		const terminalFile = { path: 'notes.py', content: 'created in the terminal' };
		binding.listWorkspaceFiles.mockResolvedValue([
			{ path: 'PYTHON/notes.py', type: 'file', size: 23 }
		]);
		binding.publishedWorkspace = (project) => (project === 'PYTHON' ? [] : context.files);
		binding.readWorkspace.mockImplementation(async (project) =>
			project === 'PYTHON' ? [terminalFile] : context.files
		);
		const app = Object.assign(context, {
			workspaceEditorInitialized: true,
			unrestoredWorkspace: null,
			currentWorkspaceStorageKey: 'source',
			pendingWorkspaceUrl: null,
			pendingBackupProjects: new Map(),
			workspaceStorage,
			refreshContainerWorkspace: refresh,
			captureWorkspaceImportDestination,
			WorkspaceImportCancelled,
			stageWorkspaceImport: async () => ({ kind: 'files', fromZip: true, files: archive }),
			extractImportedZip: vi.fn(),
			URL,
			location: { href: 'https://example.test/' },
			createSharedWorkspaceUrl: () => new URL('https://example.test/?workspace=copy'),
			workspaceStorageKey: () => 'copy',
			createDefaultLanguageWorkspaces: () => ({}),
			serializeStoredWorkspace,
			snapshot: (project: { files: WorkspaceFile[] }, workspaces: object) => ({
				...project,
				language: context.language,
				version: 6,
				workspaces
			}),
			applySnapshot: (project: { files: WorkspaceFile[] }) => {
				context.files = project.files;
			},
			page: { state: {} },
			replaceState: vi.fn(),
			selectFile: vi.fn()
		});
		Object.defineProperty(app, 'workspaceSaveKey', {
			get: () =>
				JSON.stringify({ files: app.files, python: app.languageWorkspaces.PYTHON.files })
		});
		const saves = source.slice(
			source.indexOf('async function saveWorkspace('),
			source.indexOf('async function saveWorkspaceCopy(')
		);
		const checkSaved = source.slice(
			source.indexOf('function isCurrentWorkspaceSaved('),
			source.indexOf('function warnUnsavedChanges(')
		);
		const imports = source.slice(
			source.indexOf('async function openImportedZipWorkspace('),
			source.indexOf('async function handleUpload(')
		);
		const upload = runInNewContext(
			`${stripTypeScriptTypes(saves + checkSaved + imports)}\n() => importFiles([])`,
			app
		) as () => Promise<void>;
		function rescan() {
			app.containerRescanPending = true;
			app.containerChangeRevision++;
			workspaceStorage.pending();
		}
		return { app, entries, archive, terminalFile, write, withLock, rescan, upload };
	}

	it('opens an empty ZIP as a separate editable project with no tabs', async () => {
		const { app, entries, archive, upload } = zipImportFixture();
		archive.length = 0;
		const original = app.files;
		await upload();
		expect(JSON.parse(entries.get('source')!).files).toEqual(original);
		expect(JSON.parse(entries.get('copy')!)).toMatchObject({
			version: 7,
			activePath: '',
			files: [],
			openTabs: []
		});
		expect(app.currentWorkspaceStorageKey).toBe('copy');
		expect(app.selectFile).not.toHaveBeenCalled();
		expect(app.saveStatus).toBe('Empty workspace imported');
	});

	it.each(['before', 'after'])(
		'opens a ZIP on the first import when a rescan arrives %s the locked write',
		async (timing) => {
			const { app, entries, archive, terminalFile, write, withLock, rescan, upload } =
				zipImportFixture();
			const original = app.files;
			withLock.mockImplementationOnce(async (_key, persist) => {
				if (timing === 'before') rescan();
				const saved = persist();
				if (timing === 'after') rescan();
				return saved;
			});
			await upload();
			expect(withLock).toHaveBeenCalledTimes(2);
			expect(JSON.parse(entries.get('source')!)).toMatchObject({
				files: original,
				python: expect.arrayContaining([terminalFile])
			});
			expect(write.mock.calls.at(-1)?.[1]).toBe('copy');
			expect(JSON.parse(entries.get('copy')!).files).toEqual(archive);
			expect(app.files).toEqual(archive);
			expect(app.replaceState).toHaveBeenCalledOnce();
		}
	);

	it.each(['quota', 'another tab', 'lock denied'])(
		'keeps the original workspace when a rescan is followed by %s',
		async (failure) => {
			const { app, entries, write, withLock, rescan, upload } = zipImportFixture();
			withLock.mockImplementationOnce(async (_key, persist) => {
				rescan();
				return persist();
			});
			withLock.mockImplementationOnce(async (_key, persist) => {
				if (failure === 'lock denied') throw new Error('Lock denied');
				if (failure === 'another tab') entries.set('source', 'remote edits');
				else
					write.mockImplementationOnce(() => {
						throw new Error('Quota exceeded');
					});
				return persist();
			});
			await expect(upload()).rejects.toThrow('Save the current workspace');
			expect(withLock).toHaveBeenCalledTimes(2);
			expect(app.workspaceStorage.getState().phase).toBe(
				failure === 'another tab' ? 'conflict' : 'error'
			);
			expect([...entries.values()]).toEqual([
				failure === 'another tab' ? 'remote edits' : 'last saved source'
			]);
			expect(app.replaceState).not.toHaveBeenCalled();
		}
	);

	it('preserves another tab’s update between the successful write and ZIP publication', async () => {
		const { app, entries, withLock, upload } = zipImportFixture();
		withLock.mockImplementationOnce(async (_key, persist) => {
			const saved = persist();
			entries.set('source', 'remote edits');
			return saved;
		});
		await expect(upload()).rejects.toThrow('Save the current workspace');
		expect(withLock).toHaveBeenCalledOnce();
		expect(app.workspaceStorage.getState().phase).toBe('conflict');
		expect([...entries.values()]).toEqual(['remote edits']);
		expect(app.replaceState).not.toHaveBeenCalled();
	});

	it.each(['workspace changed', 'running program'])(
		'cancels a superseded ZIP save with the appropriate message (%s)',
		async (reason) => {
			const { app, entries, withLock, rescan, upload } = zipImportFixture();
			withLock.mockImplementationOnce(async (_key, persist) => {
				rescan();
				if (reason === 'workspace changed') app.currentWorkspaceStorageKey = 'new source';
				else app.runningMode = 'run';
				return persist();
			});
			await upload();
			expect(app.saveStatus).toContain(reason);
			expect(withLock).toHaveBeenCalledOnce();
			expect([...entries.values()]).toEqual(['last saved source']);
			expect(app.replaceState).not.toHaveBeenCalled();
		}
	);

	it('leaves the ZIP unpublished while successive rescans keep invalidating the source', async () => {
		const { app, entries, withLock, rescan, upload } = zipImportFixture();
		withLock.mockImplementation(async (_key, persist) => {
			rescan();
			return persist();
		});
		await expect(upload()).rejects.toThrow('Save the current workspace');
		expect(withLock).toHaveBeenCalledTimes(3);
		expect([...entries.values()]).toEqual(['last saved source']);
		expect(app.replaceState).not.toHaveBeenCalled();
	});
});

describe('Python bytecode options', () => {
	const actionStart = source.indexOf('async function compileActivePythonFile()');
	const action = source.slice(
		actionStart,
		source.indexOf('\n\tasync function runWorkspaceArchive(', actionStart)
	);
	const errorPrefix = 'const pythonCompileOptionError = $derived(';
	const errorStart = source.indexOf(errorPrefix) + errorPrefix.length;
	const errorExpression = source.slice(errorStart, source.indexOf('\n\t);', errorStart));

	function fixture() {
		const compilePython = vi.fn(async (_code: string, _options: Record<string, unknown>) => ({
			path: 'main.pyc',
			data: new Uint8Array(16),
			pythonVersion: '3.14.2'
		}));
		const context = {
			workspaceEditorReady: true,
			runningMode: null as string | null,
			language: 'PYTHON',
			activeFile: { path: 'main.py', content: 'value = 1' },
			isBinaryWorkspaceFile: () => false,
			extension: (path: string) => path.slice(path.lastIndexOf('.')),
			basename: (path: string) => path.split('/').at(-1),
			pythonInvalidationMode: 'checked-hash',
			pythonTimestampInput: '0',
			get pythonTimestamp() {
				return Number(this.pythonTimestampInput);
			},
			get pythonCompileOptionError(): string | null {
				return runInNewContext(errorExpression, {
					pythonInvalidationMode: this.pythonInvalidationMode,
					pythonTimestampInput: this.pythonTimestampInput,
					pythonTimestamp: this.pythonTimestamp
				});
			},
			pythonCompileAbortController: undefined,
			saveStatus: 'Ready',
			runtimeAssets: {},
			compilePython,
			loadingProgress: { start: vi.fn(() => ({})), reset: vi.fn() },
			downloadBlob: vi.fn(),
			AbortController,
			Blob,
			Uint8Array,
			Error
		};
		const compileActive = runInNewContext(
			`${action}\ncompileActivePythonFile`,
			context
		) as () => Promise<void>;
		return { context, compilePython, compileActive };
	}

	it.each(['checked-hash', 'unchecked-hash', 'normalized'])(
		'compiles %s bytecode without forwarding the timestamp field',
		async (mode) => {
			const { context, compilePython, compileActive } = fixture();
			context.pythonInvalidationMode = mode;
			context.pythonTimestampInput = '';
			await compileActive();
			expect(compilePython).toHaveBeenCalledWith(
				'value = 1',
				expect.objectContaining({ fileName: 'main.py', invalidationMode: mode })
			);
			expect(compilePython.mock.calls[0][1]).not.toHaveProperty('timestamp');
			expect(context.downloadBlob).toHaveBeenCalledOnce();
		}
	);

	it('recovers from an invalid timestamp when normalized mode is selected', async () => {
		const { context, compilePython, compileActive } = fixture();
		context.pythonInvalidationMode = 'timestamp';
		context.pythonTimestampInput = '';
		await compileActive();
		expect(compilePython).not.toHaveBeenCalled();
		context.pythonInvalidationMode = 'normalized';
		await compileActive();
		expect(context.pythonCompileOptionError).toBeNull();
		expect(compilePython).toHaveBeenCalledOnce();
		expect(compilePython.mock.calls[0][1]).toMatchObject({ invalidationMode: 'normalized' });
		expect(compilePython.mock.calls[0][1]).not.toHaveProperty('timestamp');
		expect(context.downloadBlob).toHaveBeenCalledOnce();
	});

	it.each(['0', '1700000000', '4294967295'])(
		'forwards the explicit timestamp %s as integer Unix seconds',
		async (value) => {
			const { context, compilePython, compileActive } = fixture();
			context.pythonInvalidationMode = 'timestamp';
			context.pythonTimestampInput = value;
			await compileActive();
			expect(compilePython).toHaveBeenCalledWith(
				'value = 1',
				expect.objectContaining({ invalidationMode: 'timestamp', timestamp: Number(value) })
			);
		}
	);

	it.each(['', ' ', '1.5', '-1', '4294967296', 'Infinity', 'invalid'])(
		'blocks invalid timestamp %j and recovers after correction',
		async (value) => {
			const { context, compilePython, compileActive } = fixture();
			context.pythonInvalidationMode = 'timestamp';
			context.pythonTimestampInput = value;
			await compileActive();
			expect(compilePython).not.toHaveBeenCalled();
			expect(context.saveStatus).toContain('Timestamp must be a whole number');
			expect(context.runningMode).toBeNull();
			context.pythonTimestampInput = '0';
			await compileActive();
			expect(compilePython).toHaveBeenCalledOnce();
			expect(context.pythonCompileOptionError).toBeNull();
		}
	);

	it('keeps the source, path, and header options from the initiating click', async () => {
		const { context, compilePython, compileActive } = fixture();
		context.pythonInvalidationMode = 'timestamp';
		context.pythonTimestampInput = '123';
		const pending = compileActive();
		context.activeFile = { path: 'other.py', content: 'value = 2' };
		context.pythonInvalidationMode = 'unchecked-hash';
		context.pythonTimestampInput = '456';
		await pending;
		expect(compilePython).toHaveBeenCalledWith(
			'value = 1',
			expect.objectContaining({
				fileName: 'main.py',
				invalidationMode: 'timestamp',
				timestamp: 123
			})
		);
	});

	it('disables compilation for invalid options and locks settings during active work', () => {
		const disabled = source.match(
			/class="action-button action-button--compile"[\s\S]*?disabled=\{([^}]+)\}/
		)?.[1];
		expect(disabled).toBeTruthy();
		const { context } = fixture();
		context.pythonInvalidationMode = 'timestamp';
		context.pythonTimestampInput = '';
		expect(runInNewContext(disabled!, context)).toBe(true);
		context.pythonTimestampInput = '0';
		expect(runInNewContext(disabled!, context)).toBe(false);
		const controls = source.slice(
			source.indexOf('<details class="python-bytecode-options">'),
			source.indexOf('{#if compilerArgumentConfig[language]}')
		);
		expect(controls).toMatch(
			/<label for="python-bytecode-mode">Bytecode invalidation mode<\/label>\s*<select\s+id="python-bytecode-mode"/
		);
		expect(controls).toMatch(
			/<label for="python-bytecode-timestamp">Timestamp \(Unix seconds\)<\/label>\s*<input\s+id="python-bytecode-timestamp"/
		);
		const locks = [...controls.matchAll(/disabled=\{([^}]+)\}/g)].map((match) => match[1]);
		expect(locks).toHaveLength(2);
		for (const expression of locks) {
			for (const runningMode of ['run', 'debug', 'compile']) {
				expect(runInNewContext(expression, { runningMode })).toBe(true);
			}
			expect(runInNewContext(expression, { runningMode: null })).toBe(false);
		}
	});
});

describe('example route debug actions', () => {
	it('preserves an armed watchpoint when variable discovery cannot replace it', async () => {
		const begin = source.indexOf('async function watchDebugVariable(');
		const action = source
			.slice(begin, source.indexOf('\n\tfunction exec(', begin))
			.replace('node: DebugVariableNode', 'node');
		const previous = { accessType: 'write', description: 'old', id: 7 };
		const context = {
			dataBreakpointLoadingOwner: null,
			dataBreakpointRequestVersion: 0,
			dataBreakpointLoading: false,
			dataBreakpointError: '',
			activeDataBreakpoint: previous,
			debug: { paused: true, frameId: 1, watchVariable: vi.fn(async () => []) }
		};
		const watch = runInNewContext(`${action}\nwatchDebugVariable`, context);
		await watch({ path: 'unsupported', variable: { name: 'container' } });
		expect(context.activeDataBreakpoint).toBe(previous);
		expect(context.dataBreakpointError).toContain('cannot be watched');
		expect(context.dataBreakpointLoading).toBe(false);
		expect(context.dataBreakpointLoadingOwner).toBeNull();
	});

	it('only reloads for an explicit isolated navigation, at most once', () => {
		expect(clientHook).toContain("container.addEventListener('controllerchange', finish)");
		const isolationGuard = clientHook.match(
			/function reloadIsolatedDocument\(\) \{([\s\S]*?)\n\}/
		)?.[1];
		expect(isolationGuard).toBeTruthy();
		const stored = new Map<string, string>();
		const storage = {
			getItem: (key: string) => stored.get(key) ?? null,
			removeItem: (key: string) => void stored.delete(key),
			setItem: (key: string, value: string) => void stored.set(key, value)
		};
		const load = (
			crossOriginIsolated: boolean,
			sessionStorage: object = storage,
			search = '?isolated=1'
		) => {
			const reload = vi.fn();
			runInNewContext(`(() => { ${isolationGuard} })()`, {
				URL,
				crossOriginIsolated,
				sessionStorage,
				window: { location: { reload, href: `https://example.com/${search}` } }
			});
			return reload.mock.calls.length;
		};

		expect(load(false, storage, '')).toBe(0);
		expect(load(false)).toBe(1);
		// Isolation stayed unreachable after the reload: keep the page up in degraded mode.
		expect(load(false)).toBe(0);
		expect(load(false)).toBe(0);
		// Reaching isolation re-arms the guard for a later non-isolated load (e.g. a hard reload).
		expect(load(true)).toBe(0);
		expect(stored.size).toBe(0);
		expect(load(false)).toBe(1);
		// Without usable storage the guard cannot hold, so never reload.
		const unavailable = {
			getItem() {
				throw new Error('SecurityError');
			}
		};
		expect(load(false, unavailable)).toBe(0);
		const full = {
			getItem: () => null,
			setItem() {
				throw new Error('QuotaExceededError');
			}
		};
		expect(load(false, full)).toBe(0);
	});

	it('renders unmeasured activity without fabricating a completion position', () => {
		expect(source).toMatch(
			/style=\{progressIndeterminate\s+\? undefined\s+: `transform: scaleX\(\$\{progressValue\}\)`\}/s
		);
		expect(source).toMatch(
			/\.progress-track--indeterminate \.progress-fill \{\s+transform: scaleX\(1\);\s+transform-origin: center;\s+animation: progress-activity 1\.4s ease-in-out infinite;/s
		);
		expect(source).toMatch(
			/@keyframes progress-activity \{[\s\S]+opacity: 0\.35;[\s\S]+opacity: 1;/
		);
		expect(source).not.toContain('scaleX(0.98)');
		expect(source).not.toContain('--progress-value');
		expect(source).toMatch(
			/aria-valuenow=\{progressIndeterminate \? undefined : progressPercent\}/
		);
	});

	it(
		'swaps run/debug actions for stop buttons while sessions are active',
		{ timeout: 15_000 },
		() => {
			const stopExecutionStart = source.indexOf('async function stopExecution()');
			const restartExecutionStart = source.indexOf(
				'async function restartDebugExecution()',
				stopExecutionStart
			);
			const stopExecutionSource = source.slice(stopExecutionStart, restartExecutionStart);
			expect(() =>
				compile(source, {
					filename: 'src/routes/+page.svelte',
					generate: 'client'
				})
			).not.toThrow();
			expect(source.includes('let executionStopPending = $state(false);')).toBe(true);
			expect(stopExecutionSource).toMatch(/async function stopExecution\(\) \{/);
			expect(stopExecutionSource).toMatch(
				/if \(\s*!terminal \|\|\s*!runningMode \|\|\s*executionStopPending \|\|\s*restartDebugPending\s*\)/s
			);
			expect(stopExecutionSource.includes('const stoppedMode = runningMode;')).toBe(true);
			expect(stopExecutionSource.includes('const previousExecution = activeExecution;')).toBe(
				true
			);
			expect(
				stopExecutionSource.includes('const stopGeneration = ++executionGeneration;')
			).toBe(true);
			expect(stopExecutionSource).toContain('executionAbortController.abort(');
			expect(stopExecutionSource).toContain(
				"new DOMException('Execution stopped by the user'"
			);
			expect(source).toMatch(
				/if \(stoppedMode === 'debug'\) \{\s+await debug\.stop\(\);\s+return;\s+\}\s+await terminal\?\.stop\?\.\(\);/s
			);
			expect(source.includes('await Promise.allSettled([')).toBe(true);
			expect(
				stopExecutionSource.includes('completeExecutionGeneration(stopGeneration);')
			).toBe(true);
			expect(stopExecutionSource).toMatch(
				/catch \(error\) \{\s+reportExecutionTeardownFailure\('stop', error\);\s+\}/s
			);
			expect(source).toMatch(
				/\{#if runningMode === 'run'\}\s+<button\s+class="action-button action-button--stop"\s+onclick=\{stopExecution\}\s+disabled=\{executionStopPending\}/s
			);
			expect(source).toMatch(/<span>Stop Running<\/span>/);
			expect(source).toMatch(
				/\{#if runningMode === 'debug'\}\s+<button\s+class="action-button action-button--debug-restart"/s
			);
			expect(source).toContain('aria-label="Restart Debug"');
			expect(source).toMatch(
				/<button\s+class="action-button action-button--stop"\s+onclick=\{stopExecution\}\s+disabled=\{executionStopPending \|\| restartDebugPending\}/s
			);
			expect(source).toMatch(/<span>Stop Debug<\/span>/);
			const runDisabled = source.match(
				/<button\s+class="action-button action-button--run"[\s\S]*?disabled=\{([^}]+)\}/
			)?.[1];
			expect(runDisabled).toBeTruthy();
			for (const [runningMode, executionAvailable, disabled] of [
				[null, true, false],
				[null, false, true],
				['debug', true, true],
				['compile', true, true]
			] as const) {
				expect(runInNewContext(runDisabled!, { runningMode, executionAvailable })).toBe(
					disabled
				);
			}
			expect(source).toMatch(/async function sendTerminalEof\(\) \{/);
			expect(source).toMatch(/await terminal\.eof\?\.\(\);/);
			expect(source).toMatch(/title="Send EOF"/);
		}
	);

	it('handles expected cancellation and timeout outcomes without rejecting the click handler', () => {
		expect(source).toMatch(/const executionWasCancelled = abortController\.signal\.aborted;/);
		expect(source).toMatch(
			/const executionTimedOut = error instanceof Error && error\.name === 'TimeoutError';/
		);
		expect(source).toMatch(/if \(!executionWasCancelled && !executionTimedOut\) throw error;/);
	});

	it('delegates debug state, runtime watches, and run-to-cursor to the shared debug controller', () => {
		const executionStart = source.indexOf('function exec(');
		const executionCatchStart = source.indexOf('} catch (error) {', executionStart);
		const executionCatch = source.slice(
			executionCatchStart,
			source.indexOf('} finally', executionCatchStart) + '} finally'.length
		);
		expect(source).toMatch(
			/import Terminal, \{ type TerminalControl \} from '@wasm-idle\/terminal';/
		);
		const namedImports =
			parse(source, { modern: true }).instance?.content.body.flatMap((statement) => {
				if (statement.type !== 'ImportDeclaration') return [];
				return statement.specifiers.flatMap((specifier) =>
					specifier.type === 'ImportSpecifier'
						? [
								{
									from: statement.source.value,
									name:
										specifier.imported.type === 'Identifier'
											? specifier.imported.name
											: specifier.imported.value
								}
							]
						: []
				);
			}) ?? [];
		expect(namedImports).toContainEqual({ from: '$lib', name: 'isSharedArrayBufferAvailable' });
		const debugImports = namedImports
			.filter(({ from }) => from === '@wasm-idle/debug')
			.map(({ name }) => name);
		expect(debugImports).toEqual(
			expect.arrayContaining([
				'createDebugSessionController',
				'cppDebugLanguageAdapter',
				'goDebugLanguageAdapter',
				'pythonDebugLanguageAdapter',
				'rustDebugLanguageAdapter',
				'DebugLanguageAdapter',
				'DebugVariableNode',
				'DebugSnapshotVariable'
			])
		);
		expect(source).toMatch(
			/const debugLanguageAdapters(?:: Partial<Record<PlaygroundLanguage, DebugLanguageAdapter>>)? = \{/
		);
		expect(source).toMatch(/GO: goDebugLanguageAdapter/);
		expect(source).toMatch(/RUST: rustDebugLanguageAdapter/);
		expect(source).toMatch(/ZIG: zigDebugLanguageAdapter/);
		expect(source).toMatch(/C: cppDebugLanguageAdapter/);
		expect(source).toMatch(/CPP: cppDebugLanguageAdapter/);
		expect(source).toMatch(/OBJC: cppDebugLanguageAdapter/);
		expect(source).toMatch(/PYTHON: pythonDebugLanguageAdapter/);
		expect(source).toMatch(/const debug = createDebugSessionController\(\{/);
		expect(source).toMatch(/syncBreakpointsWhile: \(\) => runningMode === 'debug'/);
		expect(source).toMatch(/\$effect\(\(\) => \{\s+debug\.setTerminal\(terminal\);\s+\}\);/s);
		expect(source).toMatch(
			/\$effect\(\(\) => \{\s+debug\.setAdapter\(debugLanguage\);\s+\}\);/s
		);
		expect(source).toMatch(
			/untrack\(\(\) => selectBreakpointProject\(project\)\);\s+debug\.setSourcePath\(activeDebugSourcePath\);/s
		);
		expect(source).toMatch(/debug\.begin\(\);/);
		expect(source).toMatch(
			/debug\.markSourceRevisionStale\(`\/workspace\/\$\{file\.path\}`\);/
		);
		expect(source).toMatch(/debug\.sourceRevisionStale/);
		expect(source).toContain('<span>Source</span>');
		expect(source).toContain('<strong>Changed</strong>');
		expect(source).toMatch(/breakpoints: \[\.\.\.debug\.effectiveBreakpoints\],/);
		expect(source).toMatch(/sourceBreakpoints: debug\.sourceBreakpoints\.filter/);
		const lldbLanguages = source.match(
			/const lldbDebugLanguages = new Set<PlaygroundLanguage>\(\[([\s\S]*?)\]\);/
		)?.[1];
		expect(lldbLanguages?.match(/'[^']+'/g)?.map((name) => name.slice(1, -1))).toEqual([
			'C',
			'CPP',
			'RUST',
			'OBJC',
			'OBJECTIVECXX',
			'V',
			'ZIG'
		]);
		const selectedMode = source
			.match(/const selectedDebugMode = \$derived\(([\s\S]*?)\n\t\);/)?.[1]
			.replaceAll(' as const', '');
		expect(selectedMode).toBeDefined();
		for (const [language, expected] of [
			['C', 'lldb'],
			['JAVA', 'trace'],
			['GO', 'trace'],
			['LUA', 'mobdebug'],
			['RUBY', 'tracepoint']
		]) {
			expect(
				runInNewContext(selectedMode!, {
					sharedBufferAvailable: false,
					supportsJspi: () => true,
					language,
					lldbDebugLanguages: new Set(['C', 'CPP', 'RUST', 'OBJC', 'OBJECTIVECXX', 'V'])
				})
			).toBe(expected);
		}
		expect(source).toMatch(/language !== 'RUST' \|\| rustTargetTriple === 'wasm32-wasip1'/);
		expect(source).toMatch(/if \(executionDebugMode === 'lldb'\) \{/);
		expect(source).toMatch(/executionDebugMode = 'trace';/);
		expect(source).not.toMatch(/parseDebugRuntimeManifest\(await response\.json\(\)\)/);
		expect(source).toMatch(
			/resolveDebugRuntimeUrls\(\s*runtimeAssets,\s*globalThis\.location\.href\s*\)/s
		);
		expect(source).toMatch(
			/loadVerifiedDebugRuntimeManifest\(\s*debugRuntime\.manifestUrl,\s*debugRuntime\.manifestReceipt,\s*fetch,\s*abortController\.signal\s*\)/s
		);
		expect(source).not.toContain('preflightDebugRuntimeAssets');
		expect(source).toMatch(/if \(!executionPreflight\.isCurrent\(preflight\)\) \{/);
		expect(source).toMatch(/signal: abortController\.signal,/);
		expect(source.includes('interactive: enableDebug,')).toBe(true);
		expect(source).toMatch(
			/activeProgressSession\?\.report\?\.\(\{\s*kind: 'ready',\s*state: 'paused',\s*reason: 'debug-paused'/s
		);
		expect(executionCatch).toMatch(
			/const executionWasCancelled = abortController\.signal\.aborted;/
		);
		expect(executionCatch).toMatch(
			/const executionTimedOut = error instanceof Error && error\.name === 'TimeoutError';/
		);
		expect(executionCatch).toMatch(
			/if \(!executionWasCancelled && !executionTimedOut\) throw error;/
		);
		expect(source).toMatch(/if \(!debug\.paused\) debug\.reset\(\);/);
		expect(source).toMatch(
			/title=\{debug\.cursorLine\s+\?\s+`Run to Cursor \(L\$\{debug\.cursorLine\}\)`\s+:\s+'Run to Cursor'\}/
		);
		expect(source).toMatch(
			/aria-label=\{debug\.cursorLine\s+\?\s+`Run to Cursor \(L\$\{debug\.cursorLine\}\)`\s+:\s+'Run to Cursor'\}/
		);
		expect(source).toMatch(/onclick=\{\(\) => runToCursorWhileDataBreakpointIdle\(\)\}/);
		expect(source).toMatch(/disabled=\{!debug\.canRunToCursor \|\| dataBreakpointLoading\}/);
		expect(source).toMatch(/onclick=\{\(\) => debug\.sendCommand\('continue'\)\}/);
		expect(source).toContain('interactive: enableDebug,');
		expect(source).toMatch(/ondebug=\{onDebugEvent\}/);
		expect(source).toMatch(/bind:value=\{debug\.watchInput\}/);
		expect(source).toMatch(/bind:value=\{debug\.watchInput\}\s+maxlength=\{4096\}/);
		expect(source).toMatch(/onclick=\{\(\) => debug\.addWatchExpression\(\)\}/);
		expect(source).toMatch(
			/onclick=\{\(\) =>\s+debug\.removeWatchExpression\(\s*watch\.expression\s*\)\}/
		);
		expect(source).toMatch(/debugLocals=\{debug\.locals\}/);
		expect(source).toMatch(/pausedLine=\{debug\.pausedLine\}/);
		expect(source).toMatch(/onRunToCursor=\{runToCursorWhileDataBreakpointIdle\}/);
		expect(source).toMatch(
			/<span class="material-symbols-outlined" aria-hidden="true"\s*>play_circle<\/span/
		);
	});

	it('distinguishes unloaded debugger scopes from inline and cached variables', () => {
		const expression = source.match(/\{@const loadedScopeVariables =\s*([^}]+)\}/u)?.[1];
		expect(expression).toBeTruthy();
		const inline = [{ name: 'inline', value: '1' }];
		const cached = [{ name: 'cached', value: '2' }];
		const knownEmpty: typeof inline = [];
		for (const { variables, cache, expected } of [
			{ variables: [], cache: undefined, expected: undefined },
			{ variables: inline, cache: undefined, expected: inline },
			{ variables: inline, cache: knownEmpty, expected: knownEmpty },
			{ variables: inline, cache: cached, expected: cached }
		]) {
			const variablesByReference = new Map(cache === undefined ? [] : [[7, cache]]);
			const loaded = runInNewContext(expression!, {
				debug: { variablesByReference },
				scope: { variablesReference: 7, variables }
			});
			expect(loaded).toBe(expected);
		}
		expect(source).toContain(
			'{:else if loadedScopeVariables === undefined && scope.variablesReference > 0}'
		);
	});

	it('provides a bounded LLDB memory inspector with stale-request invalidation', () => {
		expect(source).toContain('const MAX_DEBUG_MEMORY_BYTES = 256;');
		expect(source).toContain('let memoryResult = $state.raw<DebugMemoryView | null>(null);');
		expect(source).toContain('let memoryRows = $state.raw<DebugMemoryRow[]>([]);');
		expect(source).toContain("let memoryCountInput = $state('4');");
		expect(source).not.toContain('const memoryRows = $derived.by');
		expect(source).toContain('async function readDebugMemoryPage(pageDelta = 0)');
		expect(source).toContain('memoryRequestVersion += 1;');
		expect(source).toContain("event.type === 'resume' || event.type === 'stop'");
		expect(source).not.toContain(
			"event.type === 'pause' || event.type === 'resume' || event.type === 'stop'"
		);
		expect(source).toMatch(
			/if \(\s*requestVersion !== memoryRequestVersion \|\|\s*!debug\.paused \|\|\s*debug\.frameId !== frameId\s*\)\s*return;/s
		);
		expect(source).toMatch(/activeDebugBackend === 'lldb' &&\s*debug\.paused/s);
		expect(source).toContain('aria-label="Memory reference"');
		expect(source).toContain('aria-label="Memory offset"');
		expect(source).toContain('aria-label="Memory byte count"');
		expect(source).toContain('class="debug-memory-byte debug-memory-byte--unreadable"');
		expect(source).toContain('aria-label={`Inspect memory for ${variable.name}`}');
		expect(source).toContain('readDebugMemoryPage(-1)');
		expect(source).toContain('readDebugMemoryPage(1)');
		expect(source).toContain('debug.capabilities.readMemory');
		expect(source).toContain('debug.capabilities.writeMemory');
		expect(source).toContain('debug.capabilities.dataBreakpoints');
	});

	it('sets one session-scoped LLDB memory data breakpoint from the inspector', () => {
		expect(source).toContain(
			"let dataBreakpointAccessType = $state<DebugDataBreakpointAccessType>('write');"
		);
		expect(source).toContain(
			'let activeDataBreakpoint = $state.raw<ActiveDebugDataBreakpoint | null>(null);'
		);
		expect(source).toContain('async function setMemoryDataBreakpoint()');
		expect(source).toContain('async function clearMemoryDataBreakpoint()');
		expect(source).toContain('debug.dataBreakpointInfo({');
		expect(source).toMatch(/debug\.setDataBreakpoints\(\[\s*\{/s);
		expect(source).toContain("event.type === 'stop'");
		expect(source).toContain('aria-label="Data breakpoint access"');
		expect(source).toContain('aria-label="Set data breakpoint"');
		expect(source).toContain('aria-label="Clear data breakpoint"');
		expect(source).toContain('class="debug-data-breakpoint-status"');
		expect(source).toContain('dataBreakpointInfo: (');
		expect(source).toContain('setDataBreakpoints: (');
		expect(source).toContain('let dataBreakpointLoadingOwner: number | null = null;');
		expect(source).toMatch(
			/function runToCursorWhileDataBreakpointIdle\(targetLine\?: number \| null\) \{\s+if \(dataBreakpointLoadingOwner !== null\) return Promise\.resolve\(false\);\s+return debug\.runToCursor\(targetLine\);\s+\}/
		);
		expect(source).toMatch(
			/async function setMemoryDataBreakpoint\(\) \{[\s\S]*?if \(dataBreakpointLoadingOwner !== null\) return;[\s\S]*?const accessType = dataBreakpointAccessType;[\s\S]*?info\.accessTypes\.includes\(accessType\)[\s\S]*?activeDataBreakpoint = null;[\s\S]*?await debug\.setDataBreakpoints\(\[[\s\S]*?accessType[\s\S]*?\]\)/
		);
		expect(source).toMatch(
			/async function clearMemoryDataBreakpoint\(\) \{[\s\S]*?if \(dataBreakpointLoadingOwner !== null\) return;[\s\S]*?activeDataBreakpoint = null;[\s\S]*?await debug\.setDataBreakpoints\(\[\]\)/
		);
		expect(source).toMatch(
			/finally \{\s+if \(dataBreakpointLoadingOwner === requestVersion\) \{\s+dataBreakpointLoadingOwner = null;\s+dataBreakpointLoading = false;\s+\}\s+\}/
		);
		expect(source).toMatch(
			/bind:value=\{dataBreakpointAccessType\}\s+disabled=\{dataBreakpointLoading\}/
		);
		expect(source).toMatch(
			/onclick=\{\(\) => debug\.sendCommand\('continue'\)\}\s+disabled=\{!debug\.paused \|\| dataBreakpointLoading\}/
		);
		expect(source).toMatch(
			/class="debug-frame-select"[^>]*?disabled=\{!frame\.id \|\| dataBreakpointLoading\}/
		);
	});

	it('writes bounded hexadecimal bytes through the paused LLDB memory inspector', () => {
		expect(source).toContain("let memoryWriteInput = $state('');");
		expect(source).toContain('let memoryWriteStatus = $state.raw<');
		expect(source).toContain('async function writeDebugMemoryPage()');
		expect(source).toMatch(
			/debug\.writeMemory\(\s*requestedReference,\s*offset,\s*Uint8Array\.from\(bytes\),\s*false\s*\)/s
		);
		expect(source).toContain('aria-label="Memory write bytes"');
		expect(source).toContain('aria-label="Write memory"');
		expect(source).toContain('class="debug-memory-write-status"');
	});

	it('restarts LLDB debugging through a fully disposed fresh execution', () => {
		const restartExecutionStart = source.indexOf('async function restartDebugExecution()');
		const restartExecutionSource = source.slice(
			restartExecutionStart,
			source.indexOf('async function sendTerminalEof()', restartExecutionStart)
		);
		expect(source).toContain('let restartDebugPending = $state(false);');
		expect(source).toContain('let executionGeneration = 0;');
		expect(source).toContain('async function restartDebugExecution()');
		expect(source).toContain('const previousExecution = activeExecution;');
		expect(source).toContain('const teardownGeneration = ++executionGeneration;');
		expect(source).toContain('restartRequestGeneration += 1;');
		expect(source).toContain('if (restartRequestGeneration !== requestGeneration) return;');
		expect(source).toContain("await settleExecutionTeardown('debug', previousExecution);");
		expect(source).toContain('completeExecutionGeneration(teardownGeneration);');
		expect(source).toContain('await exec(true);');
		expect(source).toContain('executionPreflight.cancel();');
		expect(source).toContain('aria-label="Restart Debug"');
		expect(source).toContain('disabled={restartDebugPending || executionStopPending}');
		expect(restartExecutionSource).toMatch(
			/if \(\s*!terminal \|\|\s*runningMode !== 'debug' \|\|\s*restartDebugPending \|\|\s*executionStopPending\s*\)/s
		);
		expect(restartExecutionSource).toMatch(
			/catch \(error\) \{\s+reportExecutionTeardownFailure\('restart', error\);\s+return;\s+\}/s
		);
		expect(source).toContain('completeExecutionGeneration(generation);');
	});

	it('keeps a stopped preflight obsolete and admits a clean relaunch', async () => {
		const gate = createExecutionPreflightGate();
		let releasePreflight!: () => void;
		const stalledPreflight = new Promise<void>((resolve) => {
			releasePreflight = resolve;
		});
		let executionCount = 0;
		const first = gate.begin();
		const obsoleteRun = (async () => {
			await stalledPreflight;
			if (gate.isCurrent(first)) executionCount += 1;
		})();

		gate.cancel();
		expect(first.signal.aborted).toBe(true);
		releasePreflight();
		await obsoleteRun;
		expect(executionCount).toBe(0);

		const relaunch = gate.begin();
		if (gate.isCurrent(relaunch)) executionCount += 1;
		gate.finish(relaunch);
		expect(executionCount).toBe(1);
	});

	it('navigates the workspace editor when an LLDB frame belongs to another source', () => {
		expect(source).toContain(
			'async function selectDebugFrame(frame: DebugFrame) {\n\t\tdataBreakpointRequestVersion += 1;'
		);
		expect(source).toMatch(
			/async function selectDebugFrame\(frame: DebugFrame\) \{\s+dataBreakpointRequestVersion \+= 1;\s+invalidateMemoryInspector\(\);\s+if \(!frame\.id \|\| !\(await debug\.selectFrame\(frame\.id\)\)\) return;\s+const workspacePath = workspaceDebugPath\(frame\.sourcePath, files\);\s+if \(!workspacePath\) return;\s+selectFile\(workspacePath\);\s+debug\.setSourcePath\(`\/workspace\/\$\{workspacePath\}`\);\s+\}/s
		);
		expect(source).toMatch(/onclick=\{\(\) => selectDebugFrame\(frame\)\}/);
	});

	it('keeps compiler diagnostics on the workspace files of the run that produced them', () => {
		const sliceFunction = (name: string) => {
			const start = source.indexOf(`function ${name}(`);
			return source.slice(start, source.indexOf('\n\t}\n', start));
		};
		expect(sliceFunction('onCompileDiagnostic')).toMatch(
			/const run = compilerDiagnosticRun;\s+if \(!run\) return;[\s\S]*fileName: resolveCompilerDiagnosticPath\(\s*diagnostic\.fileName,\s*run\.entryPath,\s*run\.workspacePaths\s*\)/
		);
		expect(source).toMatch(
			/compilerDiagnostics = \[\];\s+compilerDiagnosticRun = \{\s+entryPath: activePath,\s+workspacePaths: files\.map\(\(file\) => file\.path\)\s+\};\s+const codeToRun = activeFile\.content;/
		);
		// Language switches, imports, and resets replace the workspace the diagnostics refer to.
		expect(sliceFunction('activateWorkspace')).toMatch(
			/compilerDiagnostics = \[\];\s+compilerDiagnosticRun = null;/
		);
		expect(sliceFunction('switchLanguage')).toContain('activateWorkspace(');
		expect(source).not.toContain('compilerDiagnosticLanguages.has(language)');
	});

	it('uses preloaded stdin for recordings and honors live stdin for ordinary runs', () => {
		expect(source).toMatch(
			/const recording =\s*enableDebug && operatorMode && debugLanguage\s*\? createOperatorDebug\(/
		);
		expect(source).toMatch(
			/const preloadedStdin =\s*liveStdinAvailable && !recording \? undefined : stdinInput/
		);
		expect(source).toContain('stdin: preloadedStdin');
		expect(source).toMatch(
			/\{#if !liveStdinAvailable \|\| \(operatorMode && !runningMode\)\}\s+<div class="stdin-panel">/
		);
		expect(source).toContain('bind:value={stdinInput}');
	});

	it.each([
		'C',
		'CPP',
		'PYTHON',
		'HY',
		'COCONUT',
		'FORTRAN',
		'WASM',
		'WREN',
		'TINYGO',
		'D',
		'COBOL',
		'V',
		'ZIG',
		'ELIXIR',
		'ERLANG',
		'BASH',
		'NIM',
		'GRAIN',
		'C3',
		'COQ',
		'GO',
		'RUBY',
		'GOLFSCRIPT',
		'LUA',
		'FENNEL',
		'TEAL',
		'R',
		'AWK',
		'LEAN4',
		'PHP',
		'DUCKDB',
		'CSHARP',
		'FSHARP',
		'VBNET',
		'SCALA',
		'JAVA',
		'WAT',
		'ASSEMBLYSCRIPT',
		'SQLITE'
	])('selects terminal input for %s according to the available transport', (language) => {
		expect(source).toContain('selectStdinTransport(language,');
		for (const sharedBufferAvailable of [true, false]) {
			for (const jspi of [true, false]) {
				for (const bridge of [true, false]) {
					const preloaded = language === 'DUCKDB' || language === 'SQLITE';
					const serviceOnly = new Set(['SCALA', 'CSHARP', 'FSHARP', 'VBNET']);
					const live =
						selectStdinTransport(
							language as Parameters<typeof selectStdinTransport>[0],
							{
								shared: sharedBufferAvailable,
								jspi,
								service: bridge,
								bundledPhp: language === 'PHP'
							}
						) !== 'preload';
					expect(live).toBe(
						!preloaded &&
							(bridge ||
								['COQ', 'R', 'AWK', 'PHP'].includes(language) ||
								(!serviceOnly.has(language) && (sharedBufferAvailable || jspi)))
					);
				}
			}
		}
	});

	it('keeps the default debugger on isolated pages unless shared transport is explicitly requested', () => {
		const start = source.indexOf('const assets = applyExampleRuntimeEnvironment(');
		const selection = source.slice(
			start,
			source.indexOf('return assets;', start) + 'return assets;'.length
		);
		const select = (query: string, shared = true, debug?: object) =>
			runInNewContext(`(() => { ${selection} })()`, {
				applicationRootUrl: '/',
				publicEnvironment: {},
				createApplicationRuntimeAssets: () => ({ debug }),
				applyExampleRuntimeEnvironment: (assets: unknown) => assets,
				resolveApplicationAsset: (path: string) => '/' + path,
				page: { url: new URL('https://example.com/' + query) },
				sharedBufferAvailable: shared,
				browser: true
			}).debug;
		expect(select('?isolated=1')).toBeUndefined();
		expect(select('?isolated=1&debugger=shared')).toEqual({ baseUrl: '/wasm-debug/' });
		expect(select('?debugger=shared', false)).toBeUndefined();
		const pinned = { manifestUrl: 'https://example.com/custom.json' };
		expect(select('?isolated=1&debugger=shared', true, pinned)).toBe(pinned);
	});

	it('derives bundled assets from the deployed application base and honors isolated mode', () => {
		expect(source).toContain("from '$lib/playground/applicationAssets';");
		expect(source).toContain("const applicationRootUrl = resolve('');");
		expect(source).toContain(
			'const resolveApplicationAsset = createApplicationAssetResolver(applicationRootUrl);'
		);
		expect(source).toMatch(
			/applyExampleRuntimeEnvironment\(\s*createApplicationRuntimeAssets\(applicationRootUrl\),\s*publicEnvironment/s
		);
		expect(source).toContain(
			"assets.debug = { baseUrl: resolveApplicationAsset('wasm-debug/') }"
		);
		expect(source).toMatch(
			/\{#each playgroundLanguages as languageOption \(languageOption\)\}\s+<option value=\{languageOption\}>\{languageLabels\[languageOption\]\}<\/option>/s
		);
		expect(source).not.toMatch(/import \{ WASM_[A-Z_]+_ASSET_VERSION \}/u);
		expect(source).toMatch(
			/const playground = \$derived\.by\([\s\S]*?createContainerPlaygroundBinding\(runtimeAssets, \{/
		);
		expect(source).toMatch(
			/<Terminal\s+bind:terminal\s+playground=\{operatorDebug\?\.playground \?\? playground\}/s
		);
		expect(source).toContain(
			'const shellAvailable = $derived(sharedBufferAvailable || supportsJspi());'
		);
		expect(source).toContain('shell={shellAvailable ? playground.shell : undefined}');
		expect(source).toContain('await publishContainerWorkspace(');
		expect(source).not.toContain("resolve('/container/')");
		expect(applicationRuntimeAssets.rootUrl).toBe('/wasm-idle');

		for (const [runtime, config] of Object.entries(applicationRuntimeAssets)) {
			if (runtime === 'rootUrl' || !config || typeof config !== 'object') continue;
			for (const [key, value] of Object.entries(config)) {
				if (typeof value !== 'string') continue;
				if (key.endsWith('Fingerprint')) {
					expect(value).toMatch(/^[a-f0-9]{64}$/u);
				} else if (key.endsWith('Url')) {
					expect(value).toMatch(/^\/wasm-idle\//u);
				}
			}
		}
	});

	it('persists the Rust target triple selection without directly loading executable modules', () => {
		expect(source).not.toContain('type WasmRustRuntimeModule');
		expect(source).not.toContain('preloadBrowserRustRuntime');
		expect(source).not.toMatch(/const compilerUrl = runtimeAssets\.rust\?\.compilerUrl;/);
		expect(source).toMatch(/rustTargetTriple = \$state<RustTargetTriple>\('wasm32-wasip1'\),/);
		expect(source).toMatch(/if \(!browser \|\| language !== 'RUST'\) return;/);
		expect(source).toMatch(
			/const knownRustTargetTriples = \['wasm32-wasip1', 'wasm32-wasip2', 'wasm32-wasip3'\] as const;/
		);
		expect(source).toMatch(
			/let availableRustTargetTriples = \$state<RustTargetTriple\[]>\(\[\s*'wasm32-wasip1',\s*'wasm32-wasip2'\s*\]\);/s
		);
		expect(source).toMatch(/localStorage\.setItem\('rustTargetTriple', rustTargetTriple\);/);
		expect(source).toMatch(/const manifestUrl = runtimeAssets\.rust\?\.manifestUrl;/);
		expect(applicationRuntimeAssets.rust?.manifestUrl).toContain(
			'/wasm-rust/runtime/runtime-manifest.v3.json?'
		);
		expect(source).toMatch(
			/const response = await fetch\(manifestUrl, \{ cache: 'no-store' \}\);/
		);
		expect(source).toMatch(
			/const nextAvailableRustTargetTriples = knownRustTargetTriples\.filter\(\s*\(targetTriple\) =>\s*Object\.prototype\.hasOwnProperty\.call\(manifest\.targets \|\| \{}, targetTriple\)\s*\);/s
		);
		expect(source).toMatch(
			/availableRustTargetTriples = \[\.\.\.nextAvailableRustTargetTriples\];/
		);
		expect(source).toMatch(
			/availableRustTargetTriples = \['wasm32-wasip1', 'wasm32-wasip2'\];/
		);
		expect(source).toMatch(/const editorLanguage = \$derived\(editorLanguages\[language\]\);/);
		expectEditorLanguage('ELIXIR', 'elixir');
		expectEditorLanguage('ERLANG', 'erlang');
		expectEditorLanguage('PROLOG', 'prolog');
		expectEditorLanguage('GLEAM', 'gleam');
		expectEditorLanguage('GRAIN', 'rust');
		expectEditorLanguage('PERL', 'perl');
		expectEditorLanguage('JAVASCRIPT', 'javascript');
		expectEditorLanguage('TYPESCRIPT', 'typescript');
		expectEditorLanguage('ASSEMBLYSCRIPT', 'typescript');
		expectEditorLanguage('WAT', 'wat');
		expectEditorLanguage('LUA', 'lua');
		expectEditorLanguage('ZIG', 'zig');
		expectEditorLanguage('LISP', 'lisp');
		expectEditorLanguage('RUBY', 'ruby');
		expectEditorLanguage('HASKELL', 'haskell');
		expectEditorLanguage('R', 'r');
		expectEditorLanguage('BQN', 'bqn');
		expectEditorLanguage('JANET', 'janet');
		expectEditorLanguage('FORTRAN', 'fortran');
		expectEditorLanguage('COBOL', 'cobol');
		expectEditorLanguage('GRAPHQL', 'graphql');
		expectEditorLanguage('DUCKDB', 'sql');
		expectEditorLanguage('JSON', 'json');
		expectEditorLanguage('YAML', 'yaml');
		expectEditorLanguage('TOML', 'toml');
		expectEditorLanguage('HTML', 'html');
		expectEditorLanguage('CSS', 'css');
		expectEditorLanguage('MARKDOWN', 'markdown');
		expect(source).toMatch(
			/RUST: \(\) => \(\{\s+rustTargetTriple,\s+rustOptimizationProfile,\s+limits: RUST_NON_DEBUG_RESOURCE_REQUIREMENTS\s+\}\)/s
		);
		expect(source).toContain("from '$lib/playground/rustWorkerLimits';");
		expect(source).toMatch(/\.\.\.languageExecutionOptions/);
		expect(source).toMatch(/<select id="rust-target-triple" bind:value=\{rustTargetTriple\}>/);
		expect(source).toMatch(
			/\{#each availableRustTargetTriples as targetTriple \(targetTriple\)\}\s+<option value=\{targetTriple\}>\{targetTriple\}<\/option>\s+\{\/each\}/s
		);
		expect(source).toMatch(/rustTargetTriple=\{languageExecutionOptions\.rustTargetTriple\}/);
	});

	it('persists and forwards the Go target selection', () => {
		expect(source).not.toContain('type WasmGoRuntimeModule');
		expect(source).not.toContain('preloadBrowserGoRuntime');
		expect(source).toMatch(/GoTarget,/);
		expect(source).toMatch(/goTarget = \$state<GoTarget>\('wasip1\/wasm'\),/);
		expect(source).not.toMatch(/const compilerUrl = runtimeAssets\.go\?\.compilerUrl;/);
		expect(source).toMatch(
			/void binding\.prewarm\?\.\(selectedLanguage\)\.catch\(\(\) => \{\}\);/
		);
		expect(source).toMatch(
			/const knownGoTargets = \['wasip1\/wasm', 'wasip2\/wasm', 'wasip3\/wasm', 'js\/wasm'\] as const;/
		);
		expect(source).toMatch(
			/let availableGoTargets = \$state<GoTarget\[]>\(\['wasip1\/wasm'\]\);/
		);
		expect(source).toMatch(/localStorage\.setItem\('goTarget', goTarget\);/);
		expect(source).toMatch(/goTarget: restoredGoTarget/);
		expect(source).toMatch(/const manifestUrl = runtimeAssets\.go\?\.manifestUrl;/);
		expect(applicationRuntimeAssets.go?.manifestUrl).toContain(
			'/wasm-go/runtime/runtime-manifest.v1.json?'
		);
		expect(source).toMatch(
			/const nextAvailableGoTargets = knownGoTargets\.filter\(\s*\(target\) =>\s*Object\.prototype\.hasOwnProperty\.call\(manifest\.targets \|\| \{}, target\)\s*\);/s
		);
		expect(source).toMatch(/availableGoTargets = \[\.\.\.nextAvailableGoTargets\];/);
		expect(source).toMatch(/availableGoTargets = \['wasip1\/wasm'\];/);
		expect(source).toMatch(/GO: \(\) => \(\{ goTarget \}\)/);
		expect(source).toMatch(/restoredGoTarget === 'js\/wasm'/);
		expect(source).toMatch(/<select id="go-target" bind:value=\{goTarget\}>/);
		expect(source).toMatch(
			/\{#each availableGoTargets as target \(target\)\}\s+<option value=\{target\}>\{target\}<\/option>\s+\{\/each\}/s
		);
	});

	it('keeps restored or picked Rust and Go targets when their runtime manifests load', () => {
		const manifestEffect = (language: string) => {
			const start = source.indexOf(`if (!browser || language !== '${language}') return;`);
			expect(start).toBeGreaterThan(-1);
			return source.slice(start, source.indexOf('\n\t});\n', start));
		};
		const rustEffect = manifestEffect('RUST');
		const goEffect = manifestEffect('GO');
		// Legacy run-time keys must not override the workspace snapshot or a later pick.
		expect(rustEffect).not.toContain('readStoredValue');
		expect(goEffect).not.toContain('readStoredValue');
		expect(rustEffect).toMatch(
			/if \(!nextAvailableRustTargetTriples\.includes\(rustTargetTriple\)\) \{\s+rustTargetTriple = nextDefaultTargetTriple;\s+\}/
		);
		expect(rustEffect).toMatch(
			/if \(!availableRustTargetTriples\.includes\(rustTargetTriple\)\) \{\s+rustTargetTriple = 'wasm32-wasip1';\s+\}/
		);
		expect(goEffect).toMatch(
			/if \(!nextAvailableGoTargets\.includes\(goTarget\)\) \{\s+goTarget = nextDefaultGoTarget;\s+\}/
		);
		expect(goEffect).toMatch(
			/if \(!availableGoTargets\.includes\(goTarget\)\) \{\s+goTarget = 'wasip1\/wasm';\s+\}/
		);
		// Without a stored workspace snapshot, the legacy key still seeds the Rust target.
		expect(source).toMatch(/rustTargetTriple: restoredRustTarget/);
		expect(source).toMatch(/rustTargetTriple = restoredRustTarget;/);
	});

	it('locks language, rename, delete, reset, and import while a run or debug session is active', () => {
		const sliceFunction = (name: string) => {
			const start = source.indexOf(`function ${name}(`);
			expect(start).toBeGreaterThan(-1);
			return source.slice(start, source.indexOf('\n\t}\n', start));
		};
		expect(sliceFunction('handleLanguageChange')).toMatch(
			/if \(!workspaceInitialized \|\| runningMode\) return;/
		);
		expect(sliceFunction('openLanguageMenu')).toMatch(
			/if \(!workspaceInitialized \|\| runningMode\) return;/
		);
		expect(sliceFunction('chooseLanguage')).toMatch(
			/if \(workspaceInitialized && !runningMode\) switchLanguage\(nextLanguage\);/
		);
		expect(sliceFunction('renameActiveFile')).toMatch(/if \(!file \|\| runningMode\) return;/);
		expect(sliceFunction('deleteActiveFile')).toMatch(/if \(!file \|\| runningMode\) return;/);
		expect(sliceFunction('resetWorkspace')).toMatch(
			/^function resetWorkspace\(\) \{\s+if \(runningMode\) return;/
		);
		// Upload and drag-and-drop both import through importFiles.
		expect(sliceFunction('importFiles')).toMatch(
			/^function importFiles\(fileList: File\[\]\) \{\s+if \(runningMode\) \{\s+saveStatus = 'Stop the running program before importing files';\s+return;\s+\}/
		);
		// An import staged before Run must not replace the workspace once the run owns it.
		expect(sliceFunction('importFiles')).toMatch(
			/await stageWorkspaceImport\([\s\S]*?destination\.assertCurrent\(\);\s+(?:\/\/[^\n]+\n\s+)?if \(runningMode\) \{\s+saveStatus = 'Stop the running program before importing files';\s+return;\s+\}\s+let imported/
		);
		expect(source.match(/disabled=\{!workspaceInitialized \|\| !!runningMode\}/g)).toHaveLength(
			2
		);
		expect(source).toMatch(
			/aria-label="Upload files"[^>]*onclick=\{\(\) => fileInput\?\.click\(\)\}\s+disabled=\{!!runningMode\}/
		);
		for (const handler of ['renameActiveFile', 'deleteActiveFile', 'resetWorkspace']) {
			expect(source).toMatch(
				new RegExp(`onclick=\\{${handler}\\} disabled=\\{!!runningMode\\}`)
			);
		}
	});

	it('runs the active path and workspace captured before the LLDB preflight await', () => {
		const execStart = source.indexOf('function exec(enableDebug = false)');
		const execSource = source.slice(execStart, source.indexOf('\n\t}\n', execStart));
		const snapshot = execSource.indexOf('const runActivePath = activePath;');
		expect(snapshot).toBeGreaterThan(-1);
		// Tab switches and new files change activePath while the run is pending.
		expect(snapshot).toBeLessThan(execSource.indexOf('await import('));
		expect(execSource).toMatch(
			/const runWorkspaceFiles = files\s+\.filter\(\(file\) => isRuntimeWorkspacePath\(file\.path\)\)\s+\.map\(\(file\) => \(\{\s+path: file\.path,\s+content: file\.path === runActivePath \? codeToRun : file\.content\s+\}\)\);/
		);
		const runCall = execSource.slice(execSource.indexOf('await executeTerminalRun('));
		expect(runCall).toMatch(/activePath: runActivePath,\s+workspaceFiles: runWorkspaceFiles,/);
		expect(runCall).toMatch(/runWorkspaceFiles\.some\(/);
		expect(runCall).not.toMatch(/\bfiles\.(?:map|some)\(/);
	});

	it('closes the overlay explorer at the same 960px breakpoint the stylesheet uses', () => {
		const selectFileStart = source.indexOf('function selectFile(');
		const selectFileSource = source.slice(
			selectFileStart,
			source.indexOf('\n\t}\n', selectFileStart)
		);
		expect(source).toMatch(/const desktopExampleLayout = \$derived\(examplePaneWidth > 960\);/);
		expect(source).toMatch(
			/@media \(max-width: 960px\) \{[\s\S]*?\.workspace-sidebar \{\s+position: fixed;/
		);
		expect(selectFileSource).toMatch(/if \(!desktopExampleLayout\) sidebarOpen = false;/);
		expect(selectFileSource).not.toContain('compact');
		expect(source).toMatch(/sidebarOpen = value\?\.sidebarOpen \?\? desktopExampleLayout;/);
	});

	it('persists and forwards the selected C++ standard', () => {
		expect(source).toMatch(/cppVersion = \$state<CppVersion>\('CPP20'\),/);
		expect(source).toMatch(
			/const knownCppVersions = \[\s*'CPP98',\s*'CPP03',\s*'CPP11',\s*'CPP14',\s*'CPP17',\s*'CPP20',\s*'CPP23',\s*'CPP26'\s*\] as const;/s
		);
		expect(source).toMatch(/CPP: \(\) => \(\{ cppVersion \}\)/);
		expect(source).toMatch(/cppVersion,/);
		expect(source).toContain("cppVersion = value.cppVersion ?? 'CPP20';");
		expect(source).toMatch(/<select id="cpp-version" bind:value=\{cppVersion\}>/);
		expect(source).toMatch(
			/\{#each knownCppVersions as version \(version\)\}\s+<option value=\{version\}>\{cppVersionLabels\[version\]\}<\/option>\s+\{\/each\}/s
		);
	});

	it('exposes a browser debug hook that writes terminal stdin through the bound control', () => {
		expect(source).toMatch(
			/type WasmIdleDebugApi = \{\s+writeTerminalInput: \(text: string, eof\?: boolean\) => Promise<void>;\s+getEditorValue: \(\) => string;\s+setEditorValue: \(text: string\) => Promise<boolean>;\s+setWorkspaceFiles: \(files: WorkspaceFile\[], activePath\?: string\) => Promise<boolean>;\s+setBreakpoints: \(lines: number\[]\) => void;\s+getDebugState: \(\) => \{\s+paused: boolean;\s+pausedLine: number \| null;\s+sourcePath: string;\s+pausedSourcePath: string \| null;\s+sourceRevisionStale: boolean;\s+frameId: number \| null;\s+callStack: DebugFrame\[];\s+scopes: DebugScope\[];\s+variablesByReference: Array<\[number, DebugVariable\[]\]>;\s+\};\s+selectDebugFrame: \(frameId: number\) => Promise<boolean>;\s+loadDebugVariables: \(\s+variablesReference: number,\s+start\?: number,\s+count\?: number\s+\) => Promise<DebugVariable\[]>;\s+readDebugMemory: \(\s+memoryReference: string,\s+offset: number,\s+count: number\s*\) => Promise<\{\s+address\?: string;\s+data: number\[\];\s+unreadableBytes: number;\s+\} \| null>;\s+setPreloadedStdin: \(text: string\) => void;\s+\};/s
		);
		expect(source).toMatch(/let browserDebugHookVersion = 0;/);
		expect(source).toMatch(/const debugHookVersion = \+\+browserDebugHookVersion;/);
		expect(source).toMatch(/target\.__wasmIdleDebug = debugApi;/);
		expect(source).toMatch(
			/if \(browserDebugHookVersion === debugHookVersion\) delete target\.__wasmIdleDebug;/
		);
		expect(source).toMatch(/await terminal\.waitForInput\?\.\(\);/);
		expect(source).toMatch(/await terminal\.write\(text\);/);
		expect(source).toMatch(/if \(eof\) await terminal\.eof\?\.\(\);/);
		expect(source).toMatch(
			/getEditorValue\(\) \{\s+return editor\?\.getValue\(\) \|\| '';\s+\}/s
		);
		expect(source).toMatch(
			/async setEditorValue\(text: string\) \{\s+if \(!editor \|\| activeFileIsBinary\) return false;\s+editor\.setValue\(text\);\s+updateActiveContent\(text\);\s+await Promise\.resolve\(\);\s+return editor\.getValue\(\) === text && activeFile\?\.content === text;\s+\}/s
		);
		expect(source).toMatch(/setPreloadedStdin\(text: string\) \{\s+stdinInput = text;\s+\}/s);
		expect(source).toMatch(
			/setBreakpoints\(lines: number\[]\) \{\s+debug\.setBreakpoints\(lines\);\s+\}/s
		);
		expect(source).toMatch(
			/getDebugState\(\) \{[\s\S]*paused: debug\.paused,[\s\S]*pausedLine: debug\.pausedLine,[\s\S]*sourcePath: debug\.sourcePath,[\s\S]*pausedSourcePath: debug\.pausedSourcePath,[\s\S]*sourceRevisionStale: debug\.sourceRevisionStale,[\s\S]*frameId: debug\.frameId,[\s\S]*scopes: debug\.scopes\.map\([\s\S]*variablesByReference: Array\.from\(\s*debug\.variablesByReference,[\s\S]*\);\s+\}/s
		);
		expect(source).toMatch(
			/loadDebugVariables\(variablesReference: number, start\?: number, count\?: number\) \{\s+return debug\.loadVariableChildren\(variablesReference, start, count\);\s+\}/s
		);
		expect(source).toMatch(
			/selectDebugFrame\(frameId: number\) \{\s+return debug\.selectFrame\(frameId\);\s+\}/s
		);
		expect(source).toMatch(
			/readDebugMemory:\s*\(\s*memoryReference: string,\s*offset: number,\s*count: number\s*\) => Promise<\{\s*address\?: string;\s*data: number\[\];\s*unreadableBytes: number;\s*\} \| null>;/s
		);
		expect(source).toMatch(
			/async readDebugMemory\(memoryReference: string, offset: number, count: number\) \{\s+const memory = await debug\.readMemory\(memoryReference, offset, count\);\s+return memory \? \{ \.\.\.memory, data: Array\.from\(memory\.data\) \} : null;\s+\}/s
		);
		expect(source).toContain('writeDebugMemory: (');
		expect(source).toMatch(
			/return debug\.writeMemory\([\s\S]{0,160}Uint8Array\.from\(data\)[\s\S]{0,80}allowPartial/
		);
		expect(source).toMatch(/onclick=\{\(\) => selectDebugFrame\(frame\)\}/);
		expect(source).toMatch(/debug\.frameId === frame\.id &&\s+'debug-entry--current'/);
	});

	it('marks replaced non-active workspace sources stale during an active debug session', () => {
		expect(source).toMatch(
			/const previousWorkspaceFiles = new Map\(\s*files\.map\(\(file\) => \[file\.path, file\.content\]\)\s*\);/s
		);
		expect(source).toMatch(
			/const replacementWorkspaceFiles = new Map\(\s*sanitizedFiles\.map\(\(file\) => \[file\.path, file\.content\]\)\s*\);/s
		);
		expect(source).toMatch(
			/const replacedSourcePaths = new Set\(\s*\[\s*\.\.\.previousWorkspaceFiles\.keys\(\),\s*\.\.\.replacementWorkspaceFiles\.keys\(\)\s*\]\.filter\(\s*\(sourcePath\) => sourcePath !== nextActiveFilePath\s*\)\s*\);/s
		);
		expect(source).toMatch(
			/if \(\s*debug\.active &&\s*previousWorkspaceFiles\.get\(sourcePath\) !==\s*replacementWorkspaceFiles\.get\(sourcePath\)\s*\) \{\s*debug\.markSourceRevisionStale\(`\/workspace\/\$\{sourcePath\}`\);\s*\}/s
		);
	});

	it('keeps browser stdin helper wiring separate from the shared debug controller', () => {
		expect(source).not.toMatch(/terminalControl\?\.debugEvaluate/);
		expect(source).toMatch(/createDebugSessionController/);
	});

	it('keeps LSP opt-in and persists the toggle in workspace snapshots', () => {
		expect(source).toMatch(/lspEnabled = \$state\(true\),/);
		const snapshotStart = source.indexOf('function snapshot(');
		const snapshotBody = source.slice(snapshotStart, source.indexOf('\n\t}\n', snapshotStart));
		expect(snapshotBody).toMatch(/log,\s+lspEnabled,[\s\S]*version: 6,/);
		expect(source).toContain('lspEnabled = value.lspEnabled ?? true;');
		expect(source).toMatch(
			/<input id="lsp-toggle" type="checkbox" bind:checked=\{lspEnabled\} \/>/
		);
		expect(source).toMatch(
			/<Monaco[\s\S]*\{lspEnabled\}[\s\S]*clangdEnabled=\{clangdLspEnabled\}/s
		);
		expect(source).toMatch(/\{typescriptLspLibUrl\}/);
	});

	it('publishes upstream TinyGo without exposing unsupported target controls', () => {
		expect(applicationRuntimeAssets.tinygo?.moduleUrl).toContain('/wasm-tinygo/upstream.js?');
		expect(playgroundLanguages).toContain('TINYGO');
		expect(languageLabels.TINYGO).toBe('TinyGo');
		expect(source).not.toMatch(/TinyGoTarget|tinygoTarget|knownTinyGoTargets/);
		expectPlaygroundLanguage('GO');
		expectPlaygroundLanguage('TINYGO');
		expectPlaygroundLanguage('D');
		expectPlaygroundLanguage('CSHARP');
		expectPlaygroundLanguage('FSHARP');
		expectPlaygroundLanguage('VBNET');
		expectPlaygroundLanguage('ELIXIR');
		expectPlaygroundLanguage('ERLANG');
		expectPlaygroundLanguage('PROLOG');
		expectPlaygroundLanguage('GLEAM');
		expectPlaygroundLanguage('PERL');
		expectPlaygroundLanguage('PASCAL');
		expectPlaygroundLanguage('CLOJURESCRIPT');
		expectPlaygroundLanguage('FORTH');
		expectPlaygroundLanguage('J');
		expectPlaygroundLanguage('BQN');
		expectPlaygroundLanguage('JANET');
		expectPlaygroundLanguage('OCAML');
		expectPlaygroundLanguage('JAVASCRIPT');
		expectPlaygroundLanguage('TYPESCRIPT');
		expectPlaygroundLanguage('ASSEMBLYSCRIPT');
		expectPlaygroundLanguage('WAT');
		expectPlaygroundLanguage('LUA');
		expectPlaygroundLanguage('ZIG');
		expectPlaygroundLanguage('LISP');
		expectPlaygroundLanguage('RUBY');
		expectPlaygroundLanguage('HASKELL');
		expectPlaygroundLanguage('R');
		expectPlaygroundLanguage('OCTAVE');
		expectPlaygroundLanguage('SQLITE');
		expectPlaygroundLanguage('PHP');
		expect(source).toMatch(/\{#if argsHelpLanguages\.has\(language\)\}/);
		for (const argsLanguage of [
			'JAVA',
			'RUST',
			'GO',
			'TINYGO',
			'D',
			'CSHARP',
			'FSHARP',
			'VBNET',
			'PROLOG',
			'GLEAM',
			'PERL',
			'TCL',
			'AWK',
			'JAVASCRIPT',
			'TYPESCRIPT',
			'LUA',
			'ZIG',
			'LISP',
			'RUBY',
			'R',
			'OCTAVE',
			'PHP'
		] as const) {
			expect(argsHelpLanguages.has(argsLanguage)).toBe(true);
		}
		expect(source).not.toContain('id="tinygo-target"');
	});

	it('surfaces D through bundled LDC and Emscripten LLD browser assets', () => {
		expect(applicationRuntimeAssets.d?.moduleUrl).toContain('/wasm-d/index.js?');
		expectPlaygroundLanguage('D');
		expect(normalizeRequestedLanguage('d')).toBe('D');
		expect(normalizeRequestedLanguage('dlang')).toBe('D');
		expectEditorLanguage('D', 'd');
		expect(source).toMatch(/'.d': 'D'/);
		expect(source).toMatch(/D: 'main\.d'/);
		expect(source).toMatch(/D: 'd'/);
		expect(compilerDiagnosticLanguages.has('D')).toBe(true);
	});

	it('surfaces C#, F#, and VB.NET through wasm-dotnet runtime assets and the browser compiler', () => {
		expect(applicationRuntimeAssets.dotnet?.moduleUrl).toContain('/wasm-dotnet/index.js?');
		expect(source).not.toContain('dotnet' + 'Host' + 'CompileUrl');
		expectPlaygroundLanguage('CSHARP');
		expectPlaygroundLanguage('FSHARP');
		expectPlaygroundLanguage('VBNET');
		expect(normalizeRequestedLanguage('csharp')).toBe('CSHARP');
		expect(normalizeRequestedLanguage('c#')).toBe('CSHARP');
		expect(normalizeRequestedLanguage('cs')).toBe('CSHARP');
		expect(normalizeRequestedLanguage('fsharp')).toBe('FSHARP');
		expect(normalizeRequestedLanguage('f#')).toBe('FSHARP');
		expect(normalizeRequestedLanguage('fs')).toBe('FSHARP');
		expect(normalizeRequestedLanguage('vbnet')).toBe('VBNET');
		expect(normalizeRequestedLanguage('vb')).toBe('VBNET');
		expect(normalizeRequestedLanguage('visualbasic')).toBe('VBNET');
		expectEditorLanguage('CSHARP', 'csharp');
		expectEditorLanguage('FSHARP', 'fsharp');
		expectEditorLanguage('VBNET', 'vb');
		expect(source).toMatch(/'.vb': 'VBNET'/);
		expect(source).toMatch(/VBNET: 'Program\.vb'/);
		expect(source).toMatch(/VBNET: 'vbnet'/);
		expect(compilerDiagnosticLanguages.has('VBNET')).toBe(true);
		expect(source).toMatch(/migrateLegacyWorkspaceFile\(file, \{/);
		expect(source).not.toMatch(/isEditorDefaultSource\(content\)/);
		expect(source).not.toContain('api/dotnet');
	});

	it('surfaces JavaScript and TypeScript through the wasm-typescript runtime', () => {
		expect(applicationRuntimeAssets.typescript?.moduleUrl).toContain(
			'/wasm-typescript/index.js?'
		);
		expect(applicationRuntimeAssets.typescript?.libUrl).toContain(
			'/lsp/typescript-libs.json.gz?'
		);
		expectPlaygroundLanguage('JAVASCRIPT');
		expectPlaygroundLanguage('TYPESCRIPT');
		expect(normalizeRequestedLanguage('javascript')).toBe('JAVASCRIPT');
		expect(normalizeRequestedLanguage('js')).toBe('JAVASCRIPT');
		expect(normalizeRequestedLanguage('typescript')).toBe('TYPESCRIPT');
		expect(normalizeRequestedLanguage('ts')).toBe('TYPESCRIPT');
		expectEditorLanguage('JAVASCRIPT', 'javascript');
		expectEditorLanguage('TYPESCRIPT', 'typescript');
		expect(source).toMatch(/JAVASCRIPT: 'main\.js'/);
		expect(source).toMatch(/TYPESCRIPT: 'main\.ts'/);
		expect(source).toMatch(/JAVASCRIPT: 'javascript'/);
		expect(source).toMatch(/TYPESCRIPT: 'typescript'/);
	});

	it('surfaces AssemblyScript through the bundled browser compiler', () => {
		expect(applicationRuntimeAssets.assemblyscript?.moduleUrl).toContain(
			'/wasm-assemblyscript/runtime.mjs?'
		);
		expectPlaygroundLanguage('ASSEMBLYSCRIPT');
		expect(normalizeRequestedLanguage('assemblyscript')).toBe('ASSEMBLYSCRIPT');
		expect(normalizeRequestedLanguage('as')).toBe('ASSEMBLYSCRIPT');
		expectEditorLanguage('ASSEMBLYSCRIPT', 'typescript');
		expect(source).toMatch(/endsWith\('\.as\.ts'\)\) return 'ASSEMBLYSCRIPT'/);
		expect(source).toMatch(/ASSEMBLYSCRIPT: 'main\.as\.ts'/);
		expect(source).toMatch(/ASSEMBLYSCRIPT: 'assemblyscript'/);
	});

	it('surfaces WAT through the wasm-wat browser compiler contract', () => {
		expect(applicationRuntimeAssets.wat?.moduleUrl).toContain('/wasm-wat/index.js?');
		expectPlaygroundLanguage('WAT');
		expect(normalizeRequestedLanguage('wat')).toBe('WAT');
		expect(normalizeRequestedLanguage('wast')).toBe('WAT');
		expectEditorLanguage('WAT', 'wat');
		expect(source).toMatch(/'.wat': 'WAT'/);
		expect(source).toMatch(/WAT: 'main\.wat'/);
		expect(source).toMatch(/WAT: 'wat'/);
	});

	it('surfaces WASM through the binary WebAssembly runner contract', () => {
		expectPlaygroundLanguage('WASM');
		expect(normalizeRequestedLanguage('wasm')).toBe('WASM');
		expect(normalizeRequestedLanguage('wasm32')).toBe('WASM');
		expectEditorLanguage('WASM', 'wasm');
		expect(source).toMatch(/'.wasm': 'WASM'/);
		expect(source).toMatch(/WASM: 'main\.wasm'/);
		expect(source).toMatch(/WASM: 'wasm'/);
	});

	it('surfaces Lua through the wasm-lua browser runtime contract', () => {
		expect(applicationRuntimeAssets.lua?.moduleUrl).toContain('/wasm-lua/index.js?');
		expectPlaygroundLanguage('LUA');
		expect(normalizeRequestedLanguage('lua')).toBe('LUA');
		expectEditorLanguage('LUA', 'lua');
		expect(source).toMatch(/'.lua': 'LUA'/);
		expect(source).toMatch(/LUA: 'main\.lua'/);
		expect(source).toMatch(/LUA: 'lua'/);
	});

	it('surfaces BQN through the CBQN wasm worker runtime contract', () => {
		expect(applicationRuntimeAssets.bqn?.workerUrl).toContain('/wasm-bqn/runner-worker.js?');
		expectPlaygroundLanguage('BQN');
		expect(normalizeRequestedLanguage('bqn')).toBe('BQN');
		expectEditorLanguage('BQN', 'bqn');
		expect(source).toMatch(/'.bqn': 'BQN'/);
		expect(source).toMatch(/BQN: 'main\.bqn'/);
		expect(source).toMatch(/BQN: 'bqn'/);
	});

	it('surfaces Janet through the upstream Janet VM wasm worker runtime contract', () => {
		expect(applicationRuntimeAssets.janet?.workerUrl).toContain(
			'/wasm-janet/runner-worker.js?'
		);
		expectPlaygroundLanguage('JANET');
		expect(normalizeRequestedLanguage('janet')).toBe('JANET');
		expectEditorLanguage('JANET', 'janet');
		expect(source).toMatch(/'.janet': 'JANET'/);
		expect(source).toMatch(/JANET: 'main\.janet'/);
		expect(source).toMatch(/JANET: 'janet'/);
	});

	it('surfaces Hy through the shared Pyodide runtime', () => {
		expectPlaygroundLanguage('HY');
		expect(normalizeRequestedLanguage('hy')).toBe('HY');
		expect(normalizeRequestedLanguage('hylang')).toBe('HY');
		expectEditorLanguage('HY', 'clojure');
		expect(source).toMatch(/'.hy': 'HY'/);
		expect(source).toMatch(/HY: 'main\.hy'/);
		expect(source).toMatch(/HY: 'hy'/);
	});

	it('surfaces Coconut through the shared Pyodide runtime', () => {
		expectPlaygroundLanguage('COCONUT');
		expect(normalizeRequestedLanguage('coconut')).toBe('COCONUT');
		expect(normalizeRequestedLanguage('coco')).toBe('COCONUT');
		expectEditorLanguage('COCONUT', 'python');
		expect(source).toMatch(/'.coco': 'COCONUT'/);
		expect(source).toMatch(/COCONUT: 'main\.coco'/);
		expect(source).toMatch(/COCONUT: 'coconut'/);
	});

	it('surfaces Julia through the Julia wasm worker runtime contract', () => {
		expect(applicationRuntimeAssets.julia?.workerUrl).toContain(
			'/wasm-julia/runner-worker.js?'
		);
		expectPlaygroundLanguage('JULIA');
		expect(normalizeRequestedLanguage('julia')).toBe('JULIA');
		expect(normalizeRequestedLanguage('jl')).toBe('JULIA');
		expectEditorLanguage('JULIA', 'julia');
		expect(source).toMatch(/'.jl': 'JULIA'/);
		expect(source).toMatch(/JULIA: 'main\.jl'/);
		expect(source).toMatch(/JULIA: 'julia'/);
	});

	it('surfaces Nim through the Nim wasm compiler worker runtime contract', () => {
		expect(applicationRuntimeAssets.nim?.workerUrl).toContain('/wasm-nim/runner-worker.js?');
		expectPlaygroundLanguage('NIM');
		expect(normalizeRequestedLanguage('nim')).toBe('NIM');
		expect(normalizeRequestedLanguage('nimrod')).toBe('NIM');
		expectEditorLanguage('NIM', 'nim');
		expect(source).toMatch(/'.nim': 'NIM'/);
		expect(source).toMatch(/NIM: 'main\.nim'/);
		expect(source).toMatch(/NIM: 'nim'/);
	});

	it('surfaces Zig through bundled wasm compiler assets and the browser runtime', () => {
		expect(applicationRuntimeAssets.zig?.compilerUrl).toContain('/wasm-zig/zig_small.wasm.gz?');
		expect(applicationRuntimeAssets.zig?.stdlibUrl).toContain('/wasm-zig/std.tar.gz?');
		expectPlaygroundLanguage('ZIG');
		expect(normalizeRequestedLanguage('zig')).toBe('ZIG');
		expectEditorLanguage('ZIG', 'zig');
		expect(source).toMatch(/'.zig': 'ZIG'/);
		expect(source).toMatch(/ZIG: 'main\.zig'/);
		expect(source).toMatch(/ZIG: 'zig'/);
		expect(source).toMatch(/ZIG: \(\) => \(\{ zigTargetTriple: 'wasm32-wasi' \}\)/);
		expect(source).not.toContain('api/zig');
	});

	it('surfaces Lisp through the Puppy Scheme wasm compiler contract', () => {
		expect(applicationRuntimeAssets.lisp?.moduleUrl).toContain('/wasm-lisp/index.js?');
		expect(applicationRuntimeAssets.lisp?.manifestUrl).toContain(
			'/wasm-lisp/runtime-manifest.v2.json?'
		);
		expect(applicationRuntimeAssets.lisp?.manifestFingerprint).toMatch(/^[a-f0-9]{64}$/u);
		expectPlaygroundLanguage('LISP');
		expect(normalizeRequestedLanguage('lisp')).toBe('LISP');
		expect(normalizeRequestedLanguage('scheme')).toBe('LISP');
		expectEditorLanguage('LISP', 'lisp');
		expect(source).toMatch(/'.scm': 'LISP'/);
		expect(source).toMatch(/LISP: 'main\.scm'/);
		expect(source).toMatch(/LISP: 'lisp'/);
	});

	it('surfaces Ruby through the CRuby WebAssembly runtime contract', () => {
		expect(applicationRuntimeAssets.ruby?.splitStdlib).toBe(true);
		expect(applicationRuntimeAssets.ruby?.manifestUrl).toContain(
			'/wasm-ruby/runtime-manifest.v2.json?'
		);
		expect(applicationRuntimeAssets.ruby?.moduleUrl).toContain('/wasm-ruby/runtime.mjs.bin?');
		expect(applicationRuntimeAssets.ruby?.wasmUrl).toContain(
			'/wasm-ruby/assets/ruby_stdlib-D8-A_OuU.wasm.gz.bin?'
		);
		expectPlaygroundLanguage('RUBY');
		expect(normalizeRequestedLanguage('ruby')).toBe('RUBY');
		expect(normalizeRequestedLanguage('rb')).toBe('RUBY');
		expectEditorLanguage('RUBY', 'ruby');
		expect(source).toMatch(/'.rb': 'RUBY'/);
		expect(source).toMatch(/RUBY: 'main\.rb'/);
		expect(source).toMatch(/RUBY: 'ruby'/);
	});

	it('surfaces Haskell through the ghc-in-browser wasm compiler contract', () => {
		expect(applicationRuntimeAssets.haskell?.moduleUrl).toContain('/wasm-haskell/dyld.mjs?');
		expect(applicationRuntimeAssets.haskell?.rootfsUrl).toContain(
			'/wasm-haskell/rootfs.tar.zst?'
		);
		expect(applicationRuntimeAssets.haskell?.bsdtarUrl).toContain('/wasm-haskell/bsdtar.wasm?');
		expectPlaygroundLanguage('HASKELL');
		expect(normalizeRequestedLanguage('haskell')).toBe('HASKELL');
		expect(normalizeRequestedLanguage('hs')).toBe('HASKELL');
		expectEditorLanguage('HASKELL', 'haskell');
		expect(source).toMatch(/'.hs': 'HASKELL'/);
		expect(source).toMatch(/HASKELL: 'main\.hs'/);
		expect(source).toMatch(/HASKELL: 'haskell'/);
		expect(argsHelpLanguages.has('HASKELL')).toBe(false);
		expect(source).toMatch(/<span>\{argsLabel\}<\/span>/);
	});

	it('surfaces R through the bundled webR runtime contract', () => {
		expect(applicationRuntimeAssets.r?.baseUrl).toMatch(/^\/wasm-idle\/webr\/[a-f0-9]+\/$/u);
		expectPlaygroundLanguage('R');
		expect(normalizeRequestedLanguage('r')).toBe('R');
		expectEditorLanguage('R', 'r');
		expect(source).toMatch(/'.r': 'R'/);
		expect(source).toMatch(/R: 'main\.R'/);
		expect(source).toMatch(/R: 'r'/);
	});

	it('surfaces Octave through the bundled GNU Octave wasm runtime contract', () => {
		expect(applicationRuntimeAssets.octave?.workerUrl).toContain(
			'/wasm-octave/runner-worker.js?'
		);
		expect(applicationRuntimeAssets.octave?.manifestUrl).toContain(
			'/wasm-octave/runtime/runtime-manifest.v1.json?'
		);
		expectPlaygroundLanguage('OCTAVE');
		expect(normalizeRequestedLanguage('octave')).toBe('OCTAVE');
		expect(normalizeRequestedLanguage('matlab')).toBe('OCTAVE');
		expectEditorLanguage('OCTAVE', 'octave');
		expect(source).toMatch(/'.m': 'OCTAVE'/);
		expect(source).toMatch(/OCTAVE: 'main\.m'/);
		expect(source).toMatch(/OCTAVE: 'octave'/);
	});

	it('surfaces SQLite through the bundled sql.js worker runtime contract', () => {
		expect(applicationRuntimeAssets.sqlite?.moduleUrl).toContain('/wasm-sqlite/runtime.mjs?');
		expectPlaygroundLanguage('SQLITE');
		expect(normalizeRequestedLanguage('sqlite')).toBe('SQLITE');
		expect(normalizeRequestedLanguage('sql')).toBe('SQLITE');
		expectEditorLanguage('SQLITE', 'sql');
		expect(source).toMatch(/'.sql': 'SQLITE'/);
		expect(source).toMatch(/'.sqlite': 'SQLITE'/);
		expect(source).toMatch(/SQLITE: 'main\.sql'/);
		expect(source).toMatch(/SQLITE: 'sqlite'/);
	});

	it('surfaces PostgreSQL through the bundled PGlite worker runtime contract', () => {
		expect(applicationRuntimeAssets.postgresql?.moduleUrl).toContain(
			'/wasm-postgresql/runtime.mjs?'
		);
		expectPlaygroundLanguage('POSTGRESQL');
		expect(normalizeRequestedLanguage('postgresql')).toBe('POSTGRESQL');
		expect(normalizeRequestedLanguage('pgsql')).toBe('POSTGRESQL');
		expectEditorLanguage('POSTGRESQL', 'pgsql');
		expect(source).toMatch(/'.pgsql': 'POSTGRESQL'/);
		expect(source).toMatch(/POSTGRESQL: 'main\.sql'/);
		expect(source).toMatch(/POSTGRESQL: 'postgresql'/);
	});

	it('surfaces DuckDB through the bundled DuckDB-Wasm worker runtime contract', () => {
		expect(applicationRuntimeAssets.duckdb?.moduleUrl).toContain('/wasm-duckdb/runtime.mjs?');
		expectPlaygroundLanguage('DUCKDB');
		expect(normalizeRequestedLanguage('duckdb')).toBe('DUCKDB');
		expectEditorLanguage('DUCKDB', 'sql');
		expect(source).toMatch(/'.duckdb': 'DUCKDB'/);
		expect(source).toMatch(/DUCKDB: 'main\.duckdb'/);
		expect(source).toMatch(/DUCKDB: 'duckdb'/);
		expect(editorOnlyLanguages.has('DUCKDB')).toBe(false);
	});

	it('surfaces V through the V compiler llvm-core runtime contract', () => {
		expect(applicationRuntimeAssets.v?.baseUrl).toBe('/wasm-idle/wasm-v/');
		expectPlaygroundLanguage('V');
		expect(normalizeRequestedLanguage('vlang')).toBe('V');
		expect(source).toMatch(/'.v': 'V'/);
		expect(source).toMatch(/V: 'main\.v'/);
		expect(source).toMatch(/V: 'v'/);
		expect(editorOnlyLanguages.has('V')).toBe(false);
	});

	it('surfaces COBOL through the GnuCOBOL llvm-core runtime contract', () => {
		expect(applicationRuntimeAssets.cobol?.baseUrl).toBe('/wasm-idle/wasm-cobol/');
		expectPlaygroundLanguage('COBOL');
		expect(normalizeRequestedLanguage('cobol')).toBe('COBOL');
		expect(normalizeRequestedLanguage('gnucobol')).toBe('COBOL');
		expect(source).toMatch(/'.cob': 'COBOL'/);
		expect(source).toMatch(/COBOL: 'main\.cob'/);
		expect(source).toMatch(/COBOL: 'cobol'/);
		expect(editorOnlyLanguages.has('COBOL')).toBe(false);
	});

	it('surfaces editor-only LSP workspaces', () => {
		expect(applicationRuntimeAssets.fortran?.analyzerUrl).toContain(
			'/wasm-fortran/analyzer.js?'
		);
		expectPlaygroundLanguage('FORTRAN');
		expect(editorOnlyLanguages.has('FORTRAN')).toBe(false);
		for (const [language, label] of [
			['GRAPHQL', 'GraphQL'],
			['JSON', 'JSON'],
			['YAML', 'YAML'],
			['TOML', 'TOML'],
			['HTML', 'HTML'],
			['CSS', 'CSS'],
			['MARKDOWN', 'Markdown']
		] as const) {
			expectPlaygroundLanguage(language);
			expect(languageLabels[language]).toBe(label);
		}
		expect(editorOnlyLanguages.has('GRAPHQL')).toBe(false);
		for (const language of ['JSON', 'YAML', 'TOML', 'HTML', 'CSS', 'MARKDOWN'] as const) {
			expect(editorOnlyLanguages.has(language)).toBe(true);
		}
		expect(source).toMatch(
			/const executionAvailable = \$derived\(\s*!editorOnlyLanguages\.has\(language\) && !executionUnavailableReason\s*\);/
		);
		expect(source).toMatch(/if \(!executionAvailable\) return Promise\.resolve\(\);/);
		expect(normalizeRequestedLanguage('fortran')).toBe('FORTRAN');
		expect(normalizeRequestedLanguage('graphql')).toBe('GRAPHQL');
		expect(normalizeRequestedLanguage('json')).toBe('JSON');
		expect(normalizeRequestedLanguage('jsonc')).toBe('JSON');
		expect(normalizeRequestedLanguage('yaml')).toBe('YAML');
		expect(normalizeRequestedLanguage('yml')).toBe('YAML');
		expect(normalizeRequestedLanguage('toml')).toBe('TOML');
		expect(normalizeRequestedLanguage('html')).toBe('HTML');
		expect(normalizeRequestedLanguage('htm')).toBe('HTML');
		expect(normalizeRequestedLanguage('css')).toBe('CSS');
		expect(normalizeRequestedLanguage('markdown')).toBe('MARKDOWN');
		expect(normalizeRequestedLanguage('md')).toBe('MARKDOWN');
		expect(source).toMatch(/FORTRAN: 'main\.f'/);
		expect(source).toMatch(/GRAPHQL: 'main\.graphql'/);
		expect(source).toMatch(/JSON: 'main\.json'/);
		expect(source).toMatch(/YAML: 'main\.yaml'/);
		expect(source).toMatch(/TOML: 'main\.toml'/);
		expect(source).toMatch(/HTML: 'index\.html'/);
		expect(source).toMatch(/CSS: 'styles\.css'/);
		expect(source).toMatch(/MARKDOWN: 'README\.md'/);
		expect(source).toMatch(/'.json': 'JSON'/);
		expect(source).toMatch(/'.jsonc': 'JSON'/);
		expect(source).toMatch(/'.yaml': 'YAML'/);
		expect(source).toMatch(/'.yml': 'YAML'/);
		expect(source).toMatch(/'.toml': 'TOML'/);
		expect(source).toMatch(/'.html': 'HTML'/);
		expect(source).toMatch(/'.htm': 'HTML'/);
		expect(source).toMatch(/'.css': 'CSS'/);
		expect(source).toMatch(/'.md': 'MARKDOWN'/);
		expect(source).toMatch(/'.markdown': 'MARKDOWN'/);
	});

	it('surfaces PHP through the php-wasm browser runtime contract', () => {
		expect(applicationRuntimeAssets.php?.moduleUrl).toContain('/wasm-php/startup.mjs?');
		expectPlaygroundLanguage('PHP');
		expect(normalizeRequestedLanguage('php')).toBe('PHP');
		expectEditorLanguage('PHP', 'php');
		expect(source).toMatch(/'.php': 'PHP'/);
		expect(source).toMatch(/PHP: 'main\.php'/);
		expect(source).toMatch(/PHP: 'php'/);
	});

	it('surfaces Elixir through the shared language selector and Popcorn runtime', () => {
		expect(applicationRuntimeAssets.elixir?.bundleUrl).toContain('/wasm-elixir/bundle.avm?');
		expectPlaygroundLanguage('ELIXIR');
		expect(normalizeRequestedLanguage('elixir')).toBe('ELIXIR');
		expectEditorLanguage('ELIXIR', 'elixir');
	});

	it('surfaces Erlang through the shared language selector and Popcorn runtime', () => {
		expect(applicationRuntimeAssets.erlang?.bundleUrl).toContain('/wasm-elixir/bundle.avm?');
		expectPlaygroundLanguage('ERLANG');
		expect(normalizeRequestedLanguage('erlang')).toBe('ERLANG');
		expect(normalizeRequestedLanguage('erl')).toBe('ERLANG');
		expect(source).toMatch(/'.erl': 'ERLANG'/);
		expect(source).toMatch(/ERLANG: 'main\.erl'/);
		expect(source).toMatch(/ERLANG: 'erlang'/);
		expectEditorLanguage('ERLANG', 'erlang');
	});

	it('surfaces Prolog, Gleam, and Perl through static wasm worker runtime contracts', () => {
		expect(applicationRuntimeAssets.prolog?.workerUrl).toContain(
			'/wasm-prolog/runner-worker.js?'
		);
		expect(applicationRuntimeAssets.gleam?.workerUrl).toContain(
			'/wasm-gleam/runner-worker.js?'
		);
		expect(applicationRuntimeAssets.perl?.workerUrl).toContain('/wasm-perl/runner-worker.js?');
		expectPlaygroundLanguage('PROLOG');
		expectPlaygroundLanguage('GLEAM');
		expectPlaygroundLanguage('PERL');
		expect(normalizeRequestedLanguage('prolog')).toBe('PROLOG');
		expect(normalizeRequestedLanguage('swipl')).toBe('PROLOG');
		expect(normalizeRequestedLanguage('swi')).toBe('PROLOG');
		expect(normalizeRequestedLanguage('gleam')).toBe('GLEAM');
		expect(normalizeRequestedLanguage('grain')).toBe('GRAIN');
		expect(normalizeRequestedLanguage('perl')).toBe('PERL');
		expect(source).toMatch(/'.prolog': 'PROLOG'/);
		expect(source).toMatch(/'.pro': 'PROLOG'/);
		expect(source).toMatch(/'.gleam': 'GLEAM'/);
		expect(source).toMatch(/'.gr': 'GRAIN'/);
		expect(source).toMatch(/'.pl': 'PERL'/);
		expect(source).toMatch(/PROLOG: 'main\.prolog'/);
		expect(source).toMatch(/GLEAM: 'main\.gleam'/);
		expect(source).toMatch(/GRAIN: 'main\.gr'/);
		expect(source).toMatch(/PERL: 'main\.pl'/);
		expect(source).toMatch(/PROLOG: 'prolog'/);
		expect(source).toMatch(/GLEAM: 'gleam'/);
		expect(source).toMatch(/GRAIN: 'grain'/);
		expect(source).toMatch(/PERL: 'perl'/);
	});

	it('surfaces OCaml through the shared language selector and backend selector', () => {
		expect(source).toMatch(/ocamlBackend = \$state<OcamlBackend>\('wasm'\),/);
		expect(source).toMatch(/ocamlWasmBinaryenMode = \$state<OcamlWasmBinaryenMode>\('fast'\),/);
		expect(source).toMatch(/localStorage\.setItem\('ocamlBackend', ocamlBackend\);/);
		expect(source).toMatch(
			/localStorage\.setItem\('ocamlWasmBinaryenMode', ocamlWasmBinaryenMode\);/
		);
		expect(source).toMatch(/ocamlBackend: restoredOcamlBackend/);
		expect(source).toMatch(/ocamlWasmBinaryenMode: restoredBinaryenMode/);
		expect(source).toMatch(/ocamlBackend = restoredOcamlBackend;/);
		expect(source).toMatch(/ocamlWasmBinaryenMode = restoredBinaryenMode;/);
		expect(source).toMatch(
			/restoredOcamlBackend === 'js' \|\| restoredOcamlBackend === 'wasm'/
		);
		expect(source).toMatch(
			/restoredBinaryenMode === 'fast' \|\| restoredBinaryenMode === 'full'/
		);
		expectEditorLanguage('OCAML', 'ocaml');
		expect(source).toMatch(/OCAML: \(\) => \(\{ ocamlBackend, ocamlWasmBinaryenMode \}\)/);
		expect(source).toMatch(/<select id="ocaml-backend" bind:value=\{ocamlBackend\}>/);
		expect(source).toMatch(
			/<select id="ocaml-binaryen-mode" bind:value=\{ocamlWasmBinaryenMode\}>/
		);
		expect(source).toMatch(/<option value="wasm">wasm_of_ocaml<\/option>/);
		expect(source).toMatch(/<option value="js">js_of_ocaml<\/option>/);
		expect(source).toMatch(/<option value="fast">Binaryen fast<\/option>/);
		expect(source).toMatch(/<option value="full">Binaryen full<\/option>/);
	});

	it('renders retained watch subtrees in history without requesting live children', () => {
		expect(source).toMatch(
			/\{:else if debugLanguage && breakpointEditOpen\}\s*<section class="debug-panel">\s*\{@render breakpointEditor\(\)\}/u
		);
		expect(source).toContain(
			'onEditBreakpoint={debugLanguage ? editDebugBreakpoint : undefined}'
		);
		const historyStart = source.indexOf('<summary>Recent stops (');
		const historyPanel = source.slice(historyStart, source.indexOf('</details>', historyStart));
		const watchMarkup = historyPanel.match(
			/\{#each debug\.selectedHistory\.watches as watch \(watch\.expression\)\}([\s\S]*?)\{\/each\}/u
		)?.[1];
		expect(watchMarkup).toBeTruthy();
		const tree = watchMarkup!.match(
			/\{#if ([^}]+)\}[\s\S]*?\{@render debugSnapshotRows\(([^)]+)\)\}/u
		);
		expect(tree).toBeTruthy();
		const children = Object.freeze([
			Object.freeze({ name: '[0]', value: '7', children: Object.freeze([]) })
		]);
		for (const [watch, visible] of [
			[{ expression: 'scalar', value: '3' }, false],
			[{ expression: 'empty', value: 'size=0', node: { children: [] } }, false],
			[{ expression: 'items', value: 'size=1', node: { children } }, true]
		] as const) {
			expect(runInNewContext(`Boolean(${tree![1]})`, { watch })).toBe(visible);
			if (visible) expect(runInNewContext(tree![2], { watch })).toBe(children);
		}
		expect(watchMarkup).not.toMatch(
			/variablesReference|memoryReference|debug\.(?:loadVariableChildren|loadMoreVariablePath|expandVariable)\s*\(/u
		);
	});

	it('keeps the workspace resizable and shows debug panels for active sessions or retained history', () => {
		expect(() =>
			compile(layoutSource, {
				filename: 'src/routes/+layout.svelte',
				generate: 'client'
			})
		).not.toThrow();
		expect(source).toMatch(
			/examplePaneWidth = \$state\(0\),\s+terminalPaneWidth = \$state<number \| null>\(null\),\s+resizingPane = \$state\(false\);/s
		);
		expect(source).toMatch(/const desktopExampleLayout = \$derived\(examplePaneWidth > 960\);/);
		expect(source).toMatch(/const terminalPanePixelWidth = \$derived\.by\(\(\) => \{/);
		const debugShellCondition = source.match(
			/\{#if\s+([^}]+)\}\s*<section\s+class=\{\[\s*'debug-shell'/s
		)?.[1];
		expect(debugShellCondition).toBeDefined();
		for (const debugLanguage of [null, { id: 'cpp' }]) {
			for (const active of [false, true]) {
				for (const history of [[], [{ id: 1 }]]) {
					expect(
						runInNewContext(`Boolean(${debugShellCondition})`, {
							debugLanguage,
							debug: { active, history }
						})
					).toBe(Boolean(debugLanguage && (active || history.length > 0)));
				}
			}
		}
		const historyStart = source.indexOf('<summary>Recent stops (');
		expect(historyStart).toBeGreaterThan(0);
		const historyPanel = source.slice(historyStart, source.indexOf('</details>', historyStart));
		expect(historyPanel).toContain('debug.selectedHistory.variables');
		expect(historyPanel).toContain('debug.selectedHistory.watches');
		expect(historyPanel).toContain('debug.selectHistory(stop.id)');
		expect(historyPanel).toContain('debug.selectHistory(null)');
		expect(historyPanel).toContain('Execution controls apply to the current stop.');
		const snapshotStart = source.indexOf('{#snippet debugSnapshotRows(');
		expect(snapshotStart).toBeGreaterThan(0);
		const snapshotRows = source.slice(
			snapshotStart,
			source.indexOf('{/snippet}', snapshotStart)
		);
		expect(snapshotRows).toContain('node.value');
		for (const recordedView of [historyPanel, snapshotRows]) {
			expect(recordedView).not.toMatch(
				/debug\.(?:loadVariableChildren|loadMoreVariablePath|expandVariable|readMemory|writeMemory|selectFrame|sendCommand)\s*\(/
			);
		}
		expect(source).toMatch(/class="panel-resizer"/);
		expect(source).toMatch(/role="separator"/);
		expect(source).toMatch(/onpointerdown=\{\(event\) => \{/);
		expect(source).toMatch(/onkeydown=\{\(event\) => \{/);
		expect(source).toMatch(/height: 100dvh;/);
		expect(source).toMatch(
			/@media \(max-width: 960px\) \{\s+\.ide \{\s+height: auto;\s+min-height: 100vh;\s+min-height: 100dvh;/s
		);
		expect(source).toMatch(
			/<div\s+class:panel-resizer--active=\{resizingPane\}\s+class="panel-resizer"/s
		);
		// A focusable pane splitter is a separator whose orientation is the divider's own (vertical).
		expect(source).toMatch(
			/class="panel-resizer"\s+role="separator"\s+aria-label="Resize example panes"\s+aria-orientation="vertical"/
		);
		expect(source).toMatch(
			/aria-valuenow=\{desktopExampleLayout\s+\? \(terminalPanePixelWidth \?\? undefined\)/
		);
		expect(source).not.toContain('role="slider"');
		expect(source).toMatch(/breakpoints=\{debug\.effectiveBreakpoints\}/);
		expect(source).toMatch(/onCursorLineChange=\{debug\.setCursorLine\}/);
		expect(source).toContain('debug.setBreakpoints(lines, { preserveDisabled: true })');
		expect(source).toMatch(/onRunToCursor=\{runToCursorWhileDataBreakpointIdle\}/);
		expect(layoutSource).toMatch(
			/:global\(html\),\s+:global\(body\) \{\s+margin: 0;\s+min-height: 100%;\s+\}/s
		);
		expect(layoutSource).toMatch(
			/:global\(body\) \{\s+min-height: 100vh;\s+min-height: 100dvh;\s+\}/s
		);
		expect(layoutSource).toMatch(/let \{ children \} = \$props\(\);/);
		expect(layoutSource).toMatch(/\{@render children\(\)\}/);
	});

	it('keys recursive call stack entries by index so duplicate frames still render', () => {
		expect(source).toMatch(
			/\{#each debug\.callStack as frame, index \(`\$\{frame\.functionName\}:\$\{frame\.line\}:\$\{index\}`\)\}/
		);
	});

	it('keeps icon ligatures out of accessible names and labels every form control', () => {
		const markup = source.slice(source.indexOf('</script>'), source.indexOf('<style'));
		const iconTags = markup.match(/<span\b[^>]*\bmaterial-symbols-outlined\b[^>]*>/g) ?? [];
		expect(iconTags.length).toBeGreaterThan(0);
		// Otherwise buttons read as "save Save" and selects as "conversion_path".
		expect(iconTags.filter((tag) => !tag.includes('aria-hidden="true"'))).toEqual([]);
		expect(markup).toMatch(
			/<span class="visually-hidden">C\+\+ standard<\/span>\s+<select id="cpp-version"/
		);
		expect(markup).toMatch(
			/<span class="visually-hidden">Rust target<\/span>\s+<select id="rust-target-triple"/
		);
		expect(markup).toMatch(
			/<span class="visually-hidden">Go target<\/span>\s+<select id="go-target"/
		);
		expect(markup).toMatch(
			/<span class="visually-hidden">OCaml backend<\/span>\s+<select id="ocaml-backend"/
		);
		expect(markup).toMatch(
			/<span class="visually-hidden">Binaryen mode<\/span>\s+<select id="ocaml-binaryen-mode"/
		);
		expect(markup).toMatch(
			/<textarea\s+bind:value=\{stdinInput\}\s+aria-label="Preloaded stdin"/
		);
	});

	it('does not announce the autosave indicator on every edit', () => {
		const saveState = source.match(
			/<span\s+class="save-state save-state--\{workspaceSaveState\.phase\}"[^>]*>/
		)?.[0];
		expect(saveState).toBeTruthy();
		expect(saveState).not.toMatch(/role=|aria-live=/);
		// Save failures and cross-tab conflicts are announced through dedicated alert banners.
		expect(source).toMatch(
			/\{(?:#if|:else if) workspaceSaveState\.phase === 'error'\}\s+<div class="workspace-save-error" role="alert">/
		);
		expect(source).toMatch(
			/\{(?:#if|:else if) workspaceSaveState\.phase === 'conflict'\}\s+<div class="workspace-save-error" role="alert">/
		);
	});
});
