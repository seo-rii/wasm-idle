// Roomette and wasm_exec.js are bundled from the pinned sources by sync:wasm-rattle.
import { Machine } from 'roomette/roomette.js';
import { guestThread } from 'roomette/worker.js';

const crates = __RATTLE_CRATES__;
const compiler = [
	'/opt/rattle/bin/rattle build --unproved --threads 1 --crate-name submission --output Main',
	'--library-crates',
	crates.join(','),
	...crates.map((crate) => `${crate}=/opt/rattle/lib/${crate}.rti`),
	'"$@"'
].join(' ');

function quote(arg) {
	if (typeof arg !== 'string' || arg.includes('\0')) throw new Error('Invalid Rattle argument');
	return "'" + arg.replaceAll("'", "'\\''") + "'";
}

// Only the guest supervisor has the control, diagnostics and executable descriptors.
// Both rattle and Main run as uid 65534. Source and input never become shell commands.
function guestFiles(data, binary) {
	if (data.activePath.includes(',')) throw new Error('Rattle entry paths cannot contain commas');
	const init = `#!/bin/busybox sh
set -e
/bin/busybox mount -t proc proc /proc
# Rattle reserves a large sparse address table. Physical RAM remains fixed by the VM.
echo 1 > /proc/sys/vm/overcommit_memory
/bin/busybox mount -t devtmpfs devtmpfs /dev
${binary ? '' : '/bin/busybox mount -o ro -t erofs /dev/vda /opt/rattle'}
/bin/busybox chown 65534 /work
exec /usr/bin/kwbox vsock open 0=7000 1=7001 2=7002 3=7003 4=7004 5=7005 -- /bin/busybox sh /launch
`;
	const compile = `/bin/busybox su -s /bin/sh -c 'exec ${compiler}' -- runner rattle ${quote('submission=' + data.activePath + ',core,std')} </dev/null >&4 2>&1 3>&- 4>&- 5>&-
status=$?
if [ "$status" = 0 ]; then
	/bin/busybox cat Main >&5 || status=1
fi`;
	const launch = `cd /work || exit 1
status=0
${binary ? '' : compile}
exec 4>&- 5>&-
echo compile:$status >&3
if [ "$status" = 0 ] && [ ${data.prepare ? 1 : 0} = 0 ]; then
	/bin/busybox su -s /bin/sh -c 'echo ready:0 >&3; read -r ack <&3 && exec ./Main "$@" 3>&-' -- runner runner ${data.args.map(quote).join(' ')}
	echo run:$? >&3
fi
exec 0<&- 1>&- 2>&- 3>&-
# Keep the kernel alive until the host has drained all sockets, then terminate the Worker.
exec /bin/busybox sleep 86400
`;
	const files = new Map([
		['init', init],
		['launch', launch],
		['opt/', ''],
		['opt/rattle/', ''],
		['work/', ''],
		[
			'etc/passwd',
			'root:x:0:0:root:/root:/bin/sh\nrunner:x:65534:65534:runner:/work:/bin/sh\n'
		],
		['etc/group', 'root:x:0:\nrunner:x:65534:\n']
	]);
	if (binary) files.set('work/Main', binary);
	for (const { path, content } of [
		...data.workspaceFiles,
		{ path: data.activePath, content: data.code }
	]) {
		const parts = path.split('/');
		if (
			parts.some((part) => !part || part === '.' || part === '..') ||
			path.includes('\\') ||
			path.includes('\0') ||
			parts[0] === 'Main'
		)
			throw new Error('Invalid Rattle workspace path');
		let directory = 'work/';
		for (const name of parts.slice(0, -1)) {
			directory += name + '/';
			files.set(directory, '');
		}
		files.set('work/' + path, content);
	}
	return files;
}

function socket(vm, port) {
	return new Promise((resolve) => {
		const listener = vm.listen(port, (connection) => {
			listener.close();
			resolve(connection);
		});
	});
}

async function collect(stream, maxBytes) {
	const blocks = [];
	let size = 0;
	for await (const bytes of stream) {
		if ((size += bytes.length) > maxBytes)
			throw new Error('Rattle compiler output exceeded its limit');
		blocks.push(bytes);
	}
	return new Blob(blocks);
}

let inputRequest;
async function sendInput(connection, runId) {
	const writer = connection.writable.getWriter();
	while (true) {
		const chunk = await new Promise((resolve) => {
			inputRequest = { runId, resolve };
			self.postMessage({ type: 'stdin-request' });
		});
		if (chunk === null) return writer.close();
		await writer.write(chunk);
	}
}

