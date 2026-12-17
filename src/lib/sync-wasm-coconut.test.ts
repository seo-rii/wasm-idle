// @vitest-environment node
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
	COCONUT_STATIC_DIR,
	COCONUT_WHEEL_SOURCES,
	checkCoconutWheels,
	syncCoconutWheels
} from '../../scripts/sync-wasm-coconut.mjs';

const temporaryDirectories: string[] = [];
afterEach(async () => {
	await Promise.all(
		temporaryDirectories.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))
	);
});

async function temporaryDirectory() {
	const dir = await mkdtemp(path.join(os.tmpdir(), 'wasm-idle-coconut-sync-'));
	temporaryDirectories.push(dir);
	return dir;
}

/** Serve the committed wheels for their pinned PyPI URLs, optionally corrupting one. */
function pinnedFetch(corrupt?: string) {
	return (async (url: string) => {
		const source = COCONUT_WHEEL_SOURCES.find((entry) => entry.url === url);
		if (!source) return new Response(null, { status: 404 });
		const bytes = await readFile(path.join(COCONUT_STATIC_DIR, source.fileName));
		if (source.fileName === corrupt) bytes[bytes.length - 1] ^= 1;
		return new Response(bytes);
	}) as typeof fetch;
}

describe('sync-wasm-coconut', () => {
	it('pins only pure-Python PyPI wheels for Coconut and its pyparsing fallback', () => {
		for (const source of COCONUT_WHEEL_SOURCES) {
			expect(source.url).toMatch(/^https:\/\/files\.pythonhosted\.org\/packages\//u);
			expect(source.url.endsWith(`/${source.fileName}`)).toBe(true);
			expect(source.fileName).toMatch(/-py2\.py3-none-any\.whl$/u);
		}
		expect(COCONUT_WHEEL_SOURCES.map((source) => source.fileName)).toEqual([
			'pyparsing-2.4.7-py2.py3-none-any.whl',
			'coconut-3.3.1-py2.py3-none-any.whl'
		]);
	});

	it('verifies the committed wheels and reproduces them from their pinned URLs', async () => {
		await expect(checkCoconutWheels()).resolves.toBeUndefined();
		const dir = await temporaryDirectory();
		await syncCoconutWheels(dir, pinnedFetch());
		await expect(checkCoconutWheels(dir)).resolves.toBeUndefined();
	});

	it('refuses a download whose bytes do not match the receipt', async () => {
		const dir = await temporaryDirectory();
		await expect(
			syncCoconutWheels(dir, pinnedFetch('coconut-3.3.1-py2.py3-none-any.whl'))
		).rejects.toThrow('coconut-3.3.1-py2.py3-none-any.whl receipt mismatch');
		await expect(checkCoconutWheels(dir)).rejects.toThrow();
	});
});
