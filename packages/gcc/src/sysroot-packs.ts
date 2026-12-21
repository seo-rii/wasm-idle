import untar from '@wasm-idle/core/runtime-tar';
import { gccRelativePath } from './plan.js';
import type { GccSysrootFile } from './sysroot-fs.js';
import type { CrossGccAsset, CrossGccManifest } from './types.js';

export const gccSysrootIndex = '__gcc_sysroot__.json';

/** The synchronous Emscripten read unwinds to the host, which can await the download. */
export class GccSysrootPackRequest extends Error {
	constructor(
		readonly asset: CrossGccAsset,
		readonly install: (bytes: Uint8Array) => void
	) {
		super(`GCC needs ${asset.path}`);
	}
}

function packedPath(value: unknown) {
	const path = gccRelativePath(value);
	if (!path.startsWith('usr/')) throw new Error('Invalid GCC sysroot pack path');
	return path;
}

function unpack(bytes: Uint8Array, expected: ReadonlyMap<string, number>) {
	// Publish atomically. A failed archive must leave every indexed path retryable.
	const files = new Map<string, Uint8Array>();
	untar(bytes, {
		pathEncoding: 'utf-8',
		addDirectory() {
			throw new Error('Unexpected directory in GCC sysroot pack');
		},
		addFile(path, data) {
			if (files.has(path) || expected.get(path) !== data.byteLength)
				throw new Error('GCC sysroot pack disagrees with its index');
			files.set(path, data);
		}
	});
	if (files.size !== expected.size) throw new Error('Incomplete GCC sysroot pack');
	return files;
}

/** The base archive authenticates all virtual names and sizes before the first lookup. */
export function indexGccSysrootPacks(
	packs: NonNullable<CrossGccManifest['sysrootPacks']>,
	metadata: Uint8Array,
	sysroot: ReadonlyMap<string, GccSysrootFile>,
	addFile: (path: string, file: GccSysrootFile) => void
) {
	if (metadata.byteLength > 1024 * 1024) throw new Error('GCC sysroot index too large');
	const index = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(metadata));
	if (
		!Array.isArray(index?.aliases) ||
		!index.files ||
		typeof index.files !== 'object' ||
		Array.isArray(index.files) ||
		Object.keys(index.files).length !== Object.keys(packs).length
	)
		throw new Error('Invalid GCC sysroot index');
	for (const [name, asset] of Object.entries(packs)) {
		const entries = index.files[name];
		if (!Array.isArray(entries) || !entries.length)
			throw new Error('Missing GCC sysroot pack index');
		const sizes = new Map<string, number>();
		let contents: Map<string, Uint8Array> | undefined;
		const install = (bytes: Uint8Array) => {
			contents = unpack(bytes, sizes);
		};
		let payload = 0;
		for (const entry of entries) {
			if (
				!Array.isArray(entry) ||
				entry.length !== 2 ||
				!Number.isSafeInteger(entry[1]) ||
				entry[1] < 0
			)
				throw new Error('Invalid GCC sysroot pack entry');
			const path = packedPath(entry[0]);
			const size = entry[1];
			payload += size;
			if (payload > asset.bytes) throw new Error('GCC sysroot pack exceeds receipt size');
			sizes.set(path, size);
			addFile(path, {
				byteLength: size,
				read() {
					if (!contents) throw new GccSysrootPackRequest(asset, install);
					return contents.get(path)!;
				}
			});
		}
	}
	// Resolve against canonical files only. An alias gets a separate filesystem
	// node and shares its target's bytes, even when those bytes are still deferred.
	const aliases = new Set<string>();
	for (const entry of index.aliases) {
		if (!Array.isArray(entry) || entry.length !== 2)
			throw new Error('Invalid GCC sysroot alias');
		const path = packedPath(entry[0]),
			target = packedPath(entry[1]);
		const file = sysroot.get('/sysroot/' + target);
		if (!file || aliases.has(target)) throw new Error('Unknown GCC sysroot alias target');
		addFile(path, file);
		aliases.add(path);
	}
}