async function output(connection, stream) {
	const text = connection.readable.pipeThrough(new TextDecoderStream());
	for await (const output of text) self.postMessage({ output, stream });
}

async function execute(vm, data, cacheKey, binary) {
	const [input, stdout, stderr, control, diagnostic, elf] = await Promise.all(
		[7000, 7001, 7002, 7003, 7004, 7005].map((port) => socket(vm, port))
	);
	const [messages, image] = await Promise.all([
		collect(diagnostic.readable, 1024 * 1024),
		collect(elf.readable, 16 * 1024 * 1024)
	]);
	const status = control.readable.pipeThrough(new TextDecoderStream()).getReader();
	let text = '';
	async function exitCode(label) {
		while (!text.includes('\n')) {
			const { value, done } = await status.read();
			if (done || value.length + text.length > 64)
				throw new Error('Rattle guest status missing');
			text += value;
		}
		const line = text.slice(0, text.indexOf('\n'));
		text = text.slice(line.length + 1);
		if (!line.startsWith(label + ':') || !/^\d{1,3}$/u.test(line.slice(label.length + 1)))
			throw new Error('Invalid Rattle guest status');
		return Number(line.slice(label.length + 1));
	}
	if (await exitCode('compile')) {
		self.postMessage({
			output: (await messages.text()) || 'Rattle compilation failed\n',
			stream: 'stderr'
		});
		return false;
	}
	if (!binary) {
		const bytes = new Uint8Array(await image.arrayBuffer());
		if (bytes.length < 64 || ![127, 69, 76, 70, 2, 1].every((n, i) => bytes[i] === n))
			throw new Error('Rattle returned no x86-64 executable');
		self.postMessage({ evidence: { cacheKey, bytes } }, [bytes.buffer]);
	}
	if (data.prepare) return true;
	// The program cannot start until its dedicated socket has acknowledged compilation.
	if (await exitCode('ready')) throw new Error('Rattle guest failed to launch the program');
	self.postMessage({ type: 'execution-ready' });
	await control.writable.getWriter().write('run\n');
	// A program may exit without consuming stdin. The VM owns all remaining stream lifetimes.
	void sendInput(input, data.runId).catch(() => {});
	const [code] = await Promise.all([
		exitCode('run'),
		output(stdout, 'stdout'),
		output(stderr, 'stderr')
	]);
	if (code)
		self.postMessage({
			output: `Rattle program exited with status ${code}\n`,
			stream: 'stderr'
		});
	return code === 0;
}

async function run(data) {
	const { kernel, cpu, disk, prepared } = data.runtimePreflight;
	// This Worker and its toolchain are pinned. stdin and argv belong to execution only.
	const inputs = [
		data.activePath,
		data.code,
		...data.workspaceFiles.map(({ path, content }) => [path, content])
	];
	const hash = await crypto.subtle.digest(
		'SHA-256',
		new TextEncoder().encode(JSON.stringify(inputs))
	);
	const cacheKey = Array.from(new Uint8Array(hash), (byte) =>
		byte.toString(16).padStart(2, '0')
	).join('');
	const binary = prepared?.cacheKey === cacheKey ? prepared.bytes : undefined;
	if (data.prepare && binary) return true;
	self.postMessage({
		progress: {
			percent: 10,
			stage: binary ? 'Starting Rattle program' : 'Compiling with Rattle'
		}
	});
	const vm = new Machine(guestThread);
	await vm.start({
		type: 'boot',
		archives: [],
		memory: __RATTLE_MEMORY_MIB__,
		kernel,
		cpu,
		files: guestFiles(data, binary),
		disks: binary ? [] : [{ blob: disk }],
		append: 'quiet kw.loopback=0'
	});
	return Promise.race([
		execute(vm, data, cacheKey, binary),
		vm.exited.then(() => {
			throw new Error('Rattle guest stopped unexpectedly');
		})
	]);
}

let started = false;
self.onmessage = async ({ data, isTrusted }) => {
	if (!isTrusted) return;
	if (data?.type === 'stdin-response') {
		if (
			inputRequest &&
			inputRequest.runId === data.runId &&
			(data.chunk === null || typeof data.chunk === 'string')
		) {
			const { resolve } = inputRequest;
			inputRequest = undefined;
			resolve(data.chunk);
		}
		return;
	}
	if (!data?.run || started) return;
	started = true;
	try {
		self.postMessage({ results: await run(data) });
	} catch (error) {
		self.postMessage({ error: `Rattle execution failed: ${error.message || error}` });
	}
};
