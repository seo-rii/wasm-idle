import { expect, it, vi } from 'vitest';

import { createTraceDebugAdapter } from '../../src/adapter/index.js';

it('preserves the receiver of class-backed evaluation controls', async () => {
	class Control {
		#value = '42';
		debugCommand = vi.fn();
		setBreakpoints = vi.fn();
		stop = vi.fn();
		debugEvaluate() {
			return this.#value;
		}
	}
	const adapter = createTraceDebugAdapter({ control: new Control(), launch: vi.fn() });
	await expect(adapter.evaluate('x')).resolves.toMatchObject({ result: '42' });
});
