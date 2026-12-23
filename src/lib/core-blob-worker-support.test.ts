// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Reply = (worker: FakeWorker) => void;
let reply: Reply;
const workers: FakeWorker[] = [];
class FakeWorker {
	onmessage?: (event: { data: unknown }) => void;
	onerror?: (event: { preventDefault(): void }) => void;
	terminate = vi.fn();
	constructor() {
		workers.push(this);
		queueMicrotask(() => reply(this));
	}
}
const load = async () =>
	(await import('../../packages/core/src/blob-worker-support.js')).supportsBlobWorkers;

beforeEach(() => {
	vi.resetModules();
	vi.useFakeTimers();
	workers.length = 0;
	vi.stubGlobal('Worker', FakeWorker);
});
afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe('Blob Worker support', () => {
	it.each<[string, boolean, Reply]>([
		['a Worker reads the file', true, (worker) => worker.onmessage?.({ data: true })],
		['the file is refused', false, (worker) => worker.onmessage?.({ data: false })],
		['the Worker is blocked', false, (worker) => worker.onerror?.({ preventDefault() {} })],
		['the Worker never answers', false, () => vi.advanceTimersByTime(10_000)]
	])('is determined once when %s', async (_name, supported, answer) => {
		reply = answer;
		const revoke = vi.spyOn(URL, 'revokeObjectURL');
		const supportsBlobWorkers = await load();
		expect(await Promise.all([supportsBlobWorkers(), supportsBlobWorkers()])).toEqual([
			supported,
			supported
		]);
		expect(workers).toHaveLength(1);
		expect(workers[0].terminate).toHaveBeenCalledOnce();
		expect(revoke).toHaveBeenCalledTimes(2);
		expect(vi.getTimerCount()).toBe(0);
	});

	it('is false where Workers do not exist', async () => {
		vi.stubGlobal('Worker', undefined);
		expect(await (await load())()).toBe(false);
	});
});
