import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readBufferedStdin } from './stdinBuffer';
import { readDebugCommand } from './debugMailbox';
import { TEAVM_RUNTIME_ASSET_NAMES, TEAVM_RUNTIME_ASSET_RECEIPTS } from '@wasm-idle/core';

const workerInstances: MockWorker[] = [];
let suppressAutoLoadAck = false;
let onPostMessage: ((worker: MockWorker, message: any) => void) | null = null;
let onWorkerConstruct: (() => void) | null = null;

const emitAllJavaAssetProgress = (
	handler: ((event: MessageEvent<any>) => void) | null | undefined
) => {
	for (const asset of TEAVM_RUNTIME_ASSET_NAMES) {
		handler?.({ data: { assetProgress: { asset, loaded: 1, total: 1 } } } as MessageEvent<any>);
	}
};

class MockWorker {
	onmessage: ((event: MessageEvent<any>) => void) | null = null;
	onerror: ((event: ErrorEvent) => void) | null = null;
	onmessageerror: ((event: MessageEvent<any>) => void) | null = null;
	postMessage = vi.fn((message: any) => {
		if (onPostMessage) {
			onPostMessage(this, message);
			return;
		}
		if (message.load) {
			if (suppressAutoLoadAck) return;
			queueMicrotask(() => this.onmessage?.({ data: { load: true } } as MessageEvent<any>));
			return;
		}
		if (message.prepare) {
			queueMicrotask(() => {
				this.onmessage?.({
					data: {
						diagnostic: {
							fileName: 'Main.java',
							lineNumber: 2,
							columnNumber: 5,
							severity: 'warning',
							message: 'unused import'
						}
					}
				} as MessageEvent<any>);
				this.onmessage?.({ data: { results: true, buffer: true } } as MessageEvent<any>);
			});
			return;
		}
		queueMicrotask(() =>
			this.onmessage?.({
				data: { output: 'sum=10\n', results: true, buffer: true }
			} as MessageEvent<any>)
		);
	});
	terminate = vi.fn();

	constructor() {
		workerInstances.push(this);
		onWorkerConstruct?.();
	}
}

vi.mock('$lib/playground/worker/java?worker', () => ({
	default: MockWorker
}));

import Java from './java';

