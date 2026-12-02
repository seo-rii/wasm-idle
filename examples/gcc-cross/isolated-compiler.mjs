// Experimental browser API for the Debian GCC 12 x86-64 toolchain.
// Both paths compile the body as an include after a trusted namespace-scope prefix.
const compilerArgs = [
	'-B/tool/',
	'--sysroot=/sysroot',
	'-nostdinc',
	'-nostdinc++',
	...[
		'/sysroot/usr/include/c++/12',
		'/sysroot/usr/include/x86_64-linux-gnu/c++/12',
		'/sysroot/usr/include/c++/12/backward',
		'/sysroot/usr/lib/gcc/x86_64-linux-gnu/12/include',
		'/sysroot/usr/include/x86_64-linux-gnu',
		'/sysroot/usr/include'
	].flatMap((dir) => ['-isystem', dir]),
	'-std=gnu++20',
	'-O2',
	'-S',
	'/tmp/unit.cpp',
	'-o',
	'/tmp/demo.s'
];
const env = { LD_LIBRARY_PATH: '/tool/lib', LC_ALL: 'C', TMPDIR: '/tmp' };

function translationUnit(prefix) {
	if (typeof prefix !== 'string') throw new TypeError('Expected a C++ prefix string');
	return prefix + (prefix && !prefix.endsWith('\n') ? '\n' : '') + '#include "body.inc"\n';
}

async function withGuest({ sdk, guestOptions }, restore, action) {
	const deadline = AbortSignal.timeout(180_000);
	const signal = guestOptions.signal
		? AbortSignal.any([guestOptions.signal, deadline])
		: deadline;
	const vm = await sdk.createKernel({ ...guestOptions, restore, signal });
	try {
		return await action(vm, signal);
	} finally {
		await vm.stop();
	}
}

async function shell(vm, signal, script, args = [], input) {
	const { stdout, stderr, exitCode } = await vm.exec('/bin/sh', ['-c', script, 'sh', ...args], {
		signal,
		env,
		input
	});
	if (exitCode !== 0)
		throw new Error(stderr.trim() || `Guest command exited with status ${exitCode}`);
	return stdout;
}

const startCompiler = `
set -e
mkfifo /tmp/body.inc /tmp/next.src
(exec 3>/tmp/body.inc; : >/tmp/opened; cat /tmp/next.src >&3) &
code=0
/tool/g++ "$@" >/tmp/compiler.log 2>&1 || code=$?
echo "$code" >/tmp/status.tmp
mv /tmp/status.tmp /tmp/status
exit "$code"
`;

const waitForOpen = `
while [ ! -e /tmp/opened ]; do
  if [ -e /tmp/status ]; then
    tail -c 65536 /tmp/compiler.log >&2
    echo "GCC exited before opening body.inc" >&2
    exit 1
  fi
  sleep 0.1
done
`;

// GCC may reopen the include. Keep the first reader on the original FIFO
// and give subsequent opens a regular file containing exactly the same bytes.
const finishCompiler = `
set -e
cat >/tmp/regular
mv /tmp/regular /tmp/body.inc
cat /tmp/body.inc >/tmp/next.src
while [ ! -e /tmp/status ]; do sleep 0.1; done
code=$(cat /tmp/status)
if [ "$code" != 0 ]; then tail -c 65536 /tmp/compiler.log >&2; exit "$code"; fi
cat /tmp/demo.s
`;

/** Capture once before accepting any body. Reuse the same immutable disks,
 * CPU settings, and read-only /tool and /sysroot mounts for every restore. */
export async function createIsolatedCppCompiler(options) {
	const unit = translationUnit(options.prefix);
	const { sdk } = options;
	const { bytes, session, kernel } = await withGuest(options, undefined, async (vm, signal) => {
		await shell(vm, signal, 'cat >/tmp/unit.cpp', [], unit);
		const pty = await vm.spawn('/bin/sh', ['-c', startCompiler, 'sh', ...compilerArgs], {
			env,
			signal,
			detachable: true
		});
		pty.ended.catch(() => {}); // Snapshot commit closes the host handle.
		await shell(vm, signal, waitForOpen);
		let bytes;
		await vm.snapshot({
			commit: (snapshot) => {
				bytes = sdk.encodeSnapshot(snapshot);
			}
		});
		return { bytes, session: pty.sessionId, kernel: vm.module };
	});
	// Inline guests expose their compiled kernel. Each restore instantiates it with fresh memory.
	const restoreOptions = {
		sdk,
		guestOptions: { ...options.guestOptions, kernel: kernel ?? options.guestOptions.kernel }
	};
	return {
		snapshotBytes: bytes.byteLength,
		async compile(body) {
			if (typeof body !== 'string') throw new TypeError('Expected a C++ body string');
			return withGuest(restoreOptions, sdk.decodeSnapshot(bytes), async (vm, signal) => {
				const pty = await vm.attach(session);
				pty.ended.catch(() => {});
				return shell(vm, signal, finishCompiler, [], body);
			});
		}
	};
}

/** Independent cold control with identical translation-unit paths and GCC flags. */
export async function compileFreshCpp(options, body) {
	const unit = translationUnit(options.prefix);
	if (typeof body !== 'string') throw new TypeError('Expected a C++ body string');
	return withGuest(options, undefined, async (vm, signal) => {
		await shell(vm, signal, 'cat >/tmp/unit.cpp', [], unit);
		return shell(
			vm,
			signal,
			'set -e; cat >/tmp/body.inc; /tool/g++ "$@"; cat /tmp/demo.s',
			compilerArgs,
			body
		);
	});
}
