// Experimental browser API for the Debian GCC 12 x86-64 toolchain.
// Both paths compile the body as an include after a trusted namespace-scope prefix.
const env = { LD_LIBRARY_PATH: '/tool/lib', LC_ALL: 'C', TMPDIR: '/tmp' };

async function compilerJob({ prefix, aonohako, standard }) {
	if (typeof prefix !== 'string') throw new TypeError('Expected a C++ prefix string');
	let work = '/tmp';
	let unit = 'unit.cpp';
	let body = 'body.inc';
	let args = ['-std=gnu++20', '-O2'];
	let settings = env;
	let mtime = '';
	if (aonohako !== undefined) {
		const input = structuredClone(aonohako);
		// The regular snapshot remains usable without building the GCC package.
		const { aonohakoOptions, aonohakoDirectory } =
			await import('../../packages/gcc/dist/aonohako.js');
		const job = aonohakoOptions(input);
		standard ??= 'c++17';
		if (!['c++03', 'c++11', 'c++14', 'c++17', 'c++20', 'c++23'].includes(standard))
			throw new Error('Unsupported Aonohako snapshot standard');
		work = aonohakoDirectory(job);
		unit = 'Main.cpp';
		body = '.input/Main.cpp';
		// The snapshot's FIFO and the translation unit represent one source to the judge.
		args = [
			'-O2',
			'-Wall',
			'-pipe',
			'-DONLINE_JUDGE=1',
			`-std=${standard}`,
			`-fmacro-prefix-map=${work}/.input=${work}`
		];
		mtime = job.sourceMtimeSeconds?.toString() ?? '';
		settings = {
			...env,
			TMPDIR: work + '/.tmp',
			LC_ALL: 'C.UTF-8',
			LANG: 'C.UTF-8',
			TZ: 'UTC',
			ONLINE_JUDGE: '1',
			...(job.epochSeconds === undefined
				? {}
				: { SOURCE_DATE_EPOCH: String(job.epochSeconds) })
		};
	} else if (standard !== undefined) {
		throw new Error('The snapshot standard requires the Aonohako environment');
	}
	const source = work + '/' + unit;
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
			...(aonohako === undefined ? [] : ['/sysroot/usr/local/include']),
			'/sysroot/usr/include/x86_64-linux-gnu',
			'/sysroot/usr/include'
		].flatMap((dir) => ['-isystem', dir]),
		...args,
		'-S',
		source,
		'-o',
		'/tmp/demo.s'
	];
	return {
		env: settings,
		work,
		source,
		body: work + '/' + body,
		mtime,
		unit: prefix + (prefix && !prefix.endsWith('\n') ? '\n' : '') + `#include "${body}"\n`,
		args: compilerArgs
	};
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

async function shell(vm, signal, script, args = [], input, environment = env) {
	const { stdout, stderr, exitCode } = await vm.exec('/bin/sh', ['-c', script, 'sh', ...args], {
		signal,
		env: environment,
		input
	});
	if (exitCode !== 0)
		throw new Error(stderr.trim() || `Guest command exited with status ${exitCode}`);
	return stdout;
}

const setMtime = `
stamp() { if [ -n "$mtime" ]; then touch -d "@$mtime" "$1"; fi; }
`;

async function prepareUnit(vm, signal, job) {
	if (job.work.startsWith('/work/')) {
		// The pinned Debian image has no writable /work. Only this fixed setup
		// command runs as root. The compiler still runs as the guest user.
		const { exitCode, stderr } = await vm.exec(
			'/bin/sh',
			['-c', 'mkdir -pm 700 "$1" && chown user "$1"', 'sh', job.work],
			{ user: 'root', signal }
		);
		if (exitCode !== 0) throw new Error(stderr || 'Cannot create Aonohako workspace');
	}
	await shell(
		vm,
		signal,
		`set -e
${setMtime}
mtime=$3
if [ "$1" != /tmp ]; then
  for header in /usr/include/zlib.h /usr/include/zconf.h /usr/local/include/testlib.h; do
    test -s "/sysroot$header" || { echo "Missing Aonohako header: $header" >&2; exit 1; }
  done
  mkdir -p "$1/.input" "$1/.tmp"
fi
cat >"$2"
stamp "$2"`,
		[job.work, job.source, job.mtime],
		job.unit
	);
}

const startCompiler = `
set -e
${setMtime}
body=$1 mtime=$2
shift 2
mkfifo "$body" /tmp/next.src
stamp "$body"
(exec 3>"$body"; : >/tmp/opened; cat /tmp/next.src >&3) &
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
    echo "GCC exited before opening the body" >&2
    exit 1
  fi
  sleep 0.1
done
`;

// GCC may reopen the include. Keep the first reader on the original FIFO
// and give subsequent opens a regular file containing exactly the same bytes.
const finishCompiler = `
set -e
${setMtime}
body=$1 mtime=$2
cat >"$body.regular"
stamp "$body.regular"
mv "$body.regular" "$body"
cat "$body" >/tmp/next.src
while [ ! -e /tmp/status ]; do sleep 0.1; done
code=$(cat /tmp/status)
if [ "$code" != 0 ]; then tail -c 65536 /tmp/compiler.log >&2; exit "$code"; fi
cat /tmp/demo.s
`;

/** Capture once before accepting any body. Reuse the same immutable disks,
 * CPU settings, and read-only /tool and /sysroot mounts for every restore. */
export async function createIsolatedCppCompiler(options) {
	const job = await compilerJob(options);
	const { sdk } = options;
	const { bytes, session, kernel } = await withGuest(options, undefined, async (vm, signal) => {
		await prepareUnit(vm, signal, job);
		const pty = await vm.spawn(
			'/bin/sh',
			['-c', startCompiler, 'sh', job.body, job.mtime, ...job.args],
			{
				env: job.env,
				cwd: job.work === '/tmp' ? undefined : job.work,
				signal,
				detachable: true
			}
		);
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
				return shell(vm, signal, finishCompiler, [job.body, job.mtime], body);
			});
		}
	};
}

/** Independent cold control with identical translation-unit paths and GCC flags. */
export async function compileFreshCpp(options, body) {
	const job = await compilerJob(options);
	if (typeof body !== 'string') throw new TypeError('Expected a C++ body string');
	return withGuest(options, undefined, async (vm, signal) => {
		await prepareUnit(vm, signal, job);
		return shell(
			vm,
			signal,
			`set -e
${setMtime}
if [ "$1" != /tmp ]; then cd "$1"; fi
body=$2 mtime=$3
shift 3
cat >"$body"
stamp "$body"
/tool/g++ "$@"
cat /tmp/demo.s`,
			[job.work, job.body, job.mtime, ...job.args],
			body,
			job.env
		);
	});
}