describe('TeaVM Java sandbox', () => {
	it('applies nonsticky run cache overrides only after the busy guard', async () => {
		const sandbox = new Java();
		await sandbox.load({ rootUrl: '/', persistentCache: { enabled: true, maxBytes: 4096 } });
		const select = vi.spyOn(sandbox.assetBridge!, 'setExecutionPersistentCache');
		onPostMessage = () => undefined;
		const code = 'public class Main { public static void main(String[] args) {} }';
		const pending = sandbox.run(code, false, false, undefined, [], { persistentCache: false });
		await expect(
			sandbox.run(code, false, false, undefined, [], { persistentCache: { enabled: true } })
		).rejects.toMatchObject({ code: 'busy' });
		expect(select).toHaveBeenCalledOnce();
		expect(select.mock.results.at(-1)?.value).toMatchObject({ enabled: false, maxBytes: 4096 });
		workerInstances[0].onmessage?.({ data: { results: true } } as MessageEvent);
		await pending;
		onPostMessage = null;
		await sandbox.run(code, false);
		expect(select.mock.results.at(-1)?.value).toMatchObject({ enabled: true, maxBytes: 4096 });
		await sandbox.dispose();
	});
	beforeEach(() => {
		workerInstances.length = 0;
		suppressAutoLoadAck = false;
		onPostMessage = null;
		onWorkerConstruct = null;
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it('loads the TeaVM worker and resolves prepare/run messages', async () => {
		const sandbox = new Java();
		const outputs: string[] = [];
		const diagnostics: any[] = [];
		const code = `public class Main {
    static boolean isEven(int value) {
        return value == 0 || isOdd(value - 1);
    }

    static boolean isOdd(int value) {
        return value != 0 && isEven(value - 1);
    }

    public static void main(String[] args) {
        int left = 3, right = 7;
        System.out.println((left + right) + ":" + isEven(left + right));
    }
}`;

		sandbox.output = (chunk: string) => outputs.push(chunk);
		sandbox.oncompilerdiagnostic = (diagnostic) => diagnostics.push(diagnostic);

		await sandbox.load('/absproxy/5173');
		await expect(sandbox.run(code, true)).resolves.toBe(true);
		await expect(
			sandbox.run(code, false, true, undefined, ['one', 'two'], { stdin: '4\n6\n' })
		).resolves.toBe(true);

		expect(workerInstances).toHaveLength(1);
		expect(workerInstances[0].postMessage).toHaveBeenNthCalledWith(
			1,
			expect.objectContaining({
				load: true,
				assets: expect.objectContaining({
					baseUrl: expect.stringMatching(
						/^http:\/\/localhost(?::\d+)?\/absproxy\/5173\/teavm\/$/
					),
					useAssetBridge: true
				})
			})
		);
		expect(workerInstances[0].postMessage).toHaveBeenNthCalledWith(
			2,
			expect.objectContaining({
				prepare: true,
				code,
				args: [],
				hasExplicitStdin: false,
				activePath: 'Main.java',
				workspaceFiles: []
			})
		);
		expect(workerInstances[0].postMessage).toHaveBeenNthCalledWith(
			3,
			expect.objectContaining({
				prepare: false,
				code,
				args: ['one', 'two'],
				stdin: '4\n6\n',
				hasExplicitStdin: true,
				activePath: 'Main.java',
				workspaceFiles: []
			})
		);
		expect(outputs).toContain('sum=10\n');
		expect(diagnostics).toEqual([
			{
				fileName: 'Main.java',
				lineNumber: 2,
				columnNumber: 5,
				severity: 'warning',
				message: 'unused import'
			}
		]);
	});

	it('rejects an over-limit TeaVM receipt before creating a worker', async () => {
		const sandbox = new Java();

		await expect(
			sandbox.load('/absproxy/5173', '', true, [], {
				limits: { maxAssetBytes: 4_000_000 }
			})
		).rejects.toMatchObject({
			name: 'AssetTooLargeError',
			code: 'asset-too-large',
			runtimeId: 'JAVA',
			actual: TEAVM_RUNTIME_ASSET_RECEIPTS['compiler.wasm'].bytes,
			limit: 4_000_000
		});
		expect(workerInstances).toHaveLength(0);
	});

	it('terminates Java output before exceeding the cumulative UTF-8 byte limit', async () => {
		const sandbox = new Java();
		const output = vi.fn();
		sandbox.output = output;
		await sandbox.load('/absproxy/5173');
		const worker = workerInstances[0];
		worker.postMessage.mockImplementationOnce(() => undefined);
		const running = sandbox.run('class Main {}', false, true, undefined, [], {
			limits: { maxOutputBytes: 5 }
		});
		const staleHandler = worker.onmessage;

		staleHandler?.({ data: { output: 'é' } } as MessageEvent<any>);
		staleHandler?.({ data: { output: '🙂' } } as MessageEvent<any>);

		await expect(running).rejects.toMatchObject({
			name: 'OutputLimitError',
			code: 'output-limit',
			phase: 'execute',
			runtimeId: 'JAVA',
			actual: 6,
			limit: 5
		});
		expect(output).toHaveBeenCalledOnce();
		expect(output).toHaveBeenCalledWith('é');
		expect(output).not.toHaveBeenCalledWith('🙂');
		expect(worker.terminate).toHaveBeenCalledOnce();
		expect(sandbox.worker).toBeUndefined();
		expect(sandbox.assetBridge).toBeNull();

		staleHandler?.({ data: { output: 'stale\n', results: true } } as MessageEvent<any>);
		expect(output).not.toHaveBeenCalledWith('stale\n');

		await sandbox.load('/absproxy/5173');
		await expect(sandbox.run('class Main {}', false)).resolves.toBe(true);
		expect(workerInstances).toHaveLength(2);
	});

	it('detaches Java host state before output-limit disposal aborts asset loaders', async () => {
		const sandbox = new Java();
		let loaderSignal: AbortSignal | undefined;
		let workerSeenDuringAbort: Worker | undefined;
		let bridgeSeenDuringAbort: typeof sandbox.assetBridge | undefined;
		let replacement: Promise<void> | undefined;
		const loader = vi.fn(({ signal }: { signal?: AbortSignal }) => {
			loaderSignal = signal;
			signal?.addEventListener(
				'abort',
				() => {
					workerSeenDuringAbort = sandbox.worker;
					bridgeSeenDuringAbort = sandbox.assetBridge;
					replacement = sandbox.load('/replacement/');
				},
				{ once: true }
			);
			return new Promise<never>(() => undefined);
		});

		await sandbox.load({ java: { loader } });
		const retiredWorker = workerInstances[0];
		const retiredBridge = sandbox.assetBridge;
		retiredWorker.postMessage.mockImplementationOnce(() => undefined);
		const running = sandbox.run('class Main {}', false, true, undefined, [], {
			limits: { maxOutputBytes: 1 }
		});
		const staleHandler = retiredWorker.onmessage;
		staleHandler?.({
			data: { assetRequest: { id: 1, asset: 'compiler.wasm' } }
		} as MessageEvent<any>);
		await vi.waitFor(() => expect(loader).toHaveBeenCalledOnce());
		expect(loaderSignal?.aborted).toBe(false);

		staleHandler?.({ data: { output: 'xx' } } as MessageEvent<any>);

		await expect(running).rejects.toMatchObject({
			name: 'OutputLimitError',
			code: 'output-limit',
			runtimeId: 'JAVA'
		});
		await expect(replacement).resolves.toBeUndefined();
		expect(loaderSignal?.aborted).toBe(true);
		expect(workerSeenDuringAbort).toBeUndefined();
		expect(bridgeSeenDuringAbort).toBeNull();
		expect(retiredWorker.terminate).toHaveBeenCalledOnce();
		expect(workerInstances).toHaveLength(2);
		expect(sandbox.worker).toBe(workerInstances[1]);
		expect(sandbox.assetBridge).not.toBe(retiredBridge);
		expect(workerInstances[1].terminate).not.toHaveBeenCalled();
	});

	it('terminates Java diagnostics before exceeding the message limit', async () => {
		const sandbox = new Java();
		const oncompilerdiagnostic = vi.fn();
		sandbox.oncompilerdiagnostic = oncompilerdiagnostic;
		await sandbox.load('/absproxy/5173');
		const worker = workerInstances[0];
		worker.postMessage.mockImplementationOnce(() => undefined);
		const running = sandbox.run('class Main {}', true, true, undefined, [], {
			limits: { maxDiagnostics: 1 }
		});
		const staleHandler = worker.onmessage;
		const diagnostic = {
			fileName: 'Main.java',
			lineNumber: 1,
			columnNumber: 1,
			severity: 'warning',
			message: 'bounded warning'
		};

		staleHandler?.({ data: { diagnostic } } as MessageEvent<any>);
		staleHandler?.({ data: { diagnostic } } as MessageEvent<any>);

		await expect(running).rejects.toMatchObject({
			name: 'DiagnosticLimitError',
			code: 'diagnostic-limit',
			phase: 'execute',
			runtimeId: 'JAVA',
			actual: 2,
			limit: 1
		});
		expect(oncompilerdiagnostic).toHaveBeenCalledOnce();
		expect(oncompilerdiagnostic).toHaveBeenCalledWith(diagnostic);
		expect(worker.terminate).toHaveBeenCalledOnce();
		expect(sandbox.worker).toBeUndefined();
		expect(sandbox.assetBridge).toBeNull();

		staleHandler?.({ data: { diagnostic, results: true } } as MessageEvent<any>);
		expect(oncompilerdiagnostic).toHaveBeenCalledOnce();
	});

	it('normalizes a valid Java workspace before worker dispatch', async () => {
		const sandbox = new Java();
		const code = `package nested;

public class Main {
    public static void main(String[] args) {
        System.out.println(Helper.value());
    }
}`;
		await sandbox.load('/absproxy/5173');

		await expect(
			sandbox.run(code, false, true, undefined, [], {
				activePath: 'nested\\Main.java',
				workspaceFiles: [
					{
						path: 'nested\\Helper.java',
						content:
							'package nested; final class Helper { static int value() { return 42; } }'
					}
				]
			})
		).resolves.toBe(true);

		expect(workerInstances[0].postMessage).toHaveBeenNthCalledWith(
			2,
			expect.objectContaining({
				activePath: 'nested/Main.java',
				workspaceFiles: [
					{
						path: 'nested/Helper.java',
						content:
							'package nested; final class Helper { static int value() { return 42; } }'
					}
				]
			})
		);
	});

	it.each([
		{
			name: 'traversal path',
			code: 'class Main {}',
			options: { activePath: '../Main.java' },
			expected: { code: 'invalid-path', path: '../Main.java' }
		},
		{
			name: 'absolute path',
			code: 'class Main {}',
			options: { activePath: '/tmp/Main.java' },
			expected: { code: 'invalid-path', path: '/tmp/Main.java' }
		},
		{
			name: 'NUL path',
			code: 'class Main {}',
			options: { activePath: 'bad\0.java' },
			expected: { code: 'invalid-path', path: 'bad\0.java' }
		},
		{
			name: 'duplicate path',
			code: 'class Main {}',
			options: {
				workspaceFiles: [
					{ path: 'lib/Helper.java', content: 'class Helper {}' },
					{ path: 'lib/Helper.java', content: 'class Other {}' }
				]
			},
			expected: { code: 'duplicate-path', path: 'lib/Helper.java' }
		},
		{
			name: 'case-colliding path',
			code: 'class Main {}',
			options: {
				workspaceFiles: [
					{ path: 'LIB/Helper.java', content: 'class Helper {}' },
					{ path: 'lib/helper.java', content: 'class Other {}' }
				]
			},
			expected: { code: 'case-collision', path: 'lib/helper.java' }
		},
		{
			name: 'file count overflow',
			code: 'class Main {}',
			options: {
				workspaceFiles: [{ path: 'Helper.java', content: 'class Helper {}' }],
				workspaceLimits: { maxFiles: 1 }
			},
			expected: { code: 'file-count-limit', limit: 1, actual: 2 }
		},
		{
			name: 'per-file overflow clamped to execution limits',
			code: 'class A {}',
			options: {
				limits: { maxWorkspaceBytes: 4 },
				workspaceLimits: { maxFileBytes: 100 }
			},
			expected: { code: 'file-size-limit', limit: 4, actual: 10 }
		},
		{
			name: 'aggregate overflow clamped to execution limits',
			code: 'class A {}',
			options: {
				limits: { maxWorkspaceBytes: 10 },
				workspaceFiles: [{ path: 'B.java', content: 'X' }],
				workspaceLimits: { maxTotalBytes: 100 }
			},
			expected: { code: 'total-size-limit', limit: 10, actual: 11 }
		}
	])(
		'rejects a Java workspace with $name before changing execution state',
		async ({ code, options, expected }) => {
			const sandbox = new Java();
			await sandbox.load('/absproxy/5173');
			const worker = workerInstances[0];
			const handler = worker.onmessage;
			const assetBridge = sandbox.assetBridge;

			await expect(
				sandbox.run(code, false, true, undefined, [], options)
			).rejects.toMatchObject({
				name: 'WorkspaceValidationError',
				...expected
			});
			expect(worker.postMessage).toHaveBeenCalledOnce();
			expect(worker.onmessage).toBe(handler);
			expect(worker.terminate).not.toHaveBeenCalled();
			expect(sandbox.worker).toBe(worker);
			expect(sandbox.assetBridge).toBe(assetBridge);
			expect(sandbox.uid).toBe(0);
			expect(sandbox.exit).toBe(true);

			await expect(sandbox.run('class Retry {}', false)).resolves.toBe(true);
		}
	);

	it('rejects operations that overlap a pending Java load', async () => {
		suppressAutoLoadAck = true;
		const sandbox = new Java();
		const loading = sandbox.load('/absproxy/5173');
		await vi.waitFor(() => expect(workerInstances).toHaveLength(1));
		const worker = workerInstances[0];
		const loadHandler = worker.onmessage;
		const assetBridge = sandbox.assetBridge;
		const baseUrl = sandbox.baseUrl;

		await expect(sandbox.load('/other/')).rejects.toMatchObject({
			name: 'BusyError',
			code: 'busy',
			runtimeId: 'JAVA',
			phase: 'startup'
		});
		await expect(sandbox.run('public class Main {}', false)).rejects.toMatchObject({
			name: 'BusyError',
			code: 'busy',
			runtimeId: 'JAVA',
			phase: 'startup'
		});

		expect(workerInstances).toHaveLength(1);
		expect(worker.postMessage).toHaveBeenCalledOnce();
		expect(worker.onmessage).toBe(loadHandler);
		expect(sandbox.assetBridge).toBe(assetBridge);
		expect(sandbox.baseUrl).toBe(baseUrl);
		expect(worker.terminate).not.toHaveBeenCalled();

		loadHandler?.({ data: { load: true } } as MessageEvent<any>);
		await expect(loading).resolves.toBeUndefined();
		await expect(sandbox.run('public class Main {}', false)).resolves.toBe(true);
	});

	it('keeps Java load ownership through a reentrant asset progress callback', async () => {
		suppressAutoLoadAck = true;
		const sandbox = new Java();
		let nestedLoad: Promise<void> | undefined;
		let nestedRun: Promise<boolean | string> | undefined;
		const loading = sandbox.load(
			'/absproxy/5173',
			'',
			true,
			[],
			{},
			{
				set() {
					nestedLoad = sandbox.load('/other/');
					nestedRun = sandbox.run('public class Nested {}', false);
					void nestedLoad.catch(() => undefined);
					void nestedRun.catch(() => undefined);
				}
			}
		);
		await vi.waitFor(() => expect(workerInstances).toHaveLength(1));

		await expect(nestedLoad).rejects.toMatchObject({
			name: 'BusyError',
			code: 'busy',
			runtimeId: 'JAVA'
		});
		await expect(nestedRun).rejects.toMatchObject({
			name: 'BusyError',
			code: 'busy',
			runtimeId: 'JAVA'
		});
		expect(workerInstances[0].terminate).not.toHaveBeenCalled();

		workerInstances[0].onmessage?.({ data: { load: true } } as MessageEvent<any>);
		await expect(loading).resolves.toBeUndefined();
	});

	it('retires the Java worker when a startup asset progress callback throws', async () => {
		suppressAutoLoadAck = true;
		const sandbox = new Java();
		const callbackError = new Error('Java startup progress failed');
		const controller = new AbortController();
		const removeEventListener = vi.spyOn(controller.signal, 'removeEventListener');
		const progress = {
			set: vi.fn((value: number) => {
				if (value > 0) throw callbackError;
			})
		};
		const loading = sandbox.load(
			'/absproxy/5173',
			'',
			true,
			[],
			{ signal: controller.signal },
			progress
		);
		await vi.waitFor(() => expect(workerInstances).toHaveLength(1));
		const worker = workerInstances[0];
		const staleHandler = worker.onmessage;
		const assetBridge = sandbox.assetBridge!;
		const dispose = vi.spyOn(assetBridge, 'dispose');

		expect(() => emitAllJavaAssetProgress(staleHandler)).not.toThrow();
		await expect(loading).rejects.toBe(callbackError);
		expect(worker.terminate).toHaveBeenCalledOnce();
		expect(dispose).toHaveBeenCalledOnce();
		expect(removeEventListener).toHaveBeenCalledWith('abort', expect.any(Function));
		expect(sandbox.worker).toBeUndefined();
		expect(sandbox.assetBridge).toBeNull();
		controller.abort(new Error('late failed startup abort'));
		staleHandler?.({
			data: {
				assetProgress: { asset: 'compiler.wasm', loaded: 1, total: 1 },
				load: true
			}
		} as MessageEvent<any>);
		expect(progress.set).toHaveBeenCalledTimes(TEAVM_RUNTIME_ASSET_NAMES.length + 1);

		suppressAutoLoadAck = false;
		await expect(sandbox.load('/absproxy/5173')).resolves.toBeUndefined();
		expect(workerInstances).toHaveLength(2);
	});

	it('preserves a Java replacement after startup progress terminates and throws', async () => {
		suppressAutoLoadAck = true;
		const sandbox = new Java();
		const terminationReason = new Error('terminate Java startup progress');
		const callbackError = new Error('Java startup callback throw after termination');
		let replacement: Promise<void> | undefined;
		let callbackArmed = false;
		const loading = sandbox.load(
			'/cancelled/',
			'',
			true,
			[],
			{},
			{
				set(value: number) {
					if (!callbackArmed || value === 0) return;
					sandbox.terminate(terminationReason);
					suppressAutoLoadAck = false;
					replacement = sandbox.load('/replacement/');
					throw callbackError;
				}
			}
		);
		await vi.waitFor(() => expect(workerInstances).toHaveLength(1));
		const staleHandler = workerInstances[0].onmessage;
		callbackArmed = true;

		expect(() => emitAllJavaAssetProgress(staleHandler)).not.toThrow();
		await expect(loading).rejects.toBe(terminationReason);
		await expect(replacement).resolves.toBeUndefined();
		expect(sandbox.worker).toBe(workerInstances[1]);
		expect(sandbox.assetBridge).not.toBeNull();
		expect(workerInstances[0]?.terminate).toHaveBeenCalledOnce();
		expect(workerInstances[1]?.terminate).not.toHaveBeenCalled();
	});

	it('rejects a pre-aborted Java startup without changing its loaded worker or bridge', async () => {
		const sandbox = new Java();
		await sandbox.load('/absproxy/5173');
		const worker = workerInstances[0];
		const handler = worker.onmessage;
		const assetBridge = sandbox.assetBridge!;
		const rebind = vi.spyOn(assetBridge, 'rebind');
		const dispose = vi.spyOn(assetBridge, 'dispose');
		const baseUrl = sandbox.baseUrl;
		const controller = new AbortController();
		const reason = new Error('Java startup pre-aborted');
		controller.abort(reason);

		await expect(
			sandbox.load('/other/', '', true, [], { signal: controller.signal })
		).rejects.toBe(reason);

		expect(worker.postMessage).toHaveBeenCalledOnce();
		expect(worker.onmessage).toBe(handler);
		expect(worker.terminate).not.toHaveBeenCalled();
		expect(rebind).not.toHaveBeenCalled();
		expect(dispose).not.toHaveBeenCalled();
		expect(sandbox.worker).toBe(worker);
		expect(sandbox.assetBridge).toBe(assetBridge);
		expect(sandbox.baseUrl).toBe(baseUrl);

		await expect(sandbox.run('public class Main {}', false)).resolves.toBe(true);
	});

	it('aborts Java startup during worker construction before attaching it', async () => {
		const sandbox = new Java();
		const controller = new AbortController();
		const removeEventListener = vi.spyOn(controller.signal, 'removeEventListener');
		const reason = new Error('Java constructor abort');
		onWorkerConstruct = () => controller.abort(reason);

		await expect(
			sandbox.load('/absproxy/5173', '', true, [], { signal: controller.signal })
		).rejects.toBe(reason);

		expect(workerInstances).toHaveLength(1);
		expect(workerInstances[0].postMessage).not.toHaveBeenCalled();
		expect(workerInstances[0].terminate).toHaveBeenCalledOnce();
		expect(removeEventListener).toHaveBeenCalledWith('abort', expect.any(Function));
		expect(sandbox.worker).toBeNull();
		expect(sandbox.assetBridge).toBeNull();
		expect(sandbox.exit).toBe(true);

		onWorkerConstruct = null;
		await sandbox.load('/absproxy/5173');
		await expect(sandbox.run('public class Main {}', false)).resolves.toBe(true);
	});

	it('aborts Java readiness with its exact reason and ignores settled startup signals', async () => {
		suppressAutoLoadAck = true;
		const sandbox = new Java();
		const progress = { set: vi.fn() };
		const controller = new AbortController();
		const removeEventListener = vi.spyOn(controller.signal, 'removeEventListener');
		const reason = new Error('Java readiness abort');
		const loading = sandbox.load(
			'/absproxy/5173',
			'',
			true,
			[],
			{ signal: controller.signal },
			progress
		);
		await vi.waitFor(() => expect(workerInstances).toHaveLength(1));
		const worker = workerInstances[0];
		const lateHandler = worker.onmessage;
		const assetBridge = sandbox.assetBridge!;
		const handleMessage = vi.spyOn(assetBridge, 'handleMessage');
		const dispose = vi.spyOn(assetBridge, 'dispose');
		const progressCalls = progress.set.mock.calls.length;

		controller.abort(reason);
		await expect(loading).rejects.toBe(reason);
		expect(removeEventListener).toHaveBeenCalledWith('abort', expect.any(Function));
		expect(worker.terminate).toHaveBeenCalledOnce();
		expect(dispose).toHaveBeenCalledOnce();
		expect(sandbox.worker).toBeUndefined();
		expect(sandbox.assetBridge).toBeNull();

		lateHandler?.({
			data: {
				assetProgress: { asset: 'teavm.wasm', loaded: 1, total: 1 },
				load: true
			}
		} as MessageEvent<any>);
		expect(handleMessage).not.toHaveBeenCalled();
		expect(progress.set).toHaveBeenCalledTimes(progressCalls);

		suppressAutoLoadAck = false;
		const settledController = new AbortController();
		const settledRemoveEventListener = vi.spyOn(
			settledController.signal,
			'removeEventListener'
		);
		await sandbox.load('/absproxy/5173', '', true, [], {
			signal: settledController.signal
		});
		const retryWorker = workerInstances[1];
		const retryBridge = sandbox.assetBridge!;
		const retryDispose = vi.spyOn(retryBridge, 'dispose');
		expect(settledRemoveEventListener).toHaveBeenCalledWith('abort', expect.any(Function));

		settledController.abort(new Error('Java late startup abort'));
		expect(retryWorker.terminate).not.toHaveBeenCalled();
		expect(retryDispose).not.toHaveBeenCalled();
	});

	it('rejects operations that overlap an active Java run without rebinding assets', async () => {
		const sandbox = new Java();
		const outputs: string[] = [];
		sandbox.output = (chunk: string) => outputs.push(chunk);
		await sandbox.load('/absproxy/5173');
		const worker = workerInstances[0];
		const assetBridge = sandbox.assetBridge!;
		const handleMessage = vi.spyOn(assetBridge, 'handleMessage');
		onPostMessage = () => undefined;

		const running = sandbox.run('public class Main {}', false);
		const firstHandler = worker.onmessage;
		firstHandler?.({
			data: { assetProgress: { asset: 'teavm.wasm', loaded: 1, total: 2 } }
		} as MessageEvent<any>);
		expect(handleMessage).toHaveBeenCalledOnce();

		await expect(sandbox.run('public class Second {}', false)).rejects.toMatchObject({
			name: 'BusyError',
			code: 'busy',
			runtimeId: 'JAVA',
			phase: 'execute'
		});
		await expect(sandbox.load('/other/')).rejects.toMatchObject({
			name: 'BusyError',
			code: 'busy',
			runtimeId: 'JAVA',
			phase: 'execute'
		});
		expect(worker.postMessage).toHaveBeenCalledTimes(2);
		expect(worker.onmessage).toBe(firstHandler);
		expect(sandbox.assetBridge).toBe(assetBridge);
		expect(worker.terminate).not.toHaveBeenCalled();

		firstHandler?.({ data: { output: 'first\n', results: true } } as MessageEvent<any>);
		await expect(running).resolves.toBe(true);
		expect(outputs).toEqual(['first\n']);

		handleMessage.mockClear();
		const secondRun = sandbox.run('public class Second {}', false);
		const secondHandler = worker.onmessage;
		firstHandler?.({
			data: {
				assetProgress: { asset: 'teavm.wasm', loaded: 2, total: 2 },
				output: 'stale\n',
				results: true
			}
		} as MessageEvent<any>);
		expect(handleMessage).not.toHaveBeenCalled();
		expect(worker.onmessage).toBe(secondHandler);
		expect(outputs).toEqual(['first\n']);

		secondHandler?.({ data: { output: 'second\n', results: true } } as MessageEvent<any>);
		await expect(secondRun).resolves.toBe(true);
		expect(outputs).toEqual(['first\n', 'second\n']);
	});

	it('keeps the active Java operation while callbacks attempt reentrant work', async () => {
		const sandbox = new Java();
		await sandbox.load('/absproxy/5173');
		const worker = workerInstances[0];
		const assetBridge = sandbox.assetBridge!;
		const handleMessage = vi.spyOn(assetBridge, 'handleMessage');
		let reentrantRun: Promise<boolean | string> | undefined;
		let reentrantLoad: Promise<void> | undefined;
		sandbox.output = () => {
			reentrantRun = sandbox.run('public class Nested {}', false);
			reentrantLoad = sandbox.load('/replacement/');
		};
		onPostMessage = () => undefined;

		const running = sandbox.run('public class Main {}', false);
		const handler = worker.onmessage;
		handler?.({ data: { output: 'trigger\n', results: true } } as MessageEvent<any>);

		await expect(reentrantRun).rejects.toMatchObject({
			name: 'BusyError',
			code: 'busy',
			runtimeId: 'JAVA'
		});
		await expect(reentrantLoad).rejects.toMatchObject({
			name: 'BusyError',
			code: 'busy',
			runtimeId: 'JAVA'
		});
		await expect(running).resolves.toBe(true);
		expect(worker.onmessage).toBe(handler);
		expect(worker.terminate).not.toHaveBeenCalled();

		handleMessage.mockClear();
		handler?.({
			data: { assetProgress: { asset: 'compiler.wasm', loaded: 1, total: 1 } }
		} as MessageEvent<any>);
		expect(handleMessage).toHaveBeenCalledOnce();
	});

	it('keeps Java idle when run is called without a loaded worker', async () => {
		const sandbox = new Java();

		await expect(sandbox.run('public class Main {}', false)).rejects.toBe('Worker not loaded');
		expect(sandbox.uid).toBe(0);
		expect(sandbox.exit).toBe(true);
		expect(sandbox.assetBridge).toBeNull();

		await sandbox.load('/absproxy/5173');
		await expect(sandbox.run('public class Main {}', false)).resolves.toBe(true);
	});

	it('rejects a pre-aborted Java run without changing its loaded worker or bridge', async () => {
		const sandbox = new Java();
		await sandbox.load('/absproxy/5173');
		const worker = workerInstances[0];
		const handler = worker.onmessage;
		const assetBridge = sandbox.assetBridge!;
		const dispose = vi.spyOn(assetBridge, 'dispose');
		const controller = new AbortController();
		const reason = new Error('Java pre-aborted');
		controller.abort(reason);

		await expect(
			sandbox.run('public class Main {}', false, true, undefined, [], {
				signal: controller.signal
			})
		).rejects.toBe(reason);

		expect(worker.postMessage).toHaveBeenCalledOnce();
		expect(worker.onmessage).toBe(handler);
		expect(worker.terminate).not.toHaveBeenCalled();
		expect(dispose).not.toHaveBeenCalled();
		expect(sandbox.worker).toBe(worker);
		expect(sandbox.assetBridge).toBe(assetBridge);
		expect(sandbox.uid).toBe(0);
		expect(sandbox.exit).toBe(true);

		await expect(sandbox.run('public class Main {}', false)).resolves.toBe(true);
	});

	it('aborts an active Java worker with its exact reason and disposes owned assets', async () => {
		const sandbox = new Java();
		const outputs: string[] = [];
		await sandbox.load('/absproxy/5173');
		const worker = workerInstances[0];
		const assetBridge = sandbox.assetBridge!;
		const handleMessage = vi.spyOn(assetBridge, 'handleMessage');
		const dispose = vi.spyOn(assetBridge, 'dispose');
		const controller = new AbortController();
		const removeEventListener = vi.spyOn(controller.signal, 'removeEventListener');
		const reason = new Error('Java active abort');
		sandbox.output = (chunk: string) => {
			outputs.push(chunk);
			controller.abort(reason);
		};
		onPostMessage = () => undefined;

		const running = sandbox.run('public class Main {}', false, true, undefined, [], {
			signal: controller.signal
		});
		const lateHandler = worker.onmessage;
		lateHandler?.({ data: { output: 'before-abort\n', results: true } } as MessageEvent<any>);

		await expect(running).rejects.toBe(reason);
		expect(outputs).toEqual(['before-abort\n']);
		expect(handleMessage).toHaveBeenCalledOnce();
		expect(dispose).toHaveBeenCalledOnce();
		expect(removeEventListener).toHaveBeenCalledWith('abort', expect.any(Function));
		expect(worker.terminate).toHaveBeenCalledOnce();
		expect(sandbox.worker).toBeUndefined();
		expect(sandbox.assetBridge).toBeNull();
		expect(sandbox.exit).toBe(true);

		handleMessage.mockClear();
		lateHandler?.({
			data: {
				assetProgress: { asset: 'teavm.wasm', loaded: 1, total: 1 },
				output: 'late\n',
				results: true
			}
		} as MessageEvent<any>);
		expect(handleMessage).not.toHaveBeenCalled();
		expect(outputs).toEqual(['before-abort\n']);

		onPostMessage = null;
		sandbox.output = () => undefined;
		await sandbox.load('/absproxy/5173');
		const retryWorker = workerInstances[1];
		const retryBridge = sandbox.assetBridge!;
		const retryDispose = vi.spyOn(retryBridge, 'dispose');
		const settledController = new AbortController();
		const settledRemoveEventListener = vi.spyOn(
			settledController.signal,
			'removeEventListener'
		);
		await expect(
			sandbox.run('public class Retry {}', false, true, undefined, [], {
				signal: settledController.signal
			})
		).resolves.toBe(true);
		expect(settledRemoveEventListener).toHaveBeenCalledWith('abort', expect.any(Function));
		expect(retryWorker.terminate).not.toHaveBeenCalled();
		expect(retryDispose).not.toHaveBeenCalled();

		settledController.abort(new Error('Java late abort'));
		expect(retryWorker.terminate).not.toHaveBeenCalled();
		expect(retryDispose).not.toHaveBeenCalled();
	});

	it('preserves a replacement after a Java callback terminates and throws', async () => {
		const sandbox = new Java();
		await sandbox.load('/absproxy/5173');
		const worker = workerInstances[0];
		const assetBridge = sandbox.assetBridge!;
		const handleMessage = vi.spyOn(assetBridge, 'handleMessage');
		const controller = new AbortController();
		const abortReason = new Error('Java callback abort');
		const callbackError = new Error('Java callback throw after abort');
		let replacement: Promise<void> | undefined;
		sandbox.output = () => {
			controller.abort(abortReason);
			onPostMessage = null;
			replacement = sandbox.load('/replacement/');
			throw callbackError;
		};
		onPostMessage = () => undefined;
		const running = sandbox.run('public class Main {}', false, true, undefined, [], {
			stdin: 'fixed\n',
			signal: controller.signal
		});
		const outcome = running.catch((error) => error);
		const staleHandler = worker.onmessage;

		expect(() =>
			staleHandler?.({ data: { output: 'trigger\n', results: true } } as MessageEvent<any>)
		).not.toThrow();
		await expect(outcome).resolves.toBe(abortReason);
		await expect(replacement).resolves.toBeUndefined();
		const replacementWorker = workerInstances[1];
		const replacementBridge = sandbox.assetBridge;
		const replacementHandler = replacementWorker.onmessage;
		sandbox.write('replacement input\n');
		sandbox.eof();

		handleMessage.mockClear();
		staleHandler?.({
			data: {
				assetProgress: { asset: 'compiler.wasm', loaded: 1, total: 1 },
				output: 'stale\n',
				results: true
			}
		} as MessageEvent<any>);
		expect(handleMessage).not.toHaveBeenCalled();
		expect(sandbox.worker).toBe(replacementWorker);
		expect(sandbox.assetBridge).toBe(replacementBridge);
		expect(replacementWorker.onmessage).toBe(replacementHandler);
		expect(sandbox.pendingInput).toEqual(['replacement input\n']);
		expect(sandbox.pendingEof).toBe(true);
	});

	it('preserves an exact null pre-abort reason without changing idle Java state', async () => {
		const sandbox = new Java();
		await sandbox.load('/absproxy/5173');
		const worker = workerInstances[0];
		const handler = worker.onmessage;
		const assetBridge = sandbox.assetBridge;
		const baseUrl = sandbox.baseUrl;
		const uid = sandbox.uid;
		sandbox.write('queued input\n');
		const controller = new AbortController();
		controller.abort(null);

		await expect(
			sandbox.load('/replacement', '', true, [], { signal: controller.signal })
		).rejects.toBeNull();
		await expect(
			sandbox.run('public class Main {}', false, true, undefined, [], {
				signal: controller.signal,
				stdin: ''
			})
		).rejects.toBeNull();

		expect(sandbox.worker).toBe(worker);
		expect(worker.onmessage).toBe(handler);
		expect(worker.terminate).not.toHaveBeenCalled();
		expect(worker.postMessage).toHaveBeenCalledOnce();
		expect(sandbox.assetBridge).toBe(assetBridge);
		expect(sandbox.baseUrl).toBe(baseUrl);
		expect(sandbox.pendingInput).toEqual(['queued input\n']);
		expect(sandbox.uid).toBe(uid);
		expect(sandbox.exit).toBe(true);
	});

	it('preserves replacement startup when the outer signal getter terminates Java', async () => {
		const sandbox = new Java();
		await sandbox.load('/absproxy/5173');
		const retiredWorker = workerInstances[0];
		const reason = new Error('replace Java during startup option snapshot');
		let replacement: Promise<void> | undefined;
		const options = {
			get signal() {
				sandbox.terminate(reason);
				replacement = sandbox.load('/replacement');
				return undefined;
			}
		};

		const superseded = sandbox.load('/outer', '', true, [], options);

		await expect(superseded).rejects.toBe(reason);
		await expect(replacement).resolves.toBeUndefined();
		expect(retiredWorker.terminate).toHaveBeenCalledOnce();
		expect(workerInstances).toHaveLength(2);
		expect(sandbox.worker).toBe(workerInstances[1]);
		expect(workerInstances[1].terminate).not.toHaveBeenCalled();
	});

	it('preserves the first cancellation and replacement across later Java option failure', async () => {
		const sandbox = new Java();
		await sandbox.load('/absproxy/5173');
		const retiredWorker = workerInstances[0];
		const reason = new Error('replace Java during execution option snapshot');
		const laterError = new Error('later Java workspace getter failed');
		let replacement: Promise<void> | undefined;
		const options = {
			get limits() {
				sandbox.terminate(reason);
				replacement = sandbox.load('/replacement');
				return undefined;
			},
			get workspaceFiles(): never {
				throw laterError;
			}
		};

		const superseded = sandbox.run('public class Main {}', false, true, undefined, [], options);

		await expect(superseded).rejects.toBe(reason);
		await expect(replacement).resolves.toBeUndefined();
		expect(retiredWorker.terminate).toHaveBeenCalledOnce();
		expect(retiredWorker.postMessage).toHaveBeenCalledOnce();
		expect(workerInstances).toHaveLength(2);
		expect(sandbox.worker).toBe(workerInstances[1]);
		expect(workerInstances[1].terminate).not.toHaveBeenCalled();
	});

	it('preserves a Java replacement when a later option getter aborts the snapshot', async () => {
		const sandbox = new Java();
		await sandbox.load('/absproxy/5173');
		const retiredWorker = workerInstances[0];
		const controller = new AbortController();
		const reason = new Error('abort Java during execution option snapshot');
		let replacement: Promise<void> | undefined;
		const options = {
			signal: controller.signal,
			get limits() {
				controller.abort(reason);
				replacement = sandbox.load({ java: { baseUrl: '/replacement/' } });
				return undefined;
			}
		};

		const superseded = sandbox.run('public class Main {}', false, true, undefined, [], options);

		await expect(superseded).rejects.toBe(reason);
		await expect(replacement).resolves.toBeUndefined();
		expect(retiredWorker.terminate).toHaveBeenCalledOnce();
		expect(retiredWorker.postMessage).toHaveBeenCalledOnce();
		expect(workerInstances).toHaveLength(2);
		expect(sandbox.worker).toBe(workerInstances[1]);
		expect(workerInstances[1].terminate).not.toHaveBeenCalled();
	});

	it('snapshots each explicit Java asset field once without reading the root URL', async () => {
		const sandbox = new Java();
		const loader = vi.fn();
		const reads = {
			rootUrl: 0,
			java: 0,
			baseUrl: 0,
			loader: 0,
			integrity: 0,
			sha256: 0,
			allowedBaseUrls: 0
		};
		let integritySha256 = 'a'.repeat(64);
		const integrityEntry = {
			bytes: TEAVM_RUNTIME_ASSET_RECEIPTS['compiler.wasm'].bytes,
			get sha256() {
				reads.sha256 += 1;
				return integritySha256;
			}
		};
		const integrity = Object.fromEntries(
			TEAVM_RUNTIME_ASSET_NAMES.map((asset) => [
				asset,
				asset === 'compiler.wasm' ? integrityEntry : TEAVM_RUNTIME_ASSET_RECEIPTS[asset]
			])
		);
		const allowedBaseUrls = ['/snapshot-mirror/'];
		const runtimeConfig = {
			get baseUrl() {
				reads.baseUrl += 1;
				return '/snapshot-java/';
			},
			get loader() {
				reads.loader += 1;
				return loader;
			},
			get integrity() {
				reads.integrity += 1;
				queueMicrotask(() => {
					integritySha256 = 'b'.repeat(64);
					allowedBaseUrls[0] = '/mutated-mirror/';
				});
				return integrity;
			},
			get allowedBaseUrls() {
				reads.allowedBaseUrls += 1;
				return allowedBaseUrls;
			}
		};
		const runtimeAssets = {
			get rootUrl() {
				reads.rootUrl += 1;
				return '/unused-root/';
			},
			get java() {
				reads.java += 1;
				return runtimeConfig;
			}
		};

		await sandbox.load(runtimeAssets);

		expect(reads).toEqual({
			rootUrl: 0,
			java: 1,
			baseUrl: 1,
			loader: 1,
			integrity: 1,
			sha256: 1,
			allowedBaseUrls: 1
		});
		expect(
			sandbox.assetBridge?.matches({
				baseUrl: new URL('/snapshot-java/', window.location.href).href,
				loader,
				integrity: {
					...TEAVM_RUNTIME_ASSET_RECEIPTS,
					'compiler.wasm': {
						bytes: TEAVM_RUNTIME_ASSET_RECEIPTS['compiler.wasm'].bytes,
						sha256: 'a'.repeat(64)
					}
				},
				allowedBaseUrls: [new URL('/snapshot-mirror/', window.location.href).href],
				useAssetBridge: true
			})
		).toBe(true);
		expect(sandbox.baseUrl).toMatch(/\/snapshot-java\/$/);
		expect(workerInstances[0].postMessage).toHaveBeenCalledWith(
			expect.objectContaining({
				assets: {
					baseUrl: sandbox.baseUrl,
					useAssetBridge: true,
					maxAssetBytes: 128 * 1024 * 1024,
					persistentCache: expect.objectContaining({ enabled: true }),
					streamCompiler: false
				}
			})
		);
	});

	it('reads the Java root URL once when resolving its fallback assets', async () => {
		const sandbox = new Java();
		let rootUrlReads = 0;
		const runtimeAssets = {
			get rootUrl() {
				rootUrlReads += 1;
				return '/fallback';
			}
		};

		await sandbox.load(runtimeAssets);

		expect(rootUrlReads).toBe(1);
		expect(sandbox.baseUrl).toMatch(/\/fallback\/teavm\/$/);
		expect(workerInstances[0].postMessage).toHaveBeenCalledWith(
			expect.objectContaining({
				assets: expect.objectContaining({ baseUrl: sandbox.baseUrl })
			})
		);
	});

	it('ignores a Java config after its top-level getter starts a replacement', async () => {
		const sandbox = new Java();
		await sandbox.load('/absproxy/5173');
		const retiredWorker = workerInstances[0];
		const reason = new Error('replace Java while reading the runtime config');
		let replacement: Promise<void> | undefined;
		let staleBaseReads = 0;
		const runtimeAssets = {
			get java() {
				sandbox.terminate(reason);
				replacement = sandbox.load({ java: { baseUrl: '/replacement/' } });
				return {
					get baseUrl() {
						staleBaseReads += 1;
						return '/superseded/';
					}
				};
			}
		};

		const superseded = sandbox.load(runtimeAssets);

		await expect(superseded).rejects.toBe(reason);
		await expect(replacement).resolves.toBeUndefined();
		expect(staleBaseReads).toBe(0);
		expect(retiredWorker.terminate).toHaveBeenCalledOnce();
		expect(workerInstances).toHaveLength(2);
		expect(sandbox.worker).toBe(workerInstances[1]);
		expect(sandbox.baseUrl).toMatch(/\/replacement\/$/);
		expect(workerInstances[1].terminate).not.toHaveBeenCalled();
	});

	it('ignores the rest of a Java config after its base getter starts a replacement', async () => {
		const sandbox = new Java();
		await sandbox.load('/absproxy/5173');
		const retiredWorker = workerInstances[0];
		const reason = new Error('replace Java while resolving assets');
		let replacement: Promise<void> | undefined;
		let staleLoaderReads = 0;
		const runtimeAssets = {
			java: {
				get baseUrl() {
					sandbox.terminate(reason);
					replacement = sandbox.load({ java: { baseUrl: '/replacement/' } });
					return '/superseded/';
				},
				get loader() {
					staleLoaderReads += 1;
					return vi.fn();
				}
			}
		};

		const superseded = sandbox.load(runtimeAssets);

		await expect(superseded).rejects.toBe(reason);
		await expect(replacement).resolves.toBeUndefined();
		expect(staleLoaderReads).toBe(0);
		expect(retiredWorker.terminate).toHaveBeenCalledOnce();
		expect(workerInstances).toHaveLength(2);
		expect(sandbox.worker).toBe(workerInstances[1]);
		expect(sandbox.baseUrl).toMatch(/\/replacement\/$/);
		expect(workerInstances[1].terminate).not.toHaveBeenCalled();
	});

	it('preserves a replacement when Java bridge rebind progress terminates and throws', async () => {
		const sandbox = new Java();
		await sandbox.load('/absproxy/5173');
		const retiredWorker = workerInstances[0];
		const reason = new Error('replace Java during bridge rebind');
		const laterError = new Error('Java rebind progress failed after replacement');
		let replacement: Promise<void> | undefined;
		const superseded = sandbox.load(
			'/absproxy/5173',
			'',
			true,
			[],
			{},
			{
				set() {
					sandbox.terminate(reason);
					replacement = sandbox.load('/replacement/');
					throw laterError;
				}
			}
		);

		await expect(superseded).rejects.toBe(reason);
		await expect(replacement).resolves.toBeUndefined();
		expect(retiredWorker.terminate).toHaveBeenCalledOnce();
		expect(workerInstances).toHaveLength(2);
		expect(sandbox.worker).toBe(workerInstances[1]);
		expect(sandbox.baseUrl).toMatch(/\/replacement\/teavm\/$/);
		expect(workerInstances[1].terminate).not.toHaveBeenCalled();
	});

	it('reads explicit Java stdin once before worker dispatch', async () => {
		const sandbox = new Java();
		await sandbox.load('/absproxy/5173');
		let stdinReads = 0;
		const options = {
			get stdin() {
				stdinReads += 1;
				if (stdinReads > 1) throw new Error('Java stdin was read more than once');
				return 'captured input\n';
			}
		};

		await expect(
			sandbox.run('public class Main {}', false, true, undefined, [], options)
		).resolves.toBe(true);

		expect(stdinReads).toBe(1);
		expect(workerInstances[0].postMessage).toHaveBeenLastCalledWith(
			expect.objectContaining({
				stdin: 'captured input\n',
				hasExplicitStdin: true
			})
		);
	});

	it('releases Java operation ownership after synchronous dispatch failure', async () => {
		const sandbox = new Java();
		await sandbox.load('/absproxy/5173');
		const worker = workerInstances[0];
		const dispatchError = new Error('Java dispatch failed');
		const controller = new AbortController();
		const removeEventListener = vi.spyOn(controller.signal, 'removeEventListener');
		onPostMessage = () => {
			throw dispatchError;
		};

		await expect(
			sandbox.run('public class Main {}', false, true, undefined, [], {
				signal: controller.signal
			})
		).rejects.toBe(dispatchError);
		expect(worker.terminate).toHaveBeenCalledOnce();
		expect(removeEventListener).toHaveBeenCalledWith('abort', expect.any(Function));
		expect(sandbox.worker).toBeUndefined();
		expect(sandbox.assetBridge).toBeNull();
		expect(sandbox.exit).toBe(true);

		onPostMessage = null;
		await sandbox.load('/absproxy/5173');
		await expect(sandbox.run('public class Main {}', false)).resolves.toBe(true);
		expect(workerInstances).toHaveLength(2);
	});

	it('releases Java ownership after a worker error and ignores its stale handler', async () => {
		const sandbox = new Java();
		await sandbox.load('/absproxy/5173');
		const worker = workerInstances[0];
		const assetBridge = sandbox.assetBridge!;
		const handleMessage = vi.spyOn(assetBridge, 'handleMessage');
		onPostMessage = () => undefined;

		const running = sandbox.run('public class Main {}', false);
		const staleHandler = worker.onmessage;
		worker.onerror?.({
			message: 'worker crashed',
			filename: '/worker/java.js',
			lineno: 7,
			colno: 3
		} as ErrorEvent);

		await expect(running).rejects.toContain(
			'Java worker script error: worker crashed (/worker/java.js:7:3)'
		);
		expect(worker.terminate).toHaveBeenCalledOnce();
		expect(sandbox.worker).toBeUndefined();
		expect(sandbox.assetBridge).toBeNull();
		expect(sandbox.exit).toBe(true);

		onPostMessage = null;
		await sandbox.load('/absproxy/5173');
		const replacementWorker = workerInstances[1];
		const replacementBridge = sandbox.assetBridge;
		onPostMessage = () => undefined;
		const replacementRun = sandbox.run('public class Replacement {}', false);
		const replacementHandler = replacementWorker.onmessage;

		staleHandler?.({
			data: {
				assetProgress: { asset: 'teavm.wasm', loaded: 1, total: 1 },
				results: true
			}
		} as MessageEvent<any>);
		expect(handleMessage).not.toHaveBeenCalled();
		expect(sandbox.assetBridge).toBe(replacementBridge);
		expect(replacementWorker.onmessage).toBe(replacementHandler);

		replacementHandler?.({ data: { results: true } } as MessageEvent<any>);
		await expect(replacementRun).resolves.toBe(true);
	});

	it.each(['asset-progress', 'output', 'diagnostic'] as const)(
		'rejects and retires the Java worker when a %s callback throws',
		async (callbackKind) => {
			const sandbox = new Java();
			const callbackError = new Error(`Java ${callbackKind} callback failed`);
			let progressArmed = false;
			const progress = {
				set: vi.fn((value: number) => {
					if (progressArmed && callbackKind === 'asset-progress' && value > 0) {
						throw callbackError;
					}
				})
			};
			await sandbox.load('/absproxy/5173', '', true, [], {}, progress);
			const worker = workerInstances[0];
			const assetBridge = sandbox.assetBridge!;
			const dispose = vi.spyOn(assetBridge, 'dispose');
			const controller = new AbortController();
			const removeEventListener = vi.spyOn(controller.signal, 'removeEventListener');
			const output = vi.fn(() => {
				if (callbackKind === 'output') throw callbackError;
			});
			const diagnostic = vi.fn(() => {
				if (callbackKind === 'diagnostic') throw callbackError;
			});
			sandbox.output = output;
			sandbox.oncompilerdiagnostic = diagnostic;
			onPostMessage = () => undefined;

			const running = sandbox.run('public class Main {}', false, true, undefined, [], {
				stdin: 'fixed\n',
				signal: controller.signal
			});
			const staleHandler = worker.onmessage;
			sandbox.write('discard after explicit stdin\n');
			progressArmed = true;
			expect(() => {
				if (callbackKind === 'asset-progress') {
					emitAllJavaAssetProgress(staleHandler);
					return;
				}
				staleHandler?.({
					data: {
						output: 'callback output\n',
						diagnostic: { message: 'callback diagnostic' },
						results: true
					}
				} as MessageEvent<any>);
			}).not.toThrow();

			await expect(running).rejects.toBe(callbackError);
			expect(worker.terminate).toHaveBeenCalledOnce();
			expect(dispose).toHaveBeenCalledOnce();
			expect(worker.onmessage).toBeNull();
			expect(removeEventListener).toHaveBeenCalledWith('abort', expect.any(Function));
			expect(sandbox.worker).toBeUndefined();
			expect(sandbox.assetBridge).toBeNull();
			expect(sandbox.pendingInput).toEqual([]);
			expect(sandbox.pendingEof).toBe(false);
			if (callbackKind === 'asset-progress') {
				expect(output).not.toHaveBeenCalled();
				expect(diagnostic).not.toHaveBeenCalled();
			} else if (callbackKind === 'output') {
				expect(diagnostic).not.toHaveBeenCalled();
			}

			staleHandler?.({ data: { output: 'stale\n', results: true } } as MessageEvent<any>);
			onPostMessage = null;
			sandbox.output = vi.fn();
			sandbox.oncompilerdiagnostic = vi.fn();
			await sandbox.load('/absproxy/5173');
			await expect(sandbox.run('public class Retry {}', false)).resolves.toBe(true);
			expect(workerInstances.at(-1)).not.toBe(worker);
		}
	);

	it('releases Java operation ownership after a normal worker error', async () => {
		const sandbox = new Java();
		await sandbox.load('/absproxy/5173');
		const worker = workerInstances[0];
		const assetBridge = sandbox.assetBridge!;
		const handleMessage = vi.spyOn(assetBridge, 'handleMessage');
		const runtimeError = new Error('Java worker execution failed');
		onPostMessage = () => undefined;

		const running = sandbox.run('public class Main {}', false);
		const handler = worker.onmessage;
		handler?.({ data: { error: runtimeError } } as MessageEvent<any>);

		await expect(running).rejects.toBe(runtimeError);
		expect(worker.onmessage).toBe(handler);
		expect(worker.terminate).not.toHaveBeenCalled();
		expect(sandbox.worker).toBe(worker);
		expect(sandbox.assetBridge).toBe(assetBridge);
		expect(sandbox.exit).toBe(true);

		handleMessage.mockClear();
		handler?.({
			data: { assetProgress: { asset: 'compiler.wasm', loaded: 1, total: 1 } }
		} as MessageEvent<any>);
		expect(handleMessage).toHaveBeenCalledOnce();

		onPostMessage = null;
		await expect(sandbox.run('public class Retry {}', false)).resolves.toBe(true);
	});

	it.each([false, true])(
		'settles an empty Java error promptly and clears its timeout (prepare: %s)',
		async (prepare) => {
			const sandbox = new Java();
			await sandbox.load('/absproxy/5173');
			const worker = workerInstances[0];
			vi.useFakeTimers();
			onPostMessage = () => undefined;

			const running = sandbox.run('public class Main {}', prepare, true, undefined, [], {
				limits: { compileTimeoutMs: 5, runTimeoutMs: 5 }
			});
			const outcome = expect(running).rejects.toBe('Java execution failed');
			const staleHandler = worker.onmessage;
			expect(vi.getTimerCount()).toBe(1);
			staleHandler?.({ data: { error: '' } } as MessageEvent<any>);

			await outcome;
			expect(sandbox.exit).toBe(true);
			expect(vi.getTimerCount()).toBe(0);
			expect(worker.terminate).not.toHaveBeenCalled();

			const retry = sandbox.run('public class Retry {}', false, true, undefined, [], {
				limits: { compileTimeoutMs: 100, runTimeoutMs: 100 }
			});
			staleHandler?.({ data: { error: 'stale error' } } as MessageEvent<any>);
			await vi.advanceTimersByTimeAsync(20);
			expect(sandbox.exit).toBe(false);
			expect(worker.terminate).not.toHaveBeenCalled();
			worker.onmessage?.({ data: { results: true } } as MessageEvent<any>);

			await expect(retry).resolves.toBe(true);
			expect(vi.getTimerCount()).toBe(0);
			await sandbox.dispose();
		}
	);

	it.each([
		'java.lang.IllegalArgumentException: invalid input',
		'java.lang.RuntimeException: first line\nsecond line\n\tat Main.main(Main.java:3)'
	])('preserves Java error text exactly: %s', async (error) => {
		const sandbox = new Java();
		await sandbox.load('/absproxy/5173');
		onPostMessage = (worker) => {
			worker.onmessage?.({ data: { error } } as MessageEvent<any>);
		};

		await expect(sandbox.run('public class Main {}', false)).rejects.toBe(error);
		expect(sandbox.exit).toBe(true);
		expect(workerInstances[0].terminate).not.toHaveBeenCalled();
		await sandbox.dispose();
	});

	it('writes queued terminal input when the worker requests stdin', async () => {
		const sandbox = new Java();
		const worker = new MockWorker();
		let runMessage: any;

		sandbox.worker = worker as unknown as Worker;
		worker.postMessage.mockImplementationOnce((message) => {
			runMessage = message;
			queueMicrotask(() => {
				sandbox.write('42\n');
				worker.onmessage?.({
					data: {
						buffer: true,
						results: true
					}
				} as MessageEvent<any>);
			});
		});

		await expect(
			sandbox.run(
				`public class Main {
    public static void main(String[] args) throws Exception {
        System.out.println(System.in.read());
    }
}`,
				false
			)
		).resolves.toBe(true);

		expect(readBufferedStdin(runMessage.buffer)).toBe('42\n');
	});

	it('writes EOF when the worker requests stdin after eof is signaled', async () => {
		const sandbox = new Java();
		const worker = new MockWorker();
		let runMessage: any;

		sandbox.worker = worker as unknown as Worker;
		worker.postMessage.mockImplementationOnce((message) => {
			runMessage = message;
			queueMicrotask(() => {
				sandbox.eof();
				worker.onmessage?.({
					data: {
						buffer: true,
						results: true
					}
				} as MessageEvent<any>);
			});
		});

		await expect(sandbox.run('public class Main {}', false)).resolves.toBe(true);
		expect(readBufferedStdin(runMessage.buffer)).toBeNull();
	});

	it('clears queued input before and after an explicit Java stdin run', async () => {
		const sandbox = new Java();
		const worker = new MockWorker();
		const runMessages: any[] = [];
		const bufferedValues: Array<string | null> = [];

		sandbox.worker = worker as unknown as Worker;
		worker.postMessage.mockImplementation((message) => {
			runMessages.push(message);
			queueMicrotask(() => {
				worker.onmessage?.({ data: { buffer: true } } as MessageEvent<any>);
				bufferedValues.push(readBufferedStdin(message.buffer));
				if (runMessages.length === 1) {
					sandbox.write('during\n');
					sandbox.eof();
				}
				worker.onmessage?.({ data: { results: true } } as MessageEvent<any>);
			});
		});
		sandbox.write('stale\n');
		sandbox.eof();

		await expect(
			sandbox.run('public class Main {}', false, true, undefined, [], {
				stdin: 'injected\n'
			})
		).resolves.toBe(true);
		await expect(sandbox.run('public class Main {}', false)).resolves.toBe(true);

		expect(runMessages).toHaveLength(2);
		expect(runMessages[0].stdin).toBe('injected\n');
		expect(runMessages[0].hasExplicitStdin).toBe(true);
		expect(runMessages[1].stdin).toBe('');
		expect(runMessages[1].hasExplicitStdin).toBe(false);
		expect(bufferedValues).toEqual(['', '']);
	});

	it('keeps terminal input out of explicit Java stdin and accepts fresh buffered input later', async () => {
		const sandbox = new Java();
		const worker = new MockWorker();
		const runMessages: any[] = [];
		worker.postMessage.mockImplementation((message) => runMessages.push(message));
		sandbox.worker = worker as unknown as Worker;

		const explicitRun = sandbox.run('public class Main {}', false, true, undefined, [], {
			stdin: ''
		});
		const explicitHandler = worker.onmessage;
		sandbox.write('terminal input during explicit run\n');
		explicitHandler?.({ data: { buffer: true } } as MessageEvent<any>);

		expect(runMessages[0].hasExplicitStdin).toBe(true);
		expect(readBufferedStdin(sandbox.buffer)).toBe('');
		expect(sandbox.pendingInput).toEqual(['terminal input during explicit run\n']);

		explicitHandler?.({ data: { results: true } } as MessageEvent<any>);
		await expect(explicitRun).resolves.toBe(true);
		expect(sandbox.pendingInput).toEqual([]);

		const bufferedRun = sandbox.run('public class Main {}', false);
		const bufferedHandler = worker.onmessage;
		sandbox.write('fresh terminal input\n');
		bufferedHandler?.({ data: { buffer: true } } as MessageEvent<any>);

		expect(runMessages[1].hasExplicitStdin).toBe(false);
		expect(readBufferedStdin(sandbox.buffer)).toBe('fresh terminal input\n');

		bufferedHandler?.({ data: { results: true } } as MessageEvent<any>);
		await expect(bufferedRun).resolves.toBe(true);
	});

	it('rejects the active run when kill terminates the worker', async () => {
		const sandbox = new Java();

		await sandbox.load('/');
		const worker = workerInstances[workerInstances.length - 1];
		worker.postMessage.mockImplementationOnce(() => {});
		const running = sandbox.run('public class Main {}', false);
		sandbox.kill();

		await expect(running).rejects.toBe('Process terminated');
		expect(worker.terminate).toHaveBeenCalledTimes(1);
	});

	it('forwards runtime errors from the TeaVM worker', async () => {
		const sandbox = new Java();
		const worker = new MockWorker();

		sandbox.worker = worker as unknown as Worker;
		worker.postMessage.mockImplementationOnce(() =>
			queueMicrotask(() =>
				worker.onmessage?.({
					data: {
						error: 'Exception in thread "main" java.lang.ArithmeticException: / by zero'
					}
				} as MessageEvent<any>)
			)
		);

		await expect(
			sandbox.run(
				`public class Main {
    public static void main(String[] args) {
        int zero = 0, value = 10;
        System.out.println(value / zero);
    }
}`,
				false
			)
		).rejects.toContain('ArithmeticException');
	});

	it('enforces the aggregate Java startup deadline and ignores stale bridge messages', async () => {
		vi.useFakeTimers();
		suppressAutoLoadAck = true;
		const sandbox = new Java();
		const progress = { set: vi.fn() };
		const loading = sandbox.load(
			'/absproxy/5173',
			'',
			true,
			[],
			{ limits: { assetTimeoutMs: 5, startupTimeoutMs: 7 } },
			progress
		);
		const rejected = expect(loading).rejects.toMatchObject({
			name: 'TimeoutError',
			code: 'timeout',
			phase: 'startup',
			runtimeId: 'JAVA',
			timeoutMs: 12
		});
		await vi.dynamicImportSettled();
		const retiredWorker = workerInstances[0];
		const staleHandler = retiredWorker.onmessage;
		const progressCalls = progress.set.mock.calls.length;

		await vi.advanceTimersByTimeAsync(12);
		await rejected;
		expect(retiredWorker.terminate).toHaveBeenCalledOnce();
		expect(sandbox.worker).toBeUndefined();
		expect(sandbox.assetBridge).toBeNull();

		staleHandler?.({
			data: {
				assetProgress: { asset: 'compiler.wasm', loaded: 1, total: 1 },
				load: true
			}
		} as MessageEvent<any>);
		expect(progress.set).toHaveBeenCalledTimes(progressCalls);

		suppressAutoLoadAck = false;
		await expect(sandbox.load('/absproxy/5173')).resolves.toBeUndefined();
		expect(workerInstances).toHaveLength(2);
		expect(workerInstances[1].terminate).not.toHaveBeenCalled();
	});

	it('enforces the aggregate Java execution deadline and permits a clean retry', async () => {
		const sandbox = new Java();
		const progress = { set: vi.fn() };
		await sandbox.load('/absproxy/5173', '', true, [], {}, progress);
		const retiredWorker = workerInstances[0];
		const output = vi.fn();
		sandbox.output = output;
		onPostMessage = () => undefined;
		vi.useFakeTimers();
		const running = sandbox.run('public class Main {}', false, true, undefined, [], {
			limits: { compileTimeoutMs: 4, runTimeoutMs: 6 }
		});
		const rejected = expect(running).rejects.toMatchObject({
			name: 'TimeoutError',
			code: 'timeout',
			phase: 'execute',
			runtimeId: 'JAVA',
			timeoutMs: 10
		});
		const staleHandler = retiredWorker.onmessage;
		progress.set.mockClear();

		await vi.advanceTimersByTimeAsync(10);
		await rejected;
		expect(retiredWorker.terminate).toHaveBeenCalledOnce();
		expect(sandbox.worker).toBeUndefined();
		expect(sandbox.assetBridge).toBeNull();

		staleHandler?.({
			data: {
				assetProgress: { asset: 'compiler.wasm', loaded: 1, total: 1 },
				output: 'stale output',
				results: true
			}
		} as MessageEvent<any>);
		expect(progress.set).not.toHaveBeenCalled();
		expect(output).not.toHaveBeenCalled();

		onPostMessage = null;
		await sandbox.load('/absproxy/5173');
		await expect(sandbox.run('public class Retry {}', false)).resolves.toBe(true);
		expect(workerInstances[1].terminate).not.toHaveBeenCalled();
	});

	it('clears settled Java deadlines before they can retire an idle worker', async () => {
		vi.useFakeTimers();
		const sandbox = new Java();
		await sandbox.load('/absproxy/5173', '', true, [], {
			limits: { assetTimeoutMs: 2, startupTimeoutMs: 3 }
		});
		const worker = workerInstances[0];
		await expect(
			sandbox.run('public class Main {}', false, true, undefined, [], {
				limits: { compileTimeoutMs: 2, runTimeoutMs: 3 }
			})
		).resolves.toBe(true);

		await vi.advanceTimersByTimeAsync(10);
		expect(worker.terminate).not.toHaveBeenCalled();
		expect(sandbox.worker).toBe(worker);
		await expect(sandbox.run('public class Retry {}', false)).resolves.toBe(true);
	});

	it('aborts an in-flight Java asset loader when startup times out', async () => {
		vi.useFakeTimers();
		suppressAutoLoadAck = true;
		const sandbox = new Java();
		let loaderSignal: AbortSignal | undefined;
		const loader = vi.fn(({ signal }: { signal?: AbortSignal }) => {
			loaderSignal = signal;
			return new Promise<never>(() => undefined);
		});
		const loading = sandbox.load({ java: { loader } }, '', true, [], {
			limits: { assetTimeoutMs: 3, startupTimeoutMs: 5 }
		});
		const rejected = expect(loading).rejects.toMatchObject({
			name: 'TimeoutError',
			code: 'timeout',
			phase: 'startup',
			runtimeId: 'JAVA',
			timeoutMs: 8
		});
		await vi.dynamicImportSettled();
		const worker = workerInstances[0];
		worker.onmessage?.({
			data: { assetRequest: { id: 1, asset: 'compiler.wasm' } }
		} as MessageEvent<any>);
		expect(loader).toHaveBeenCalledOnce();
		expect(loaderSignal?.aborted).toBe(false);

		await vi.advanceTimersByTimeAsync(8);
		await rejected;
		expect(loaderSignal?.aborted).toBe(true);
		expect(worker.terminate).toHaveBeenCalledOnce();
		expect(sandbox.worker).toBeUndefined();
		expect(sandbox.assetBridge).toBeNull();
	});

	it('keeps clear reusable but disposes an idle Java runtime exactly once', async () => {
		const sandbox = new Java();
		const output = vi.fn();
		const diagnostic = vi.fn();
		sandbox.output = output;
		sandbox.oncompilerdiagnostic = diagnostic;
		await sandbox.load('/absproxy/5173');
		const worker = workerInstances[0];

		await sandbox.clear();
		expect(worker.terminate).not.toHaveBeenCalled();
		await expect(sandbox.run('public class Reusable {}', false)).resolves.toBe(true);
		const assetBridge = sandbox.assetBridge!;
		const disposeAssetBridge = vi.spyOn(assetBridge, 'dispose');
		sandbox.write('queued input\n');
		sandbox.eof();

		let cleanupSnapshot: Record<string, unknown> | undefined;
		let reentrantLoad: Promise<void> | undefined;
		let reentrantRun: Promise<boolean | string> | undefined;
		let reentrantDisposal: Promise<void> | undefined;
		worker.terminate.mockImplementationOnce(() => {
			cleanupSnapshot = {
				worker: sandbox.worker,
				assetBridge: sandbox.assetBridge,
				baseUrl: sandbox.baseUrl,
				output: sandbox.output,
				diagnostic: sandbox.oncompilerdiagnostic,
				pendingInput: [...sandbox.pendingInput],
				waitingForInput: sandbox.waitingForInput,
				pendingEof: sandbox.pendingEof,
				bufferedInput: readBufferedStdin(sandbox.buffer),
				onmessage: worker.onmessage,
				onerror: worker.onerror,
				onmessageerror: worker.onmessageerror
			};
			reentrantLoad = sandbox.load('/reentrant/');
			reentrantRun = sandbox.run('public class Reentrant {}', false);
			reentrantDisposal = sandbox.dispose();
		});

		const firstDisposal = sandbox.dispose();
		const secondDisposal = sandbox.dispose();
		expect(secondDisposal).toBe(firstDisposal);
		expect(reentrantDisposal).toBe(firstDisposal);
		await firstDisposal;

		expect(cleanupSnapshot).toEqual({
			worker: undefined,
			assetBridge: null,
			baseUrl: '',
			output: undefined,
			diagnostic: undefined,
			pendingInput: [],
			waitingForInput: false,
			pendingEof: false,
			bufferedInput: '',
			onmessage: null,
			onerror: null,
			onmessageerror: null
		});
		expect(disposeAssetBridge).toHaveBeenCalledOnce();
		expect(worker.terminate).toHaveBeenCalledOnce();
		await expect(reentrantLoad).rejects.toMatchObject({
			name: 'RuntimeConfigurationError',
			code: 'runtime-configuration',
			phase: 'dispose',
			runtimeId: 'JAVA'
		});
		await expect(reentrantRun).rejects.toMatchObject({
			name: 'RuntimeConfigurationError',
			code: 'runtime-configuration',
			phase: 'dispose',
			runtimeId: 'JAVA'
		});
		await expect(sandbox.load('/replacement/')).rejects.toMatchObject({
			name: 'RuntimeConfigurationError',
			code: 'runtime-configuration',
			phase: 'dispose',
			runtimeId: 'JAVA'
		});
		await expect(sandbox.run('public class Later {}', false)).rejects.toMatchObject({
			name: 'RuntimeConfigurationError',
			code: 'runtime-configuration',
			phase: 'dispose',
			runtimeId: 'JAVA'
		});
		const uidAfterDisposal = sandbox.uid;
		sandbox.write('ignored input\n');
		sandbox.eof();
		expect(sandbox.pendingInput).toEqual([]);
		expect(sandbox.pendingEof).toBe(false);
		expect(readBufferedStdin(sandbox.buffer)).toBe('');
		sandbox.kill();
		expect(sandbox.uid).toBe(uidAfterDisposal);
		expect(worker.terminate).toHaveBeenCalledOnce();
		await sandbox.clear();
		expect(sandbox.pendingInput).toEqual([]);
		expect(sandbox.pendingEof).toBe(false);
		expect(readBufferedStdin(sandbox.buffer)).toBe('');
		expect(worker.terminate).toHaveBeenCalledOnce();
		expect(workerInstances).toHaveLength(1);
	});

	it('aborts pending Java assets and settles startup with one disposal cancellation', async () => {
		suppressAutoLoadAck = true;
		const sandbox = new Java();
		const progress = { set: vi.fn() };
		let finishLoader: ((value: Uint8Array) => void) | undefined;
		let loaderSignal: AbortSignal | undefined;
		let reentrantLoad: Promise<void> | undefined;
		let reentrantRun: Promise<boolean | string> | undefined;
		let reentrantDisposal: Promise<void> | undefined;
		const controller = new AbortController();
		const racingReason = new Error('Java external abort raced terminal disposal');
		const loader = vi.fn(({ signal }: { signal?: AbortSignal }) => {
			loaderSignal = signal;
			signal?.addEventListener(
				'abort',
				() => {
					controller.abort(racingReason);
					reentrantLoad = sandbox.load('/reentrant/');
					reentrantRun = sandbox.run('public class Reentrant {}', false);
					void reentrantLoad.catch(() => undefined);
					void reentrantRun.catch(() => undefined);
					reentrantDisposal = sandbox.dispose();
				},
				{ once: true }
			);
			return new Promise<Uint8Array>((resolve) => {
				finishLoader = resolve;
			});
		});
		const loading = sandbox.load(
			{ java: { loader } },
			'',
			true,
			[],
			{ signal: controller.signal },
			progress
		);
		const outcome = loading.catch((error) => error);

		await vi.waitFor(() => expect(workerInstances).toHaveLength(1));
		const worker = workerInstances[0];
		const staleHandler = worker.onmessage;
		worker.onmessage?.({
			data: { assetRequest: { id: 71, asset: 'compiler.wasm' } }
		} as MessageEvent<any>);
		await vi.waitFor(() => expect(loader).toHaveBeenCalledOnce());
		const progressCallsBeforeDisposal = progress.set.mock.calls.length;

		const firstDisposal = sandbox.dispose();
		const secondDisposal = sandbox.dispose();
		expect(secondDisposal).toBe(firstDisposal);
		expect(reentrantDisposal).toBe(firstDisposal);
		const cancellation = await outcome;
		await firstDisposal;

		expect(cancellation).toBe(Reflect.get(sandbox, 'disposeCancellation'));
		expect(cancellation).toMatchObject({
			name: 'CancelledError',
			code: 'cancelled',
			phase: 'dispose',
			runtimeId: 'JAVA',
			recoverable: false
		});
		expect(loaderSignal?.aborted).toBe(true);
		await expect(reentrantLoad).rejects.toMatchObject({
			name: 'RuntimeConfigurationError',
			code: 'runtime-configuration',
			phase: 'dispose',
			runtimeId: 'JAVA'
		});
		await expect(reentrantRun).rejects.toMatchObject({
			name: 'RuntimeConfigurationError',
			code: 'runtime-configuration',
			phase: 'dispose',
			runtimeId: 'JAVA'
		});
		expect(worker.terminate).toHaveBeenCalledOnce();
		finishLoader?.(new Uint8Array([1, 2, 3]));
		await Promise.resolve();
		await Promise.resolve();
		staleHandler?.({ data: { progress: 1, load: true } } as MessageEvent<any>);
		expect(progress.set).toHaveBeenCalledTimes(progressCallsBeforeDisposal);
		expect(worker.postMessage.mock.calls.some(([message]) => message.assetResponse)).toBe(
			false
		);
		expect(sandbox.worker).toBeUndefined();
		expect(sandbox.assetBridge).toBeNull();
		expect(sandbox.baseUrl).toBe('');
		expect(workerInstances).toHaveLength(1);
	});

	it('settles an active Java run, clears stdin, and ignores retained messages', async () => {
		const sandbox = new Java();
		const output = vi.fn();
		const diagnostic = vi.fn();
		sandbox.output = output;
		sandbox.oncompilerdiagnostic = diagnostic;
		await sandbox.load('/absproxy/5173');
		const worker = workerInstances[0];
		onPostMessage = () => undefined;
		const running = sandbox.run('public class Main {}', false);
		const outcome = running.catch((error) => error);
		const staleHandler = worker.onmessage;
		staleHandler?.({ data: { buffer: true } } as MessageEvent<any>);
		sandbox.write('42\n');
		sandbox.eof();
		expect(readBufferedStdin(sandbox.buffer)).toBe('42\n');
		expect(sandbox.pendingEof).toBe(true);

		await sandbox.dispose();
		const cancellation = await outcome;
		expect(cancellation).toBe(Reflect.get(sandbox, 'disposeCancellation'));
		expect(cancellation).toMatchObject({
			name: 'CancelledError',
			code: 'cancelled',
			phase: 'dispose',
			runtimeId: 'JAVA',
			recoverable: false
		});
		expect(worker.terminate).toHaveBeenCalledOnce();
		expect(sandbox.pendingInput).toEqual([]);
		expect(sandbox.waitingForInput).toBe(false);
		expect(sandbox.pendingEof).toBe(false);
		expect(readBufferedStdin(sandbox.buffer)).toBe('');

		staleHandler?.({
			data: {
				assetRequest: { id: 81, asset: 'compiler.wasm' },
				buffer: true,
				output: 'late output',
				diagnostic: { message: 'late diagnostic' },
				results: true
			}
		} as MessageEvent<any>);
		await Promise.resolve();
		expect(output).not.toHaveBeenCalled();
		expect(diagnostic).not.toHaveBeenCalled();
		expect(sandbox.output).toBeUndefined();
		expect(sandbox.oncompilerdiagnostic).toBeUndefined();
		expect(sandbox.assetBridge).toBeNull();
		expect(sandbox.waitingForInput).toBe(false);
	});

	it('does not create a Java replacement when trust-root retirement reenters disposal', async () => {
		const sandbox = new Java();
		let loaderSignal: AbortSignal | undefined;
		let reentrantDisposal: Promise<void> | undefined;
		let reentrantError: unknown;
		const loader = vi.fn(({ signal }: { signal?: AbortSignal }) => {
			loaderSignal = signal;
			signal?.addEventListener(
				'abort',
				() => {
					try {
						reentrantDisposal = sandbox.dispose();
					} catch (error) {
						reentrantError = error;
					}
				},
				{ once: true }
			);
			return new Promise<Uint8Array>(() => undefined);
		});
		await sandbox.load({ java: { baseUrl: '/first/', loader } });
		const retiredWorker = workerInstances[0];
		retiredWorker.onmessage?.({
			data: { assetRequest: { id: 91, asset: 'compiler.wasm' } }
		} as MessageEvent<any>);
		await vi.waitFor(() => expect(loader).toHaveBeenCalledOnce());

		const replacement = sandbox.load({ java: { baseUrl: '/second/', loader } });
		const outcome = replacement.catch((error) => error);
		await vi.waitFor(() => expect(reentrantDisposal ?? reentrantError).toBeDefined());

		expect(reentrantError).toBeUndefined();
		const cancellation = await outcome;
		expect(cancellation).toBe(Reflect.get(sandbox, 'disposeCancellation'));
		expect(sandbox.dispose()).toBe(reentrantDisposal);
		await reentrantDisposal;
		expect(loaderSignal?.aborted).toBe(true);
		expect(retiredWorker.terminate).toHaveBeenCalledOnce();
		expect(sandbox.worker).toBeUndefined();
		expect(sandbox.assetBridge).toBeNull();
		expect(sandbox.baseUrl).toBe('');
		expect(workerInstances).toHaveLength(1);
	});
});

describe('TeaVM Java snapshot evaluator worker', { timeout: 20_000 }, () => {
	const sandboxes: Java[] = [];
	const snapshot = { bindings: [{ name: 'value', type: 'int', value: '7' }] };

	// A cold dynamic java-parser import can exceed Vitest's default 1 s wait
	// when this file shares CPU with compiler and type-checking suites.
	const eventually = (assertion: () => void) => vi.waitFor(assertion, { timeout: 10_000 });

	function emit(worker: MockWorker, data: any) {
		worker.onmessage?.({ data } as MessageEvent<any>);
	}

	function evaluationRuns(worker: MockWorker) {
		return worker.postMessage.mock.calls
			.map(([message]) => message)
			.filter((message) => typeof message.code === 'string');
	}

	async function pausedTarget() {
		const sandbox = new Java();
		sandboxes.push(sandbox);
		const output = vi.fn();
		const events = vi.fn();
		sandbox.output = output;
		sandbox.ondebug = events;
		await sandbox.load({
			java: {
				baseUrl: '/snapshot-compiler/',
				allowedBaseUrls: ['/snapshot-mirror/'],
				loader: async () => new Uint8Array()
			}
		});
		const target = workerInstances[0];
		onPostMessage = (worker, message) => {
			if (message.load) queueMicrotask(() => emit(worker, { load: true }));
		};
		const code =
			'public class Main { public static void main(String[] args) { System.out.print("original-target-source"); } }';
		const running = sandbox.run(code, false, false, undefined, ['target-argument'], {
			debugMode: 'trace',
			activePath: 'project/Main.java',
			workspaceFiles: [
				{
					path: 'project/Helper.java',
					content: 'class Helper { static String text = "original-workspace-source"; }'
				}
			],
			stdin: 'target-input\n'
		});
		const completed = running.then(
			(value) => ({ value }),
			(error: unknown) => ({ error })
		);
		const runMessage = evaluationRuns(target)[0];
		const buffer = runMessage.javaDebug.buffer;
		if (!(buffer instanceof SharedArrayBuffer))
			throw new Error('SharedArrayBuffer unavailable');
		const pause = (stopId = 1) =>
			emit(target, {
				javaDebug: {
					stopId,
					event: {
						type: 'pause',
						reason: 'breakpoint',
						line: 3,
						frameId: stopId * 100 + 1,
						locals: [{ name: 'value', value: '7', type: 'int' }],
						callStack: [
							{
								id: stopId * 100 + 1,
								functionName: 'Main.main',
								line: 3,
								sourcePath: '/workspace/project/Main.java'
							}
						]
					}
				}
			});
		emit(target, { output: 'target-before-pause\n' });
		pause();
		const receive = () => {
			const command = readDebugCommand(
				buffer,
				false,
				() => emit(target, { javaDebug: { consumed: true } }),
				'Java'
			);
			return command ? JSON.parse(command) : command;
		};
		const answerContext = () => {
			const request = receive();
			expect(request).toMatchObject({ op: 'context' });
			emit(target, {
				javaDebug: { response: { id: request.id, stopId: request.stopId, value: snapshot } }
			});
			return request;
		};
		const evaluate = (expression: string) => {
			const pending = sandbox.debugEvaluate(expression);
			// Retain the original rejecting promise for assertions, but observe it now:
			// afterEach may cancel it if an earlier worker/message assertion fails.
			void pending.catch(() => undefined);
			return pending;
		};
		return {
			sandbox,
			target,
			output,
			events,
			completed,
			pause,
			receive,
			answerContext,
			evaluate
		};
	}

	beforeEach(() => {
		workerInstances.length = 0;
		suppressAutoLoadAck = false;
		onPostMessage = null;
		onWorkerConstruct = null;
	});

	afterEach(async () => {
		for (const sandbox of sandboxes.splice(0)) await sandbox.dispose();
		onPostMessage = null;
	});

	it('evaluates only a snapshot in a separate worker without resuming or printing into the target', async () => {
		const fixture = await pausedTarget();
		const result = fixture.evaluate('value + 4');
		expect(fixture.answerContext()).toMatchObject({ frameId: 101, stopId: 1 });
		await eventually(() => expect(workerInstances).toHaveLength(2));
		const evaluator = workerInstances[1];
		await eventually(() => expect(evaluationRuns(evaluator)).toHaveLength(1));
		const request = evaluationRuns(evaluator)[0];
		expect(request).toMatchObject({
			prepare: false,
			debugMode: 'none',
			javaDebug: undefined,
			cacheEvaluationArtifacts: true,
			workspaceFiles: [],
			args: ['7'],
			stdin: '',
			hasExplicitStdin: true
		});
		expect(request.code).toContain('value + 4');
		expect(request.code).not.toContain('original-target-source');
		expect(request.code).not.toContain('original-workspace-source');
		expect(request.activePath).not.toBe('project/Main.java');
		expect(evaluator.postMessage.mock.calls[0][0]).toMatchObject({
			load: true,
			assets: {
				baseUrl: new URL('/snapshot-compiler/', window.location.href).href,
				streamCompiler: false
			}
		});
		emit(evaluator, { output: '11', results: true });
		await expect(result).resolves.toBe('11');
		expect(fixture.output.mock.calls).toEqual([['target-before-pause\n']]);
		expect(fixture.events.mock.calls.map(([event]) => event.type)).toEqual(['pause']);
		expect(fixture.receive()).toBe('');
		expect(fixture.target.postMessage).toHaveBeenCalledTimes(2);
		expect(fixture.target.terminate).not.toHaveBeenCalled();
		expect(fixture.sandbox.exit).toBe(false);
		emit(fixture.target, { results: true });
		await expect(fixture.completed).resolves.toEqual({ value: true });
		expect(evaluator.terminate).toHaveBeenCalledOnce();
	});

	it('serializes simultaneous watches and reuses one evaluator worker', async () => {
		const fixture = await pausedTarget();
		const first = fixture.evaluate('value + 1');
		const second = fixture.evaluate('value + 2');
		fixture.answerContext();
		fixture.answerContext();
		await eventually(() => expect(workerInstances).toHaveLength(2));
		const evaluator = workerInstances[1];
		await eventually(() => expect(evaluationRuns(evaluator)).toHaveLength(1));
		expect(evaluationRuns(evaluator)[0].code).toContain('value + 1');
		emit(evaluator, { output: '8', results: true });
		await expect(first).resolves.toBe('8');
		await eventually(() => expect(evaluationRuns(evaluator)).toHaveLength(2));
		expect(evaluationRuns(evaluator)[1].code).toContain('value + 2');
		emit(evaluator, { output: '9', results: true });
		await expect(second).resolves.toBe('9');
		expect(workerInstances).toHaveLength(2);
		expect(evaluator.terminate).not.toHaveBeenCalled();
		expect(fixture.receive()).toBe('');
		expect(fixture.output.mock.calls).toEqual([['target-before-pause\n']]);
	});

	it.each(['control', 'resume', 'Stop', 'dispose'] as const)(
		'cancels active and queued evaluations on %s and ignores a stale worker reply',
		async (action) => {
			const fixture = await pausedTarget();
			const first = fixture.evaluate('value + 1');
			const second = fixture.evaluate('value + 2');
			fixture.answerContext();
			fixture.answerContext();
			await eventually(() => expect(workerInstances).toHaveLength(2));
			const evaluator = workerInstances[1];
			await eventually(() => expect(evaluationRuns(evaluator)).toHaveLength(1));
			const staleHandler = evaluator.onmessage;
			if (action === 'control') {
				fixture.sandbox.debugCommand('continue');
				expect(fixture.receive()).toEqual({ op: 'control', command: 'continue' });
			} else if (action === 'resume')
				emit(fixture.target, {
					javaDebug: { event: { type: 'resume', command: 'continue' } }
				});
			else if (action === 'Stop') fixture.sandbox.terminate('Stopped by test');
			else await fixture.sandbox.dispose();
			await expect(first).rejects.toThrow(/stale|stopped/);
			await expect(second).rejects.toThrow(/stale|stopped/);
			expect(evaluator.terminate).toHaveBeenCalledOnce();
			staleHandler?.({
				data: { output: 'stale evaluator result', results: true }
			} as MessageEvent<any>);
			await Promise.resolve();
			expect(evaluationRuns(evaluator)).toHaveLength(1);
			expect(workerInstances).toHaveLength(2);
			expect(fixture.output.mock.calls).toEqual([['target-before-pause\n']]);
			if (action === 'control' || action === 'resume') {
				expect(fixture.target.terminate).not.toHaveBeenCalled();
				fixture.pause(2);
				const current = fixture.evaluate('value + 3');
				fixture.answerContext();
				await eventually(() => expect(workerInstances).toHaveLength(3));
				const replacement = workerInstances[2];
				await eventually(() => expect(evaluationRuns(replacement)).toHaveLength(1));
				emit(replacement, { output: '10', results: true });
				await expect(current).resolves.toBe('10');
				expect(replacement.terminate).not.toHaveBeenCalled();
			} else {
				expect(fixture.target.terminate).toHaveBeenCalledOnce();
				await expect(fixture.completed).resolves.toHaveProperty('error');
			}
		}
	);

	it('keeps the target and a warmed evaluator reusable after expression source validation fails', async () => {
		const fixture = await pausedTarget();
		const first = fixture.evaluate('value');
		fixture.answerContext();
		await eventually(() => expect(workerInstances).toHaveLength(2));
		const evaluator = workerInstances[1];
		await eventually(() => expect(evaluationRuns(evaluator)).toHaveLength(1));
		emit(evaluator, { output: '7', results: true });
		await expect(first).resolves.toBe('7');
		const invalid = fixture.evaluate('value++');
		fixture.answerContext();
		await expect(invalid).rejects.toThrow(/mutation|unsupported/);
		expect(evaluationRuns(evaluator)).toHaveLength(1);
		expect(evaluator.terminate).not.toHaveBeenCalled();
		const next = fixture.evaluate('value + 2');
		fixture.answerContext();
		await eventually(() => expect(evaluationRuns(evaluator)).toHaveLength(2));
		emit(evaluator, { output: '9', results: true });
		await expect(next).resolves.toBe('9');
		expect(workerInstances).toHaveLength(2);
		expect(fixture.target.terminate).not.toHaveBeenCalled();
		expect(fixture.events.mock.calls.map(([event]) => event.type)).toEqual(['pause']);
		expect(fixture.output.mock.calls).toEqual([['target-before-pause\n']]);
	});
});
