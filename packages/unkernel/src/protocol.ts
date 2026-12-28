import type { JudgeJob } from './aonohako.js';
import type { UnkernelRunResult } from './types.js';

/** Owns its whole buffer, so that it can move between threads without a copy. */
export type Bytes = Uint8Array<ArrayBuffer>;

/**
 * What every guest needs, except the kernel. Blobs cross to a thread without copying their
 * bytes on the page's thread.
 */
export interface GuestFiles {
	sdkUrl: string;
	distro: Blob;
	emulator: Blob;
	/** Metered emulator, with no limit (true) or the same per-run limit on every restore. */
	durante?: true | bigint;
	launcher: Blob;
	/** Paths below /usr/lib/locale. */
	locale: Map<string, Blob>;
	/** Uncompressed tar for /usr/share/zoneinfo, shared across this runner's Workers. */
	zoneinfo?: Blob;
	/** Uncompressed tar for /usr/lib/x86_64-linux-gnu, including gconv dependencies. */
	gconv?: Blob;
}

/** What a guest starts from. */
export interface GuestSource {
	kernelUrl: string;
	cpus: number;
	/** Explicit RAM request for every guest owned by this runner. */
	memoryMiB?: number;
	/** The kernel for this number of CPUs, once a guest compiled it. */
	module?: WebAssembly.Module;
	/** Restore this instead of booting. The thread sends it back with `returned`. */
	snapshot?: Bytes;
	/** The program that the snapshot still reads from /input. */
	elf?: Bytes;
}

/** Only the optional Durante module on the page decodes a guest's report. */
export type GuestRunResult = Omit<UnkernelRunResult, 'durante'> & { report?: ArrayBuffer };

/** A thread answers one request at a time, with `done` or `error`. */
export interface GuestRequests {
	open: { request: { source: GuestSource }; result: OpenedGuest };
	/** Bring a program from a clean guest to its checkpoint. */
	load: { request: { elf: Bytes; job?: JudgeJob; once: boolean }; result: Bytes | undefined };
	/** Continue from the checkpoint. Without `input`, the guest asks with `read`. */
	run: { request: { input: Uint8Array | null; job?: JudgeJob }; result: GuestRunResult };
	/** After a run: the code that it translated. */
	blocks: { request: object; result: Bytes };
	/** Translate code at the checkpoint. Without a result, the guest is no longer usable. */
	warm: { request: { blocks: Bytes }; result: Bytes | undefined };
}

export interface OpenedGuest {
	module: WebAssembly.Module;
	/** Only of a guest that booted. */
	snapshot?: Bytes;
}

export type GuestRequest =
	/** The first message. The thread answers it with `prepared` or `error`. */
	| { type: 'prepare'; files: GuestFiles }
	| { [T in keyof GuestRequests]: { type: T } & GuestRequests[T]['request'] }[keyof GuestRequests]
	/** Answers `read`. `null` ends the input. */
	| { type: 'input'; bytes: Uint8Array | null };

export type GuestEvent = { type: 'started' | 'read' } | { type: 'stdout' | 'stderr'; text: string };

export type GuestResponse =
	| GuestEvent
	/** The thread has loaded everything that a guest needs. */
	| { type: 'prepared' }
	/** The guest has read its snapshot. */
	| { type: 'returned'; snapshot: Bytes }
	| { type: 'done'; result: GuestRequests[keyof GuestRequests]['result'] }
	| { type: 'error'; message: string };
