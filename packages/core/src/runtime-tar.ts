import { readOct, readStr } from './runtime-encode.js';

export interface TarFileSystem {
	/** Omit for the byte-string paths consumed by MemFS; select UTF-8 for JavaScript paths. */
	pathEncoding?: 'utf-8';
	addDirectory(path: string): void;
	addFile(path: string, contents: Uint8Array): void;
}

const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

function readUtf8Path(u8: Uint8Array, offset: number, length: number) {
	const field = u8.subarray(offset, offset + length);
	const end = field.indexOf(0);
	return utf8.decode(end < 0 ? field : field.subarray(0, end));
}

// A PAX length includes the length field and its final newline, in bytes.
function readPax(bytes: Uint8Array, readPath: typeof readUtf8Path) {
	const values = new Map<string, string>();
	let start = 0;
	while (start < bytes.length) {
		const space = bytes.indexOf(32, start);
		const lengthText = space > start ? readStr(bytes, start, space - start) : '';
		const end = start + Number(lengthText);
		const equals = bytes.indexOf(61, space + 1);
		if (!/^[1-9][0-9]*$/.test(lengthText) || !Number.isSafeInteger(end) ||
			end > bytes.length || bytes[end - 1] !== 10 || equals <= space + 1 || equals >= end - 1) {
			throw new Error('Invalid PAX record');
		}
		const name = readStr(bytes, space + 1, equals - space - 1);
		if (name === 'path' || name === 'size') {
			values.set(name, readPath(bytes, equals + 1, end - equals - 2));
		}
		start = end;
	}
	return values;
}

export default function untar(buffer: Uint8Array | ArrayBufferLike, memfs: TarFileSystem) {
	const readPath = memfs.pathEncoding === 'utf-8' ? readUtf8Path : readStr;
	const u8 = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
	let offset = 0;
	let nextFilename = '';
	const globalPax = new Map<string, string>();
	const localPax = new Map<string, string>();

	while (offset + 512 <= u8.length) {
		const header = offset;
		if (u8[header] === 0 && u8.subarray(header, header + 512).every((byte) => byte === 0))
			return;

		// GNU/PAX names can supersede a fixed header ending in half a UTF-8 character.
		// Metadata entries also have placeholder names of their own that are never installed.
		const paxPath = localPax.get('path') ?? globalPax.get('path');
		const type = readStr(u8, header + 156, 1);
		const pax = type === 'x' || type === 'g';
		const longName = type === 'L';
		const useHeaderPath = !pax && !longName && !paxPath && !nextFilename;
		const name = useHeaderPath ? readPath(u8, header, 100) : '';
		// Validate numeric metadata even when the filesystem only needs the payload size.
		readOct(u8, header + 100, 8); // mode
		readOct(u8, header + 108, 8); // owner
		readOct(u8, header + 116, 8); // group
		let size = readOct(u8, header + 124, 12);
		readOct(u8, header + 136, 12); // mtime
		readOct(u8, header + 148, 8); // checksum
		const prefix = useHeaderPath && u8[header + 257] ? readPath(u8, header + 345, 155) : '';

		const paxSize = localPax.get('size') ?? globalPax.get('size');
		if (!pax && !longName && paxSize) {
			size = Number(paxSize);
			if (!/^[0-9]+$/.test(paxSize) || !Number.isSafeInteger(size)) {
				throw new Error('Invalid PAX file size');
			}
		}
		const start = header + 512;
		offset = start + Math.ceil(size / 512) * 512;
		if (size < 0 || !Number.isSafeInteger(offset) || offset > u8.length) {
			throw new Error('TAR has a truncated or out-of-range payload');
		}

		if (pax) {
			const target = type === 'g' ? globalPax : localPax;
			for (const [key, value] of readPax(u8.subarray(start, start + size), readPath)) {
				target.set(key, value);
			}
			continue;
		}
		if (longName) {
			nextFilename = readPath(u8, start, size);
			continue;
		}

		const path = paxPath || nextFilename || (prefix ? `${prefix}/${name}` : name);
		nextFilename = '';
		localPax.clear();
		switch (type) {
			case '': // V7 uses a trailing slash for directory entries.
				if (path.endsWith('/')) {
					memfs.addDirectory(path);
					break;
				}
				// Fall through for a regular file.
			case '0': // Regular file.
				memfs.addFile(path, u8.subarray(start, start + size));
				break;
			case '5': // Folder.
				memfs.addDirectory(path);
				break;
			default:
				throw new Error(`unsupported tar entry type: ${type}`);
		}
	}
}
