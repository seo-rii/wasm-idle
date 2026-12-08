// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest';
import { supportsJspi } from '@wasm-idle/llvm-core/clang/jspi';

// Both WASI guests assert that fd_read returns 'A', then zero bytes. The reactor reads 'A'
// in _initialize and checks EOF in main, so each exported entry must support suspension.
const guests = {
	command:
		'AGFzbQEAAAABEANgBH9/f38Bf2AAAX9gAAACIgEWd2FzaV9zbmFwc2hvdF9wcmV2aWV3MQdmZF9yZWFkAAADBQQBAgICBQMBAAEHEwIGbWVtb3J5AgAGX3N0YXJ0AAQKQQQVAEEAQQBBAUEgEAAEQAALQSAoAgALGQAQAUEBRwRAAAtBwAAtAABBwQBHBEAACwsIABABBEAACwsGABACEAMLCw4BAEEACwhAAAAAAQAAAA==',
	reactor:
		'AGFzbQEAAAABEANgBH9/f38Bf2AAAX9gAAACIgEWd2FzaV9zbmFwc2hvdF9wcmV2aWV3MQdmZF9yZWFkAAADBAMBAgIFAwEAAQcfAwZtZW1vcnkCAAtfaW5pdGlhbGl6ZQACBG1haW4AAwo6AxUAQQBBAEEBQSAQAARAAAtBICgCAAsZABABQQFHBEAAC0HAAC0AAEHBAEcEQAALCwgAEAEEQAALCwsOAQBBAAsIQAAAAAEAAAA='
};
afterEach(() => {
	vi.unstubAllGlobals();
	vi.resetModules();
});
it.skipIf(!supportsJspi()).each(Object.entries(guests))(
	'suspends a TinyGo %s for live input and EOF',
	async (_, encoded) => {
		const scope = {} as { onmessage(event: { data: object }): Promise<void> };
		const post = vi.fn();
		vi.stubGlobal('self', scope);
		vi.stubGlobal('postMessage', post);
		await import('./tinygo');
		const send = (data: object) => scope.onmessage({ data });
		const execution = send({
			artifact: Uint8Array.from(atob(encoded), (char) => char.charCodeAt(0)),
			runId: 42
		});
		const requests = () =>
			post.mock.calls.filter(([data]) => data.buffer && data.runId === 42).length;
		await vi.waitFor(() => expect(requests()).toBe(1));
		await send({ control: 'stdin', runId: 41, chunk: 'X' });
		await send({ control: 'stdin', runId: 42, chunk: 'A' });
		await vi.waitFor(() => expect(requests()).toBe(2));
		await send({ control: 'stdin', runId: 42, chunk: null });
		await execution;
		expect(post).toHaveBeenLastCalledWith({ results: true });
	}
);
