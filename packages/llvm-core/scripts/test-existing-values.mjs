// Launch two separate local examples normally. The producer binary has
// no recording library. No debugger connection or per-write coordination.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(fileURLToPath(import.meta.url));
const tmp = realpathSync(tmpdir());
const cwd = mkdtempSync(join(tmp, 'operator-series-'));
const compile = (name) => {
	const exe = join(cwd, name + '.exe');
	execFileSync(
		process.argv[2] || 'clang++',
		['-std=c++17', '-Wall', '-Wextra', '-Werror', '-O2', join(root, name + '.cpp'), '-o', exe],
		{ cwd, windowsHide: true, timeout: 60000, stdio: 'inherit' }
	);
	return exe;
};
function verify(path, count, pid, kind) {
	const data = readFileSync(path);
	assert.equal(data.length, 48 + 24 * count);
	assert.equal(data.toString('ascii', 0, 8), 'OPWRITE1');
	assert.equal(data.readUInt32LE(16), pid);
	assert.equal(data.readBigUInt64LE(24), BigInt(kind));
	assert.equal(data.toString('ascii', data.length - 16, data.length - 8), 'OPEND001');
	assert.equal(data.readBigUInt64LE(data.length - 8), BigInt(count));
	let previous = 0;
	for (let i = 0; i < count; i++) {
		const p = 32 + i * 24;
		const bits = Number(data.readBigUInt64LE(p + 8));
		assert.equal(data.readUInt32LE(p + 16), 4);
		assert.equal(data.readUInt32LE(p + 20), kind);
		if (kind === 4) {
			assert.equal(data.readBigUInt64LE(p), 0n);
			assert.ok((previous < bits && bits <= 1000000) || (i === count - 1 && bits === 0));
			previous = bits;
		} else {
			assert.equal(data.readBigUInt64LE(p), BigInt(4100 + 8 * i));
			assert.equal(bits, i < 1000000 ? i + 1 : 0);
		}
	}
	if (kind === 4) assert.equal(previous, 0);
}
async function exercise(reader, producer, series, atExit = false) {
	const mode = series ? 'series' : 'single';
	const tag = 'Local\\OperatorSeries-' + randomUUID();
	const sample = join(cwd, mode + '.opwrites'),
		history = join(cwd, atExit ? 'on-exit.opwrites' : 'published.opwrites');
	const child = spawn(reader, [tag, atExit ? '-' : sample, ...(series ? [history] : [])], {
		cwd,
		windowsHide: true,
		timeout: 60000,
		stdio: ['pipe', 'pipe', 'inherit']
	});
	let report = '';
	const ended = once(child, 'close');
	const ready = Promise.withResolvers();
	child.stdout.on('data', (part) => {
		report += part;
		if (report.startsWith('ready') && report.includes('\n')) ready.resolve(true);
	});
	try {
		if (!(await Promise.race([ready.promise, ended.then(() => false)]))) {
			const [status] = await ended;
			if (status === 77) return false;
			throw new Error('Cannot arm recording: ' + status);
		}
		execFileSync(producer, [tag, mode], { cwd, windowsHide: true, timeout: 25000 });
		child.stdin.end('\n');
		assert.equal((await ended)[0], 0);
		const [, seen, retained] = report.trim().split(/\s+/u);
		if (!atExit) verify(sample, Number(seen), child.pid, 4);
		else assert.equal(Number(seen), 0);
		assert.equal(Number(retained), series ? 1000002 : 0);
		if (series) verify(history, 1000002, child.pid, 5);
		console.log(
			atExit ? 'on exit' : mode,
			seen,
			'observed changes,',
			retained,
			'retained values'
		);
		return true;
	} finally {
		if (child.exitCode === null && child.signalCode === null) child.kill();
		await ended;
	}
}
try {
	const reader = compile('record-existing-values'),
		writer = compile('test-series-producer');
	// A prefix predating registration is not part of the new history.
	writeFileSync(
		join(cwd, 'bounds.cpp'),
		`
#define NOMINMAX
#include "operator-retained-values.h"
#include <cassert>
int main(){
    using History=operator_debug::ExistingValues;
    History log;
    uint64_t rows[]={1, 77, 123, 0, 0};
    const auto open=[&](const wchar_t* name){
        return log.follow(name,rows,sizeof(rows),0,8,8,8,8,History::Delivery::OnEvent);
    };
    assert(!log.onPublication());
    assert(!log.follow(L"bad",rows,sizeof(rows),0,8,4,8,8));
    assert(!log.follow(L"bad",rows,sizeof(rows),0,8,8,8,4));
    assert(open(L"valid"));
    rows[0]=2;
    assert(log.onPublication() && log.onPublication());
    rows[0]=4;
    assert(log.close() && log.count()==3);
    assert(open(L"reset"));
    rows[0]=1;
    assert(!log.onPublication() && !log.close());
    assert(open(L"overflow"));
    rows[0]=5;
    assert(!log.close() && !open(L"past-end"));
}`
	);
	execFileSync(
		process.argv[2] || 'clang++',
		[
			'-std=c++17',
			'-O2',
			'-Wall',
			'-Wextra',
			'-Werror',
			'-I' + root,
			'bounds.cpp',
			'-o',
			'bounds.exe'
		],
		{ cwd, windowsHide: true, timeout: 60000 }
	);
	execFileSync(join(cwd, 'bounds.exe'), [], { cwd, windowsHide: true, timeout: 15000 });
	for (const bad of ['reset', 'overflow']) assert.equal(readFileSync(join(cwd, bad)).length, 32);
	const valid = readFileSync(join(cwd, 'valid'));
	assert.equal(valid.length, 48 + 3 * 24);
	for (const [i, value] of [123n, 0n, 0n].entries()) {
		assert.equal(valid.readBigUInt64LE(32 + i * 24), 16n + 8n * BigInt(i));
		assert.equal(valid.readBigUInt64LE(40 + i * 24), value);
	}
	assert.ok(await exercise(reader, writer, true, true));
	if (await exercise(reader, writer, false)) assert.ok(await exercise(reader, writer, true));
	else console.log('Skipped: the local CPU does not expose 64-byte WAITPKG');
} finally {
	if (dirname(cwd) === tmp && basename(cwd).startsWith('operator-series-'))
		rmSync(cwd, { recursive: true, force: true, maxRetries: 4 });
}
