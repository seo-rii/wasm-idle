/** The subset of Emscripten's FS node used by custom mounts. */
export interface GccFileSystemNode {
	id: number;
	mode: number;
	node_ops: object;
	stream_ops: object;
	atime: number;
	mtime: number;
	ctime: number;
}

export interface GccFileSystem {
	MAX_OPEN_FDS: number;
	nextfd(): number;
	lookupNode?(parent: GccFileSystemNode, name: string): GccFileSystemNode;
	readlink(path: string): string;
	lookupPath?(
		path: string,
		options?: {
			follow?: boolean;
			follow_mount?: boolean;
			noent_okay?: boolean;
			parent?: boolean;
		}
	): { path: string; node?: Pick<GccFileSystemNode, 'mode'> & Partial<GccFileSystemNode> };
	mkdirTree(path: string): void;
	rmdir(path: string): void;
	symlink(target: string, path: string): void;
	create?(path: string): GccFileSystemNode;
	open?(node: GccFileSystemNode, flags: string): unknown;
	write?(
		stream: unknown,
		bytes: Uint8Array,
		offset: number,
		length: number,
		position: number,
		canOwn: boolean
	): number;
	close?(stream: unknown): void;
	unlink(path: string): void;
	writeFile(path: string, bytes: Uint8Array, options?: { canOwn?: boolean }): void;
	utime(path: string, atime: number, mtime: number): void;
	readFile(path: string): Uint8Array;
	stat(path: string): { size: number };
	chdir(path: string): void;
	mount(type: { mount(mount: object): GccFileSystemNode }, options: object, path: string): void;
	createNode(
		parent: GccFileSystemNode | null,
		name: string,
		mode: number,
		rdev: number
	): GccFileSystemNode;
	ErrnoError: new (errno: number) => unknown;
}

export interface GccModule {
	FS: GccFileSystem;
	HEAPU8: Uint8Array;
	callMain(argv: string[]): number | void;
}

export type GccModuleFactory = (options: Record<string, unknown>) => Promise<GccModule>;

/** Only called after the loader's exact bytes have passed SHA-256 verification. */
export async function loadGccModuleFactory(bytes: Uint8Array): Promise<{
	factory: GccModuleFactory;
	revoke(): void;
}> {
	const source = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
	const url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
	try {
		const namespace: unknown = await import(/* @vite-ignore */ url);
		const factory = (namespace as { default?: unknown })?.default;
		if (typeof factory !== 'function')
			throw new Error('GCC loader has no default Emscripten factory');
		return { factory: factory as GccModuleFactory, revoke: () => URL.revokeObjectURL(url) };
	} catch (error) {
		URL.revokeObjectURL(url);
		throw error;
	}
}
