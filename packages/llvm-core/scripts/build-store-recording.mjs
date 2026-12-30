// Local build only. No debugger attachment, remote memory or runtime
// patching. The compiler and LLVM-C development files must match.
import { execFileSync } from 'node:child_process';
import { constants, copyFileSync, existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(fileURLToPath(import.meta.url));
function positive(s) {
	return /^\d+$/u.test(s) && Number.isSafeInteger(Number(s));
}
export function buildRecording(argv) {
	if (process.platform !== 'win32' || process.arch !== 'x64')
		throw new Error('Use 64-bit Windows with the Clang and LLVM development files');
	const [input, target, ...options] = argv;
	const usage =
		'Usage: node build-store-recording.mjs writer.cpp new.exe --watch symbol pointerIndex bytes [--watch ...] [--link driver.cpp] [--clang path-to-clang++.exe]';
	if (!input || !target || extname(target).toLowerCase() !== '.exe') throw new Error(usage);
	const out = resolve(target);
	if (existsSync(out)) throw new Error('Choose a new executable name');
	const source = realpathSync(input);
	const watches = [],
		extra = [];
	let clang = process.env.OPERATOR_CLANG;
	for (let i = 0; i < options.length;) {
		const arg = options[i++];
		if (arg === '--watch') {
			const [name, index, bytes] = options.slice(i, i + 3);
			if (
				!name ||
				name.startsWith('-') ||
				name.startsWith('@') ||
				!positive(index) ||
				Number(index) > 0xffffffff ||
				!positive(bytes) ||
				Number(bytes) < 1
			)
				throw new Error(usage);
			watches.push(name, index, bytes);
			i += 3;
		} else if (arg === '--link' && options[i]) extra.push(realpathSync(options[i++]));
		else if (arg === '--clang' && options[i]) clang = options[i++];
		else throw new Error(usage);
	}
	if (!watches.length) throw new Error(usage);
	const cc = realpathSync(
		clang ||
			execFileSync('where.exe', ['clang++.exe'], {
				encoding: 'utf8',
				windowsHide: true
			}).split(/\r?\n/u)[0]
	);
	const bin = dirname(cc);
	const lib = resolve(bin, '../lib/LLVM-C.lib');
	const inc = resolve(bin, '../include');
	if (
		!existsSync(lib) ||
		!existsSync(join(inc, 'llvm-c/Core.h')) ||
		!existsSync(join(bin, 'LLVM-C.dll'))
	)
		throw new Error('Clang must include LLVM-C.dll, LLVM-C.lib and llvm-c headers');
	const tmp = realpathSync(tmpdir());
	const cwd = mkdtempSync(join(tmp, 'operator-build-'));
	const run = (exe, args) =>
		execFileSync(exe, args, {
			cwd,
			stdio: 'inherit',
			windowsHide: true,
			env: { ...process.env, Path: bin + ';' + process.env.Path }
		});
	try {
		const pass = join(cwd, 'record.exe');
		run(cc, [
			'-std=c++17',
			'-O2',
			'-I' + inc,
			join(root, 'operator-store-ir.cpp'),
			lib,
			'-o',
			pass
		]);
		const c = extname(source).toLowerCase() === '.c';
		run(c ? join(bin, 'clang.exe') : cc, [
			c ? '-std=c17' : '-std=c++20',
			'-O1',
			'-Xclang',
			'-disable-llvm-passes',
			'-emit-llvm',
			'-c',
			source,
			'-o',
			'writer.bc'
		]);
		run(pass, ['writer.bc', 'selected.bc', ...watches]);
		run(cc, [
			'-std=c++20',
			'-O2',
			'selected.bc',
			...extra,
			join(root, 'operator-store-runtime.cpp'),
			'-o',
			'recorded.exe'
		]);
		copyFileSync(join(cwd, 'recorded.exe'), out, constants.COPYFILE_EXCL);
		return out;
	} finally {
		if (dirname(cwd) === tmp && basename(cwd).startsWith('operator-build-'))
			rmSync(cwd, { recursive: true, force: true, maxRetries: 4 });
	}
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
	console.log(buildRecording(process.argv.slice(2)));
