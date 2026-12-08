import { describe, expect, it, vi } from 'vitest';
import { StaticPullStdinHost } from './staticServiceStdin';

describe('message-based static worker stdin', () => {
	it('preserves UTF-8 input and EOF across reads before and after enqueue', () => {
		const send = vi.fn();
		const host = new StaticPullStdinHost({ protocol: 'wasm-idle-message-stdin' }, 12, send);
		host.enqueue('한글');
		host.consumerRequestedInput();
		expect(send.mock.calls).toEqual([['한글']]);
		host.consumerRequestedInput();
		host.enqueue('🙂\n');
		host.close();
		expect(send.mock.calls).toEqual([['한글'], ['🙂\n']]);
		host.consumerRequestedInput();
		expect(send).toHaveBeenLastCalledWith(null);
	});
	it('applies the byte limit and discards queued input on cancellation', () => {
		const send = vi.fn();
		const host = new StaticPullStdinHost({ protocol: 'wasm-idle-message-stdin' }, 4, send);
		host.enqueue('🙂');
		expect(() => host.enqueue('x')).toThrow(RangeError);
		host.cancel();
		expect(() => host.enqueue('x')).toThrow('closed');
		expect(send).not.toHaveBeenCalled();
	});
});
