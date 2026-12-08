// @vitest-environment node
import { readFileSync } from 'node:fs';
import { getJspi } from '@wasm-idle/llvm-core/clang/jspi';
import { expect, it, vi } from 'vitest';

it.skipIf(!getJspi())('reads files from synchronous VM callbacks and suspends only the terminal', async () => {
	const jspi = getJspi()!;
	const module = new WebAssembly.Module(readFileSync(new URL('./conditional-fd-read.wasm', import.meta.url)));
	let resume!: (result: number) => void;
	const sync = vi.fn(() => 7);
	const instance = new WebAssembly.Instance(module, {
		io: {
			interactive: (fd: number) => Number(fd === 0),
			sync,
			suspend: new jspi.Suspending(() => new Promise<number>(resolve => { resume = resolve; }))
		}
	});
	const read = instance.exports.fd_read as (...args: number[]) => number;
	expect(read(4, 8, 2, 32)).toBe(7);
	expect(sync).toHaveBeenCalledWith(4, 8, 2, 32);
	// Omitted i32 arguments select descriptor zero in Wasm.
	const waiting = jspi.promising(read)();
	resume(11);
	await expect(waiting).resolves.toBe(11);
	expect(sync).toHaveBeenCalledTimes(1);
});
