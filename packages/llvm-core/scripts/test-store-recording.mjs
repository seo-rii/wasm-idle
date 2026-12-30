// Independent check of the original executable, the recording build and
// each emitted operand. Pass the path to clang++.exe as the first argument.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildRecording } from './build-store-recording.mjs';

const root = dirname(fileURLToPath(import.meta.url));
const cc = realpathSync(process.argv[2]);
const tmp = realpathSync(tmpdir());
const folder = mkdtempSync(join(tmp, 'operator-check-'));
const source = join(root, 'test-direct-stores.cpp'),
	driver = join(root, 'test-store-driver.cpp');
const normal = join(folder, 'normal.exe'),
	recorded = join(folder, 'recorded.exe');
const run = (exe, args = [], active = false) => {
	const done = spawnSync(exe, args, {
		cwd: folder,
		windowsHide: true,
		encoding: 'utf8',
		timeout: 120000,
		env: { ...process.env, OPERATOR_WRITE_DIR: active ? folder : '' }
	});
	if (done.error) throw done.error;
	assert.equal(done.status, 0, done.stderr);
	assert.equal(done.stderr, '');
	return done.stdout;
};
const logs = () => readdirSync(folder).filter((f) => f.endsWith('.opwrites'));
try {
	run(cc, ['-std=c++20', '-O2', source, driver, '-o', normal]);
	const reference = run(normal, [], true);
	assert.equal(logs().length, 0);
	const args = [
		source,
		recorded,
		'--link',
		driver,
		'--clang',
		cc,
		'--watch',
		'write_values',
		'0',
		'4096',
		'--watch',
		'write_distinct',
		'0',
		'4096',
		'--watch',
		'write_counter',
		'0',
		'400000',
		'--watch',
		'update_counter',
		'0',
		'4'
	];
	assert.throws(() => buildRecording([source, recorded, '--watch', 'bad', '0', '-1']), /Usage/);
	buildRecording(args);
	assert.throws(() => buildRecording(args), /new executable/);
	assert.equal(run(recorded), reference);
	assert.equal(logs().length, 0);
	assert.equal(run(recorded, [], true), reference);
	assert.equal(logs().length, 10);
	const workers = new Map(),
		plain = new Map(),
		pids = new Set();
	let checked = 0;
	for (const file of logs()) {
		const bytes = readFileSync(join(folder, file));
		const n = (bytes.length - 48) / 24;
		assert.equal(bytes.toString('ascii', 0, 8), 'OPWRITE1');
		assert.equal(bytes.readUInt32LE(8), 32);
		assert.equal(bytes.readUInt32LE(12), 24);
		assert.equal(bytes.toString('ascii', bytes.length - 16, bytes.length - 8), 'OPEND001');
		assert.equal(bytes.readBigUInt64LE(bytes.length - 8), BigInt(n));
		pids.add(bytes.readUInt32LE(16));
		const tid = bytes.readUInt32LE(20);
		const lane =
			n === 98304 ? bytes.readUInt32LE(40) / 1000000 - 1 : bytes.readUInt32LE(32) / 4;
		if (n === 98304) workers.set(tid, lane);
		else if (n === 12288) plain.set(tid, lane);
		else assert.ok(n === 6 || n === 1000002);
		for (let i = 0; i < n; i++) {
			const step = Math.floor(i / 3);
			const at =
				n === 98304
					? 4 * ((step * 37) % 1024)
					: n === 12288
						? 16 * (step % 256) + lane * 4
						: n === 6
							? 0
							: 395060;
			const value =
				n === 98304
					? i % 3
						? 0
						: (lane + 1) * 1000000 + step
					: n === 12288
						? i % 3
							? 0
							: step + 1
						: n === 6
							? [7, 15, 0xffffffff, 255, 240, 752][i]
							: i < 1000000
								? i + 1
								: 0;
			const start = 32 + 24 * i;
			assert.equal(bytes.readBigUInt64LE(start), BigInt(at));
			assert.equal(bytes.readBigUInt64LE(start + 8), BigInt(value));
			assert.equal(bytes.readUInt32LE(start + 16), 4);
			assert.equal(bytes.readUInt32LE(start + 20), 1);
			checked++;
		}
	}
	assert.equal(pids.size, 1);
	assert.deepEqual(workers, plain);
	assert.deepEqual([...workers.values()].sort(), [0, 1, 2, 3]);
	assert.equal(checked, 1442376);
	console.log('Verified', checked, 'stores in ten recordings and matching ordinary output.');

	// C17, a non-first pointer argument, mixed widths and both returns.
	const c = join(folder, 'widths.c'),
		exe = join(folder, 'widths.exe');
	writeFileSync(
		c,
		`
#include <stdint.h>
struct Values { uint8_t a; uint16_t b; float c; uint64_t d; double e; };
void fill(int tag, struct Values *v) {
    v->a=255; v->b=65535;
    if(!tag)return;
    v->c=-0.0f; v->d=UINT64_MAX; v->e=1.5;
}
int main(void) {
    struct Values v={0};
    fill(1,&v);
    return v.a!=255 || v.b!=65535 || v.d!=UINT64_MAX || v.e!=1.5;
}
`
	);
	buildRecording([c, exe, '--watch', 'fill', '1', '24', '--clang', cc]);
	const prior = new Set(logs());
	run(exe, [], true);
	const added = logs().filter((name) => !prior.has(name));
	assert.equal(added.length, 1);
	const data = readFileSync(join(folder, added[0]));
	assert.equal(data.length, 48 + 5 * 24);
	const expect = [
		[0, 1, 255n],
		[2, 2, 65535n],
		[4, 4, 0x80000000n],
		[8, 8, 0xffffffffffffffffn],
		[16, 8, 0x3ff8000000000000n]
	];
	for (const [i, [offset, width, bits]] of expect.entries()) {
		const p = 32 + i * 24;
		assert.equal(data.readBigUInt64LE(p), BigInt(offset));
		assert.equal(data.readUInt32LE(p + 16), width);
		assert.equal(data.readBigUInt64LE(p + 8), bits);
	}
	console.log('C17 integer and floating-point bit patterns verified.');
} finally {
	if (dirname(folder) === tmp && basename(folder).startsWith('operator-check-'))
		rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
}
