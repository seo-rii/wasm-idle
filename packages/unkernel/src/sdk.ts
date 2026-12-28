/** The part of the pinned unkernel web SDK that this package uses. */
export interface GuestSession {
	stdin: WritableStream<Uint8Array>;
	stdout: ReadableStream<Uint8Array>;
	stderr: ReadableStream<Uint8Array>;
	ended: Promise<
		| { type: 'exit'; code: number }
		| { type: 'signal'; signal: number }
		| { type: 'disconnect' | 'error' }
	>;
}

export interface GuestSessionOptions {
	user?: string;
	cwd?: string;
	env?: Record<string, string>;
}

/** Opaque: only `encodeSnapshot` and `createKernel` look inside. */
export interface GuestSnapshot {
	version: 1;
}

export interface GuestMachine {
	vsock: { listen(port: number): { close(): void } };
	module: WebAssembly.Module;
	exec(
		file: string,
		args: string[],
		options?: GuestSessionOptions & { input?: string | Uint8Array }
	): Promise<{ stdout: string; stderr: string; exitCode: number | null; signal: number | null }>;
	spawn(
		file: string,
		args: string[],
		options: GuestSessionOptions & { pty: false }
	): Promise<GuestSession>;
	snapshot(): Promise<GuestSnapshot>;
	stats(): { cpus?: number };
	stop(): Promise<unknown>;
}

export interface GuestFileSystem {
	mkdir(path: string, mode?: number): void;
	writeFile(path: string, content: Uint8Array, options?: { mode?: number }): void;
	rm(path: string): void;
}

export interface GuestMount {
	fs: GuestFileSystem;
	readOnly: boolean;
}

export interface UnkernelSdk {
	BaseDisk: new (options: {
		size: number;
		read(offset: number, length: number): Uint8Array;
	}) => object;
	MemoryFs: new () => GuestFileSystem;
	checkSupport(): Promise<{ ok: boolean; problems: string[] }>;
	createKernel(options: {
		worker: false;
		cpus: number;
		memoryMiB: number;
		memoryFallbackMiB?: number[];
		distro: object;
		mounts: Record<string, GuestMount>;
		kernel: WebAssembly.Module | Response;
		restore?: GuestSnapshot;
	}): Promise<GuestMachine>;
	encodeSnapshot(snapshot: GuestSnapshot): Uint8Array<ArrayBuffer>;
	decodeSnapshot(bytes: Uint8Array): GuestSnapshot;
}
