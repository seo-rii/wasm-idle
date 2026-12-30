// Run with Node 22+ on Windows x64, optionally passing a clang++ path.
import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openWriteFile } from '../src/routes/operatorWriteFile.js';

if (process.platform !== 'win32' || process.arch !== 'x64')
	throw new Error('This recording test requires Windows x64');
const folder = mkdtempSync(join(tmpdir(), 'operator-log-'));
function run(name, paths) {
	const exe = join(folder, name + '.exe');
	const source = fileURLToPath(
		new URL('../packages/llvm-core/scripts/' + name + '.cpp', import.meta.url)
	);
	const options = { cwd: folder, timeout: 120000, windowsHide: true, stdio: 'inherit' };
	execFileSync(
		process.argv[2] || 'clang++',
		['-std=c++17', '-Wall', '-Wextra', '-Werror', '-O2', source, '-o', exe],
		options
	);
	execFileSync(exe, paths, options);
}
try {
	const log = join(folder, 'writer.opwrites');
	run('record-external-writes', [log]);
	const page = await openWriteFile(new Blob([readFileSync(log)]));
	assert.equal(page.count, 1000002);
	for (let i = 0; i < page.count; ++i) {
		const row = await page.readAt(i);
		assert.equal(row.offset, 395060n);
		assert.equal(row.bits, i < 1000000 ? BigInt(i + 1) : 0n);
		assert.equal(row.width, 4);
		assert.equal(row.evidence, 2);
	}
	const paths = Array.from({ length: 4 }, (_, i) => join(folder, i + '.opwrites'));
	run('record-thread-writes', paths);
	const threads = new Set(),
		processes = new Set();
	for (const [t, path] of paths.entries()) {
		const writer = await openWriteFile(new Blob([readFileSync(path)]));
		threads.add(writer.tid);
		processes.add(writer.pid);
		assert.equal(writer.count, 100000);
		for (let i = 0; i < writer.count; ++i) {
			const row = await writer.readAt(i);
			assert.equal(row.offset, BigInt(((i * 37) % 256) * 16));
			assert.equal(row.bits, BigInt((t + 1) * 1000000 + i));
			assert.equal(row.width, 4);
			assert.equal(row.evidence, 1);
		}
	}
	assert.equal(threads.size, 4);
	assert.equal(processes.size, 1);
	const views = [join(folder, 'first.opwrites'), join(folder, 'second.opwrites')];
	run('record-mapped-writes', views);
	for (const [t, path] of views.entries()) {
		const file = await openWriteFile(new Blob([readFileSync(path)]));
		assert.equal(file.count, 65536);
		for (let i = 0; i < file.count; ++i) {
			const row = await file.readAt(i);
			const j = Math.floor(i / 2);
			assert.equal(row.offset, BigInt(((j % 512) * 2 + t) * 4));
			assert.equal(row.bits, i % 2 ? 0n : BigInt((t + 1) * 100000 + j));
			assert.equal(row.width, 4);
			assert.equal(row.evidence, 2);
		}
	}
	console.log('Verified 1000002 external, 2 × 65536 mapped and 4 × 100000 atomic records.');
} finally {
	rmSync(folder, { force: true, recursive: true });
}
