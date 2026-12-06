import {
	DEFAULT_RESTRICTED_RUNTIME_TRUST_PROFILE,
	createPlaygroundBinding,
	type PlaygroundBinding,
	type PlaygroundBindingOptions,
	type Sandbox,
	type SandboxLoader,
	type SandboxRuntimeAssets
} from '@wasm-idle/core';
import { Activity, StrictMode, act, createElement, useEffect, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useWasmIdleHost, useWasmIdlePlayground, type ReactWasmIdleHost } from '../src/index.js';

vi.mock('@wasm-idle/core', async (importOriginal) => {
	const core = await importOriginal<typeof import('@wasm-idle/core')>();
	return {
		...core,
		createPlaygroundBinding: vi.fn(
			(...args: Parameters<typeof core.createPlaygroundBinding>) => {
				const binding = core.createPlaygroundBinding(...args);
				binding.dispose = vi.fn(binding.dispose);
				return binding;
			}
		)
	};
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function createSandboxLoader(terminate: () => void = vi.fn()) {
	const loadSandbox: SandboxLoader = vi.fn(
		async () =>
			({
				constructor: Object,
				eof: vi.fn(),
				load: vi.fn(async () => undefined),
				run: vi.fn(async () => true),
				terminate,
				clear: vi.fn(async () => undefined)
			}) satisfies Sandbox
	);
	return { terminate, loadSandbox };
}

function Playground(props: {
	runtimeAssets: SandboxRuntimeAssets;
	loadSandbox: SandboxLoader;
	options?: PlaygroundBindingOptions;
	rendered: PlaygroundBinding[];
}) {
	props.rendered.push(
		useWasmIdlePlayground(props.runtimeAssets, props.loadSandbox, props.options)
	);
	return null;
}

function Host(props: {
	loadSandbox: SandboxLoader;
	options?: PlaygroundBindingOptions;
	rendered: ReactWasmIdleHost[];
}) {
	props.rendered.push(useWasmIdleHost('/runtime', props.loadSandbox, props.options));
	return null;
}

let root: Root;

async function renderStrict(node: ReactNode) {
	await act(async () => root.render(createElement(StrictMode, null, node)));
}

beforeEach(() => {
	root = createRoot(document.createElement('div'));
});

afterEach(async () => {
	await act(async () => root.unmount());
	vi.mocked(createPlaygroundBinding).mockClear();
});

describe('useWasmIdlePlayground', () => {
	it('keeps a live binding after StrictMode replays its mount effects', async () => {
		const { terminate, loadSandbox } = createSandboxLoader();
		const rendered: PlaygroundBinding[] = [];

		await renderStrict(
			createElement(Playground, { runtimeAssets: '/runtime', loadSandbox, rendered })
		);
		const binding = rendered.at(-1)!;

		expect(binding.dispose).not.toHaveBeenCalled();
		await binding.load('C');

		await act(async () => root.unmount());

		await vi.waitFor(() => expect(terminate).toHaveBeenCalledTimes(1));
		expect(binding.dispose).toHaveBeenCalledTimes(1);
	});

	it('never hands a disposed binding to effects replayed by StrictMode', async () => {
		const { loadSandbox } = createSandboxLoader();
		const loads: Promise<unknown>[] = [];
		function Consumer() {
			const binding = useWasmIdlePlayground('/runtime', loadSandbox);
			useEffect(() => {
				loads.push(binding.load('C'));
			}, [binding]);
			return null;
		}

		await renderStrict(createElement(Consumer));

		expect(loads.length).toBeGreaterThan(1);
		await expect(Promise.all(loads)).resolves.toHaveLength(loads.length);
	});

	it('replaces the binding when its identity changes and disposes the old one once', async () => {
		const { terminate, loadSandbox } = createSandboxLoader();
		const rendered: PlaygroundBinding[] = [];
		const renderPlayground = (runtimeAssets: SandboxRuntimeAssets) =>
			renderStrict(
				createElement(Playground, {
					runtimeAssets,
					loadSandbox,
					options: { prewarm: false },
					rendered
				})
			);

		await renderPlayground('/runtime-a');
		const first = rendered.at(-1)!;
		await first.load('C');
		await renderPlayground('/runtime-a');

		expect(rendered.at(-1)).toBe(first);

		await renderPlayground('/runtime-b');
		const second = rendered.at(-1)!;

		expect(second).not.toBe(first);
		await vi.waitFor(() => expect(terminate).toHaveBeenCalledTimes(1));
		expect(first.dispose).toHaveBeenCalledTimes(1);
		expect(second.dispose).not.toHaveBeenCalled();
		expect(createPlaygroundBinding).toHaveBeenLastCalledWith(
			'/runtime-b',
			expect.any(Function),
			{
				prewarm: false
			}
		);
		await second.load('C');
		expect(loadSandbox).toHaveBeenLastCalledWith('C');
	});

	it('keeps a running sandbox when a render only reorders option properties', async () => {
		const { loadSandbox, terminate } = createSandboxLoader();
		const rendered: PlaygroundBinding[] = [];
		const render = (options: PlaygroundBindingOptions) => renderStrict(createElement(Playground, {
			runtimeAssets: '/runtime', loadSandbox, rendered, options
		}));
		await render({ persistentCache: { maxBytes: 1024, maxEntries: 2 } });
		const first = rendered.at(-1)!;
		const sandbox = await first.load('C');
		await render({ persistentCache: { maxEntries: 2, maxBytes: 1024 } });
		expect(rendered.at(-1)).toBe(first);
		await expect(sandbox.run('', false)).resolves.toBe(true);
		expect(terminate).not.toHaveBeenCalled();
	});

	it('keeps the binding when re-rendered with equal inline arguments', async () => {
		const { loadSandbox } = createSandboxLoader();
		const latestLoadSandbox = createSandboxLoader().loadSandbox;
		const rendered: PlaygroundBinding[] = [];
		const renderPlayground = (rootUrl: string, loader: SandboxLoader) =>
			renderStrict(
				createElement(Playground, {
					runtimeAssets: { rootUrl, python: { baseUrl: `${rootUrl}/python` } },
					loadSandbox: (language) => loader(language),
					options: {
						persistentCache: { maxEntries: 8 },
						trustProfile: structuredClone(DEFAULT_RESTRICTED_RUNTIME_TRUST_PROFILE)
					},
					rendered
				})
			);

		await renderPlayground('/runtime', loadSandbox);
		const first = rendered.at(-1)!;
		const created = vi.mocked(createPlaygroundBinding).mock.calls.length;
		await renderPlayground('/runtime', loadSandbox);
		await renderPlayground('/runtime', latestLoadSandbox);

		expect(rendered.at(-1)).toBe(first);
		expect(createPlaygroundBinding).toHaveBeenCalledTimes(created);
		expect(first.dispose).not.toHaveBeenCalled();
		await first.load('C');
		expect(loadSandbox).not.toHaveBeenCalled();
		expect(latestLoadSandbox).toHaveBeenCalledWith('C');

		await renderPlayground('/runtime-next', latestLoadSandbox);

		expect(rendered.at(-1)).not.toBe(first);
		await vi.waitFor(() => expect(first.dispose).toHaveBeenCalledTimes(1));
	});

	it('uses the newly committed loader after a different loader prewarmed the same language', async () => {
		const rendered: PlaygroundBinding[] = [];
		const old = createSandboxLoader();
		const next = createSandboxLoader();
		const render = (loadSandbox: SandboxLoader) => renderStrict(createElement(Playground, {
			runtimeAssets: '/runtime', loadSandbox, rendered, options: { prewarm: true }
		}));
		const oldVisibility = Object.getOwnPropertyDescriptor(document, 'visibilityState');
		Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
		try {
			await render(old.loadSandbox);
			const binding = rendered.at(-1)!;
			expect(await binding.prewarm!('C')).toBe(true);
			await render(next.loadSandbox);
			expect(rendered.at(-1)).toBe(binding);
			await binding.load('C');
			expect(next.loadSandbox).toHaveBeenCalledWith('C');
			expect(old.terminate).toHaveBeenCalledOnce();
		} finally {
			if (oldVisibility) Object.defineProperty(document, 'visibilityState', oldVisibility);
			else Reflect.deleteProperty(document, 'visibilityState');
		}
	});

	it('reports invalid runtime assets from load() instead of during render', async () => {
		const { loadSandbox } = createSandboxLoader();
		const rendered: PlaygroundBinding[] = [];
		const runtimeAssets = { runtimeProfiles: { c: { profileId: '' } } } as never;

		await renderStrict(createElement(Playground, { runtimeAssets, loadSandbox, rendered }));

		await expect(rendered.at(-1)!.load('C')).rejects.toThrow(TypeError);
	});

	it('recreates a binding that was released while hidden by Activity', async () => {
		const { loadSandbox } = createSandboxLoader();
		const rendered: PlaygroundBinding[] = [];
		const renderPlayground = (mode: 'hidden' | 'visible') =>
			renderStrict(
				createElement(Activity, {
					mode,
					children: createElement(Playground, {
						runtimeAssets: '/runtime',
						loadSandbox,
						rendered
					})
				})
			);

		await renderPlayground('visible');
		const first = rendered.at(-1)!;
		await renderPlayground('hidden');
		await vi.waitFor(() => expect(first.dispose).toHaveBeenCalledTimes(1));
		await renderPlayground('visible');
		const second = rendered.at(-1)!;

		expect(second).not.toBe(first);
		expect(first.dispose).toHaveBeenCalledTimes(1);
		expect(second.dispose).not.toHaveBeenCalled();
		await second.load('C');
	});

	it('never hands the released binding to effects run by an Activity reveal', async () => {
		const { loadSandbox } = createSandboxLoader();
		const loads: Promise<unknown>[] = [];
		const bindings: PlaygroundBinding[] = [];
		function Consumer() {
			const binding = useWasmIdlePlayground('/runtime', loadSandbox);
			useEffect(() => {
				bindings.push(binding);
				loads.push(binding.load('C'));
			}, [binding]);
			return null;
		}
		const renderConsumer = (mode: 'hidden' | 'visible') =>
			renderStrict(createElement(Activity, { mode, children: createElement(Consumer) }));

		await renderConsumer('visible');
		const first = bindings.at(-1)!;
		await renderConsumer('hidden');
		await vi.waitFor(() => expect(first.dispose).toHaveBeenCalledTimes(1));
		bindings.length = 0;
		loads.length = 0;
		await renderConsumer('visible');

		expect(bindings.length).toBeGreaterThan(0);
		expect(bindings).not.toContain(first);
		await expect(Promise.all(loads)).resolves.toHaveLength(loads.length);
	});

	it('recreates a released binding when an Activity reveal skips rendering the hook', async () => {
		const { loadSandbox } = createSandboxLoader();
		const rendered: PlaygroundBinding[] = [];
		// Reusing the element lets React bail out of rendering Playground when it is shown again.
		const playground = createElement(Playground, {
			runtimeAssets: '/runtime',
			loadSandbox,
			rendered
		});
		const renderPlayground = (mode: 'hidden' | 'visible') =>
			renderStrict(createElement(Activity, { mode, children: playground }));

		await renderPlayground('visible');
		const first = rendered.at(-1)!;
		await renderPlayground('hidden');
		await vi.waitFor(() => expect(first.dispose).toHaveBeenCalledTimes(1));
		const renders = rendered.length;
		await renderPlayground('visible');
		const second = rendered.at(-1)!;

		expect(rendered.length).toBeGreaterThan(renders);
		expect(second).not.toBe(first);
		expect(second.dispose).not.toHaveBeenCalled();
		await second.load('C');
	});
});

describe('useWasmIdleHost', () => {
	it('passes binding options through to the core binding', async () => {
		const { loadSandbox } = createSandboxLoader();
		const rendered: ReactWasmIdleHost[] = [];
		const options = { trustProfile: DEFAULT_RESTRICTED_RUNTIME_TRUST_PROFILE };

		await renderStrict(createElement(Host, { loadSandbox, options, rendered }));
		const host = rendered.at(-1)!;

		expect(createPlaygroundBinding).toHaveBeenLastCalledWith(
			'/runtime',
			expect.any(Function),
			options
		);
		expect(host.binding.trustProfile?.profileId).toBe(
			DEFAULT_RESTRICTED_RUNTIME_TRUST_PROFILE.profileId
		);
		expect(host.terminalProps.trustProfile).toBe(host.binding.trustProfile);
		expect(host.binding.dispose).not.toHaveBeenCalled();
	});

	it('keeps a registered terminal alive when StrictMode replays effects', async () => {
		const { loadSandbox } = createSandboxLoader();
		const destroy = vi.fn(async () => undefined);
		const terminal = { destroy } as never;
		const rendered: ReactWasmIdleHost[] = [];
		function TerminalHost() {
			const host = useWasmIdleHost('/runtime', loadSandbox);
			const { setTerminal } = host;
			useEffect(() => setTerminal(terminal), [setTerminal]);
			rendered.push(host);
			return null;
		}

		await renderStrict(createElement(TerminalHost));

		expect(destroy).not.toHaveBeenCalled();
		expect(rendered.at(-1)!.terminal).toBe(terminal);
		expect(rendered.at(-1)!.terminalRef.current).toBe(terminal);

		await act(async () => root.unmount());

		await vi.waitFor(() => expect(destroy).toHaveBeenCalledTimes(1));
	});

	it('destroys and clears the terminal when hidden by Activity', async () => {
		const { loadSandbox } = createSandboxLoader();
		const destroy = vi.fn(async () => undefined);
		const rendered: ReactWasmIdleHost[] = [];
		const renderHost = (mode: 'hidden' | 'visible') =>
			renderStrict(
				createElement(Activity, {
					mode,
					children: createElement(Host, { loadSandbox, rendered })
				})
			);

		await renderHost('visible');
		await act(async () => rendered.at(-1)!.setTerminal({ destroy } as never));
		await renderHost('hidden');

		await vi.waitFor(() => expect(destroy).toHaveBeenCalledTimes(1));
		expect(rendered.at(-1)!.terminal).toBeUndefined();
		expect(rendered.at(-1)!.terminalRef.current).toBeUndefined();
	});

	it('still disposes the binding when terminal destruction fails', async () => {
		const { terminate, loadSandbox } = createSandboxLoader();
		const terminalError = new Error('terminal destroy failed');
		const destroy = vi.fn(async () => {
			throw terminalError;
		});
		const rendered: ReactWasmIdleHost[] = [];
		await renderStrict(createElement(Host, { loadSandbox, rendered }));
		await act(async () => rendered.at(-1)!.setTerminal({ destroy } as never));
		const host = rendered.at(-1)!;
		await host.binding.load('C');

		await act(async () => {
			await expect(host.dispose()).rejects.toBe(terminalError);
		});

		expect(destroy).toHaveBeenCalledTimes(1);
		expect(host.binding.dispose).toHaveBeenCalledTimes(1);
		expect(terminate).toHaveBeenCalledTimes(1);
		expect(rendered.at(-1)!.terminal).toBeUndefined();
	});

	it('reports terminal and binding cleanup failures together', async () => {
		const terminalError = new Error('terminal destroy failed');
		const bindingError = new Error('binding cleanup failed');
		const { loadSandbox } = createSandboxLoader(() => {
			throw bindingError;
		});
		const rendered: ReactWasmIdleHost[] = [];
		await renderStrict(createElement(Host, { loadSandbox, rendered }));
		await act(async () =>
			rendered.at(-1)!.setTerminal({
				destroy: async () => {
					throw terminalError;
				}
			} as never)
		);
		const host = rendered.at(-1)!;
		await host.binding.load('C');

		let failure: unknown;
		await act(async () => {
			failure = await host.dispose().catch((error: unknown) => error);
		});

		expect(failure).toBeInstanceOf(AggregateError);
		expect((failure as AggregateError).errors).toEqual([terminalError, bindingError]);
	});
});

it('shares pending terminal destruction between concurrent dispose callers', async () => {
	const rendered: ReactWasmIdleHost[] = [];
	const { loadSandbox } = createSandboxLoader();
	await renderStrict(createElement(Host, { loadSandbox, rendered }));
	const host = rendered.at(-1)!;
	let fail!: (error: Error) => void;
	const terminal = { destroy: vi.fn(() => new Promise<void>((_resolve, reject) => { fail = reject; })) };
	await act(async () => host.setTerminal(terminal as never));
	await act(async () => {
		const first = host.dispose().catch((error: unknown) => error);
		let settled = false;
		const second = host.dispose().catch((error: unknown) => error).finally(() => { settled = true; });
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(settled).toBe(false);
		const error = new Error('terminal destruction failed');
		fail(error);
		await expect(Promise.all([first, second])).resolves.toEqual([error, error]);
		expect(terminal.destroy).toHaveBeenCalledOnce();
	});
});
