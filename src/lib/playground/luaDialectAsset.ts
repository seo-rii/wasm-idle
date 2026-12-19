/**
 * Loads a pinned single-file Lua compiler (such as the official `fennel.lua` or Teal `tl.lua`)
 * that runs on the wasm-lua (wasmoon) VM. The fetched bytes are verified against the receipt in
 * the dialect's version profile before any of the source is evaluated.
 */

export interface LuaDialectSourceReceipt {
	readonly bytes: number;
	readonly sha256: string;
	readonly uncompressedBytes: number;
	readonly uncompressedSha256: string;
}

export interface LuaDialectSourceAsset<
	Receipt extends LuaDialectSourceReceipt = LuaDialectSourceReceipt
> {
	url: string;
	receipt: Receipt;
}

const GZIP_MAGIC_0 = 0x1f;
const GZIP_MAGIC_1 = 0x8b;
const SHA256_PATTERN = /^[a-f0-9]{64}$/u;

async function sha256Hex(bytes: Uint8Array) {
	const digest = await crypto.subtle.digest('SHA-256', bytes as BufferSource);
	return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join(
		''
	);
}

async function gunzip(bytes: Uint8Array) {
	const stream = new Blob([bytes as BlobPart])
		.stream()
		.pipeThrough(new DecompressionStream('gzip'));
	return new Uint8Array(await new Response(stream).arrayBuffer());
}

function assertReceipt(receipt: LuaDialectSourceReceipt, label: string) {
	if (
		!SHA256_PATTERN.test(receipt.sha256) ||
		!SHA256_PATTERN.test(receipt.uncompressedSha256) ||
		!Number.isSafeInteger(receipt.bytes) ||
		!Number.isSafeInteger(receipt.uncompressedBytes)
	) {
		throw new Error(`${label} receipt is malformed`);
	}
}

/**
 * Verifies fetched compiler bytes against their pinned receipt. Accepts either the gzip
 * delivery bytes or bytes a server already decoded via Content-Encoding.
 */
export async function verifyLuaDialectSourceBytes(
	bytes: Uint8Array,
	receipt: LuaDialectSourceReceipt,
	label: string
): Promise<string> {
	assertReceipt(receipt, label);
	let decoded = bytes;
	if (bytes[0] === GZIP_MAGIC_0 && bytes[1] === GZIP_MAGIC_1) {
		if (bytes.byteLength !== receipt.bytes) {
			throw new Error(
				`${label} asset is ${bytes.byteLength} bytes; receipt expects ${receipt.bytes}`
			);
		}
		if ((await sha256Hex(bytes)) !== receipt.sha256) {
			throw new Error(`${label} asset SHA-256 does not match its pinned receipt`);
		}
		decoded = await gunzip(bytes);
	}
	if (decoded.byteLength !== receipt.uncompressedBytes) {
		throw new Error(
			`${label} source is ${decoded.byteLength} bytes; receipt expects ${receipt.uncompressedBytes}`
		);
	}
	if ((await sha256Hex(decoded)) !== receipt.uncompressedSha256) {
		throw new Error(`${label} source SHA-256 does not match its pinned receipt`);
	}
	return new TextDecoder('utf-8', { fatal: true }).decode(decoded);
}

export async function loadLuaDialectSource(
	asset: LuaDialectSourceAsset,
	label: string
): Promise<string> {
	if (!asset?.url) throw new Error(`${label} URL is not configured`);
	const response = await fetch(asset.url);
	if (!response.ok) {
		throw new Error(`Failed to fetch ${label} (${response.status})`);
	}
	const declaredLength = Number(response.headers.get('content-length'));
	const maxBytes = Math.max(asset.receipt.bytes, asset.receipt.uncompressedBytes);
	if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
		throw new Error(`${label} asset exceeds its ${maxBytes} byte receipt`);
	}
	const bytes = new Uint8Array(await response.arrayBuffer());
	if (bytes.byteLength > maxBytes) {
		throw new Error(`${label} asset exceeds its ${maxBytes} byte receipt`);
	}
	return await verifyLuaDialectSourceBytes(bytes, asset.receipt, label);
}

export function loadLuaModule(url: string) {
	return import(/* @vite-ignore */ url);
}
