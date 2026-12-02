import {
	DEFAULT_RESTRICTED_RUNTIME_TRUST_PROFILE,
	type PlaygroundBindingOptions,
	type Sandbox,
	type SandboxLoader,
	type SandboxRuntimeAssets
} from '@wasm-idle/core';
import { effectScope, ref, shallowRef } from 'vue';
import { describe, expect, it, vi } from 'vitest';

import { useWasmIdleHost, useWasmIdlePlayground } from '../src/index.js';

describe('useWasmIdlePlayground', () => {
	it('does not unwrap ordinary runtime asset objects that contain a value field', () => {
		const runtimeAssets = {
			rootUrl: '/runtime',
			value: 'runtime-profile-v1'
		} as unknown as SandboxRuntimeAssets;
		const loadSandbox = vi.fn() as SandboxLoader;

		const binding = useWasmIdlePlayground(runtimeAssets, loadSandbox);

		expect(binding.value.runtimeAssets).toBe(runtimeAssets);
	});

	it('passes binding options through and replaces the binding when they change', async () => {
		const terminate = vi.fn();
		const sandbox = {
			constructor: Object,
			eof: vi.fn(),
			load: vi.fn(async () => undefined),
			run: vi.fn(async () => true),
			terminate,
			clear: vi.fn(async () => undefined)
		} satisfies Sandbox;
		const trustProfile = DEFAULT_RESTRICTED_RUNTIME_TRUST_PROFILE;
		const options = shallowRef<PlaygroundBindingOptions | undefined>({ trustProfile });
		const binding = useWasmIdlePlayground('/runtime', async () => sandbox, options);
		const first = binding.value;
		await first.load('C');

		expect(first.trustProfile?.profileId).toBe(trustProfile.profileId);

		options.value = undefined;

		await vi.waitFor(() => expect(terminate).toHaveBeenCalledTimes(1));
		expect(binding.value).not.toBe(first);
		expect(binding.value.trustProfile).toBeUndefined();
		await binding.value.dispose();
	});

	it('stops replacing the binding after explicit teardown outside an effect scope', async () => {
		const assets = shallowRef('/first');
		const binding = useWasmIdlePlayground(assets, vi.fn() as SandboxLoader);
		const first = binding.value;
		assets.value = '/second';
		const last = binding.value;
		expect(last).not.toBe(first);
		await first.dispose();
		assets.value = '/third';
		const active = binding.value;
		expect(active).not.toBe(last);
		await active.dispose();
		assets.value = '/fourth';
		expect(binding.value).toBe(active);
	});

	it('passes binding options through useWasmIdleHost', async () => {
		const trustProfile = DEFAULT_RESTRICTED_RUNTIME_TRUST_PROFILE;

		const host = useWasmIdleHost('/runtime', vi.fn() as SandboxLoader, { trustProfile });

		expect(host.binding.value.trustProfile?.profileId).toBe(trustProfile.profileId);
		expect(host.terminalProps.value.trustProfile).toBe(host.binding.value.trustProfile);
		await host.dispose();
	});

	it('disposes the current binding and terminal through the host lifecycle', async () => {
		const terminate = vi.fn();
		const destroy = vi.fn(async () => undefined);
		const sandbox = {
			constructor: Object,
			eof: vi.fn(),
			load: vi.fn(async () => undefined),
			run: vi.fn(async () => true),
			terminate,
			clear: vi.fn(async () => undefined)
		} satisfies Sandbox;
		const host = useWasmIdleHost('/runtime', async () => sandbox);
		host.setTerminal({ destroy } as never);
		await host.binding.value.load('C');

		await host.dispose();

		expect(destroy).toHaveBeenCalledTimes(1);
		expect(terminate).toHaveBeenCalledTimes(1);
		expect(host.terminal.value).toBeUndefined();
	});

	it('still disposes the binding when terminal destruction fails', async () => {
		const terminalError = new Error('terminal destroy failed');
		const terminate = vi.fn();
		const destroy = vi.fn(async () => {
			throw terminalError;
		});
		const sandbox = {
			constructor: Object,
			eof: vi.fn(),
			load: vi.fn(async () => undefined),
			run: vi.fn(async () => true),
			terminate,
			clear: vi.fn(async () => undefined)
		} satisfies Sandbox;
		const host = useWasmIdleHost('/runtime', async () => sandbox);
		host.setTerminal({ destroy } as never);
		await host.binding.value.load('C');

		await expect(host.dispose()).rejects.toBe(terminalError);

		expect(destroy).toHaveBeenCalledTimes(1);
		expect(terminate).toHaveBeenCalledTimes(1);
		expect(host.terminal.value).toBeUndefined();

		await host.dispose();
		expect(destroy).toHaveBeenCalledTimes(1);
		expect(terminate).toHaveBeenCalledTimes(1);
	});

	it('disposes the terminal and binding when the owning effect scope ends', async () => {
		const terminate = vi.fn();
		const destroy = vi.fn(async () => undefined);
		const sandbox = {
			constructor: Object,
			eof: vi.fn(),
			load: vi.fn(async () => undefined),
			run: vi.fn(async () => true),
			terminate,
			clear: vi.fn(async () => undefined)
		} satisfies Sandbox;
		const scope = effectScope();
		const host = scope.run(() => useWasmIdleHost('/runtime', async () => sandbox))!;
		host.setTerminal({ destroy } as never);
		await host.binding.value.load('C');

		scope.stop();
		await vi.waitFor(() => {
			expect(destroy).toHaveBeenCalledTimes(1);
			expect(terminate).toHaveBeenCalledTimes(1);
		});
		await host.dispose();

		expect(destroy).toHaveBeenCalledTimes(1);
		expect(terminate).toHaveBeenCalledTimes(1);
		expect(host.terminal.value).toBeUndefined();
	});

	it('consumes host cleanup failures when the owning effect scope ends', async () => {
		const terminate = vi.fn();
		const destroy = vi.fn(async () => {
			throw new Error('terminal destroy failed');
		});
		const sandbox = {
			constructor: Object,
			eof: vi.fn(),
			load: vi.fn(async () => undefined),
			run: vi.fn(async () => true),
			terminate,
			clear: vi.fn(async () => undefined)
		} satisfies Sandbox;
		const scope = effectScope();
		const host = scope.run(() => useWasmIdleHost('/runtime', async () => sandbox))!;
		host.setTerminal({ destroy } as never);
		await host.binding.value.load('C');
		const unhandled: unknown[] = [];
		const onUnhandled = (reason: unknown) => unhandled.push(reason);
		process.on('unhandledRejection', onUnhandled);

		try {
			scope.stop();
			await new Promise((resolve) => setTimeout(resolve, 0));

			expect(destroy).toHaveBeenCalledTimes(1);
			expect(terminate).toHaveBeenCalledTimes(1);
			expect(unhandled).toEqual([]);
		} finally {
			process.off('unhandledRejection', onUnhandled);
		}
	});

	it('consumes binding cleanup failures during reactive replacement', async () => {
		const cleanupError = new Error('binding cleanup failed');
		const terminate = vi.fn(() => {
			throw cleanupError;
		});
		const sandbox = {
			constructor: Object,
			eof: vi.fn(),
			load: vi.fn(async () => undefined),
			run: vi.fn(async () => true),
			terminate,
			clear: vi.fn(async () => undefined)
		} satisfies Sandbox;
		const runtimeAssets = shallowRef<SandboxRuntimeAssets>('/runtime-a');
		const binding = useWasmIdlePlayground(runtimeAssets, async () => sandbox);
		await binding.value.load('C');
		const unhandled: unknown[] = [];
		const onUnhandled = (reason: unknown) => unhandled.push(reason);
		process.on('unhandledRejection', onUnhandled);

		try {
			runtimeAssets.value = '/runtime-b';
			void binding.value;
			await new Promise((resolve) => setTimeout(resolve, 0));

			expect(terminate).toHaveBeenCalledTimes(1);
			expect(unhandled).toEqual([]);
		} finally {
			process.off('unhandledRejection', onUnhandled);
			await binding.value.dispose();
		}
	});
});

it('shares pending terminal destruction between concurrent dispose callers', async () => {
	const host = useWasmIdleHost('/runtime', vi.fn() as SandboxLoader);
	let fail!: (error: Error) => void;
	const terminal = { destroy: vi.fn(() => new Promise<void>((_resolve, reject) => { fail = reject; })) };
	host.setTerminal(terminal as never);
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

it('recreates the binding when a reactive prewarm option changes in place', async () => {
	const options = ref({ prewarm: false });
	const binding = useWasmIdlePlayground('', vi.fn() as SandboxLoader, options);
	const first = binding.value;
	options.value.prewarm = true;
	expect(binding.value).not.toBe(first);
	await binding.value.dispose();
});
