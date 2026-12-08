import { AbortError } from '../../../core/src/error.js';
import type { DebugCommand } from '../types.js';

/** Commands for a trace running on the same event loop, including commands forwarded by a Worker. */
export class BrowserClangTraceCommands {
	readonly breakpoints = new Set<number>();
	pauseRequested = false;
	private interrupted = false;
	private paused?: {
		evaluate: (expression: string) => string;
		resolve: (command: DebugCommand) => void;
		reject: (error: Error) => void;
	};
	private lines = 0;
	private lastYield = 0;

	setBreakpoints(lines: readonly number[]) {
		this.breakpoints.clear();
		for (const line of lines)
			if (Number.isSafeInteger(line) && line > 0) this.breakpoints.add(line);
	}

	waitForResume(evaluate: (expression: string) => string) {
		this.pauseRequested = false;
		return new Promise<DebugCommand>((resolve, reject) => {
			this.paused = { evaluate, resolve, reject };
		});
	}

	dispatch(command: DebugCommand) {
		this.paused?.resolve(command);
		this.paused = undefined;
	}

	evaluate(expression: string) {
		return this.paused?.evaluate(expression) ?? '?';
	}

	interrupt() {
		this.interrupted = true;
		this.paused?.reject(new AbortError());
		this.paused = undefined;
	}

	/** Service live breakpoint changes and Pause even in a loop with no I/O or existing stops. */
	checkpoint(): Promise<void> | undefined {
		if (this.interrupted) throw new AbortError();
		if (++this.lines % 256 !== 0) return;
		const now = performance.now();
		if (now - this.lastYield < 16) return;
		this.lastYield = now;
		return new Promise((resolve) => setTimeout(resolve, 0));
	}
}
