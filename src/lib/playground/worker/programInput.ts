import { waitForBufferedStdin } from '../stdinBuffer';

type Reply = { control?: string; runId?: number; chunk?: string | null };

/** Owns the one pending terminal read in a reusable execution worker. */
export class WorkerProgramInput {
	private pending?: { runId: number; resolve: (chunk: string | null) => void };

	handleMessage(data: Reply) {
		if (data.control !== 'stdin') return false;
		if (this.pending && this.pending.runId === data.runId && data.chunk !== undefined) {
			const { resolve } = this.pending;
			this.pending = undefined;
			resolve(data.chunk);
		}
		return true;
	}

	forRun(stdin?: string, buffer?: ArrayBufferLike, runId?: number) {
		if (typeof stdin === 'string') {
			let input: string | null = stdin;
			return () => {
				const chunk = input;
				input = null;
				return chunk;
			};
		}
		if (buffer) {
			const view = new Int32Array(buffer);
			return () => waitForBufferedStdin(view, () => postMessage({ buffer: true }));
		}
		if (runId === undefined) return () => null;
		return () =>
			new Promise<string | null>((resolve) => {
				this.pending = { runId, resolve };
				postMessage({ buffer: true, runId });
			});
	}
}
