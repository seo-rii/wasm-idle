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

export default function untar(buffer: Uint8Array | ArrayBufferLike, memfs: TarFileSystem) {
	const readPath = memfs.pathEncoding === 'utf-8' ? readUtf8Path : readStr;
	const u8 = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
	let offset = 0;
	let nextFilename = '';

	while (offset + 512 <= u8.length) {
		const header = offset;
		if (u8[header] === 0 && u8.subarray(header, header + 512).every((byte) => byte === 0))
			return;
		// GNU long names supersede the fixed fields, which can end mid-character.
		const name = nextFilename ? '' : readPath(u8, header, 100);
		// Validate numeric metadata even when the filesystem only needs the payload size.
		readOct(u8, header + 100, 8); // mode
		readOct(u8, header + 108, 8); // owner
		readOct(u8, header + 116, 8); // group
		const size = readOct(u8, header + 124, 12);
		readOct(u8, header + 136, 12); // mtime
		readOct(u8, header + 148, 8); // checksum
		const type = readStr(u8, header + 156, 1);
		if (!u8[header + 257]) return;
		const prefix = nextFilename ? '' : readPath(u8, header + 345, 155);

		const start = header + 512;
		offset = start + Math.ceil(size / 512) * 512;
		if (!Number.isSafeInteger(offset) || offset > u8.length) {
			throw new Error('TAR has a truncated or out-of-range payload');
		}

		if (type === 'L') {
			nextFilename = readPath(u8, start, size);
			continue;
		}
		const path = nextFilename || (prefix ? `${prefix}/${name}` : name);
		nextFilename = '';
		switch (type) {
			case '':
			case '0': // Regular file.
				memfs.addFile(path, u8.subarray(start, start + size));
				break;
			case '5': // Directory.
				memfs.addDirectory(path);
				break;
			default:
				throw new Error(`unsupported tar entry type: ${type}`);
		}
	}
}
