export function readStr(u8: Uint8Array, o: number, len = -1) {
	const end = len === -1 ? u8.length : o + len;
	let str = '';
	for (let i = o; i < end && u8[i]; ++i) str += String.fromCharCode(u8[i]);
	return str;
}

export function readStrR(u8: Uint8Array, o: number, len = -1) {
	const end = len === -1 ? u8.length : o + len;
	const str: number[] = [];
	for (let i = o; i < end && u8[i]; ++i) str.push(u8[i]);
	return new TextDecoder().decode(Uint8Array.from(str));
}

export function readOct(u8: Uint8Array, o: number, len: number) {
	// Preserve subarray's relative and fractional offsets for callers outside the TAR reader.
	if (o < 0 || !Number.isInteger(o)) {
		u8 = u8.subarray(o, o + len);
		o = 0;
	}
	const end = o + len;
	if (!Number.isInteger(len) || end > u8.length)
		throw new Error('TAR has an invalid octal number');
	while (o < end && u8[o] === 32) ++o;
	const firstDigit = o;
	let value = 0;
	for (; o < end; ++o) {
		const digit = u8[o] - 48;
		if (digit < 0 || digit > 7) break;
		value = value * 8 + digit;
	}
	if (o === firstDigit) throw new Error('TAR has an invalid octal number');
	while (o < end && (u8[o] === 0 || u8[o] === 32)) ++o;
	if (o !== end) throw new Error('TAR has an invalid octal number');
	if (!Number.isSafeInteger(value)) throw new Error('TAR number exceeds the safe integer range');
	return value;
}

export function readUint8(u8: Uint8Array, o: number, len: number) {
	if (!Number.isSafeInteger(o) || !Number.isSafeInteger(len) || o < 0 || len < 0 || o > u8.byteLength - len) {
		throw new RangeError('Requested bytes are outside the input view');
	}
	return new Uint8Array(u8.buffer, u8.byteOffset + o, len);
}
