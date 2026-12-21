import { assertStaticElf64ProgramHeaders } from '@wasm-idle/core';

const MiB = 1024 * 1024;
const localeFiles = [
	'LC_ADDRESS',
	'LC_COLLATE',
	'LC_CTYPE',
	'LC_IDENTIFICATION',
	'LC_MEASUREMENT',
	'LC_MESSAGES/SYS_LC_MESSAGES',
	'LC_MONETARY',
	'LC_NAME',
	'LC_NUMERIC',
	'LC_PAPER',
	'LC_TELEPHONE',
	'LC_TIME'
];

function checkProgram(program) {
	const view = new DataView(program.buffer, program.byteOffset, program.byteLength);
	if (
		view.getUint32(0) !== 0x7f454c46 ||
		program[4] !== 2 ||
		program[5] !== 1 ||
		program[6] !== 1 ||
		view.getUint16(16, true) !== 2 ||
		view.getUint16(18, true) !== 62 ||
		view.getUint32(20, true) !== 1 ||
		view.getUint16(52, true) !== 64
	)
		throw new Error('Expected a static x86-64 Linux ELF executable.');
	assertStaticElf64ProgramHeaders(view);
}

async function loadAsset(name, assetsUrl) {
	const response = await fetch(new URL(name, assetsUrl));
	if (!response.ok) throw new Error(`Could not load ${name} (HTTP ${response.status}).`);
	return new Uint8Array(await response.arrayBuffer());
}

async function loadLocale(MemoryFs, assetsUrl) {
	// The static glibc binary needs the locale data even though the host distro uses musl.
	const fs = new MemoryFs();
	fs.mkdir('/C.utf8', 0o755);
	fs.mkdir('/C.utf8/LC_MESSAGES', 0o755);
	await Promise.all(
		localeFiles.map(async (file) => {
			const name = `C.utf8/${file}`;
			fs.writeFile(`/${name}`, await loadAsset(name, assetsUrl), { mode: 0o444 });
		})
	);
	return { fs, readOnly: true };
}

let pendingRead;

async function feedInput(stream, input) {
	const writer = stream.getWriter();
	try {
		if (input !== null) {
			if (input.byteLength) await writer.write(input);
		} else {
			for (;;) {
				const bytes = await new Promise((resolve) => {
					pendingRead = resolve;
					self.postMessage({ read: true });
				});
				if (bytes === null) break;
				if (bytes.byteLength) await writer.write(bytes);
			}
		}
		await writer.close();
	} finally {
		writer.releaseLock();
	}
}

async function forwardOutput(stream, name, judgeLimit) {
	// A leading BOM is part of the bytes compared by the judge.
	const judge = judgeLimit !== undefined;
	const decoder = new TextDecoder('utf-8', { ignoreBOM: judge, fatal: judge });
	// Match execute.clipUTF8. Checking a chunk first lets the output decoder
	// retain a partial character from the previous chunk if this one is invalid.
	const check = judge && new TextDecoder('utf-8', { fatal: true });
	const limit = judgeLimit ?? MiB;
	let remaining = limit;
	let truncated = false;
	let invalid = false;
	for await (const bytes of stream) {
		if (bytes.byteLength > remaining) {
			if (!judge || name !== 'stderr') {
				const size = limit % MiB ? `${limit} bytes` : `${limit / MiB} MiB`;
				throw new Error(`Guest ${name} exceeds ${size}.`);
			}
			// Keep draining stderr so diagnostics cannot block the program.
			truncated = true;
		}
		const chunk = bytes.subarray(0, remaining);
		remaining -= chunk.byteLength;
		if (!chunk.byteLength || invalid) continue;
		if (check) {
			try {
				check.decode(chunk, { stream: true });
			} catch {
				// Only the first malformed chunk needs a byte-wise scan. Keep
				// draining and counting the rest against the byte limit.
				let prefix = '';
				try {
					for (let i = 0; i < chunk.length; i++)
						prefix += decoder.decode(chunk.subarray(i, i + 1), { stream: true });
				} catch {
					invalid = true;
				}
				if (prefix) self.postMessage({ [name]: prefix });
				continue;
			}
		}
		const text = decoder.decode(chunk, { stream: true });
		if (text) self.postMessage({ [name]: text });
	}
	if (invalid || truncated) return true;
	let tail;
	try {
		tail = decoder.decode();
	} catch {
		return true; // Incomplete UTF-8 at EOF.
	}
	if (tail) self.postMessage({ [name]: tail });
	return false;
}

function runDirectory(options) {
	if (options === undefined) return;
	const { workRoot = '/work', runId = crypto.getRandomValues(new Uint32Array(1))[0] } = options;
	if (workRoot !== '/work' && workRoot !== '/tmp')
		throw new TypeError('Aonohako workRoot must be /work or /tmp.');
	if (!Number.isInteger(runId) || runId < 0 || runId > 0xffffffff)
		throw new TypeError('Aonohako runId must be an unsigned 32-bit integer.');
	return `${workRoot}/aonohako-run-${runId}`;
}

async function spawnInWorkspace(vm, root, files, addressSpaceMiB) {
	// All writable paths live on the guest's disposable overlay, inside its memory limit.
	// Only fixed setup commands run as root. Never run the ELF as root.
	async function setup(file, args, user = 'root') {
		const { exitCode, stderr } = await vm.exec(file, args, { user });
		if (exitCode !== 0) throw new Error(stderr || 'Failed to prepare Aonohako workspace.');
	}
	const cwd = `${root}/box`;
	// Match WorkspaceScopedDirs and WorkspaceScopedEnv in Aonohako's internal/security/env.go.
	const workspace = {
		HOME: `${root}/.home`,
		TMPDIR: `${root}/.tmp`,
		XDG_CACHE_HOME: `${root}/.cache`,
		GOCACHE: `${root}/.gocache`,
		GOMODCACHE: `${root}/.gomodcache`,
		GOPATH: `${root}/.gopath`,
		MPLCONFIGDIR: `${root}/.mpl`,
		PIP_CACHE_DIR: `${root}/.pip-cache`,
		DOTNET_CLI_HOME: `${root}/.dotnet-home`,
		NUGET_PACKAGES: `${root}/.nuget`,
		NUGET_SCRATCH: `${root}/.nuget-scratch`,
		NUGET_HTTP_CACHE_PATH: `${root}/.nuget-http-cache`,
		NUGET_PLUGINS_CACHE_PATH: `${root}/.nuget-plugins-cache`,
		KONAN_USER_HOME: `${root}/.konan-home`,
		KONAN_DATA_DIR: `${root}/.konan`,
		MIX_HOME: `${root}/.mix`,
		HEX_HOME: `${root}/.hex`,
		JULIA_DEPOT_PATH: `${root}/.julia`,
		IMG_OUT_DIR: `${root}/__img__`
	};
	const dirs = Object.values(workspace);
	// unkernel resolves users through the guest's passwd database, even for numeric UIDs.
	await setup('/usr/sbin/addgroup', ['-g', '65532', 'judge']);
	await setup('/usr/sbin/adduser', ['-H', '-D', '-G', 'judge', '-u', '65532', 'judge']);
	// Match Aonohako: the guest can traverse the job root but cannot replace box.
	await setup('/bin/mkdir', ['-p', '-m', '710', root]);
	await setup('/bin/chown', ['root:judge', root]);
	await setup('/bin/mkdir', ['-m', '700', ...dirs]);
	await setup('/bin/chown', ['judge:judge', ...dirs]);
	// The guest user can write to the box but cannot replace its root-owned Main.
	const executable = `${cwd}/Main`;
	await setup('/bin/mkdir', ['-m', '1777', cwd]);
	await setup('/bin/cp', ['/input/program.elf', executable]);
	files.rm('/program.elf');
	await setup('/bin/chmod', ['555', executable]);
	const inputFile = files.exists('/stdin') ? `${workspace.TMPDIR}/stdin-0` : null;
	if (inputFile) {
		await setup('/bin/cp', ['/input/stdin', inputFile], 'judge');
		files.rm('/stdin');
		await setup('/bin/chmod', ['400', inputFile], 'judge');
	}
	// Keep paths in positional arguments. QEMU maps a fixed stack, even with an unlimited
	// stack rlimit. Reserve 128 MiB within the guest. ash counts file size in 512-byte blocks.
	// Its -v limit uses KiB and includes QEMU's own mappings.
	const addressSpaceKiB = addressSpaceMiB === undefined ? '' : String(addressSpaceMiB * 1024);
	const script = `
		unset USER LOGNAME PWD SHELL OLDPWD SHLVL TERM _
		ulimit -S -s unlimited
		ulimit -n 64
		ulimit -f 262144
		if [ -n "$2" ]; then ulimit -v "$2"; fi
		if [ "$#" = 3 ]; then exec < "$3"; fi
		exec /input/qemu-x86_64 -s 134217728 "$1"
	`;
	const args = ['-ec', script, 'aonohako', executable, addressSpaceKiB];
	if (inputFile) args.push(inputFile);
	return vm.spawn('/bin/sh', args, {
		pty: false,
		user: 'judge',
		cwd,
		env: {
			PATH: '/usr/local/go/bin:/usr/local/cargo/bin:/usr/local/bin:/usr/local/sbin:/usr/bin:/usr/sbin:/bin:/sbin',
			LANG: 'C.UTF-8',
			LC_ALL: 'C.UTF-8',
			ONLINE_JUDGE: '1',
			PYTHONPATH: '/usr/local/lib/aonohako/python',
			PYTHONDONTWRITEBYTECODE: '1',
			RUSTUP_HOME: '/usr/local/rustup',
			CARGO_HOME: '/usr/local/cargo',
			DOTNET_ROOT: '/opt/dotnet',
			GOMAXPROCS: '1',
			OMP_NUM_THREADS: '1',
			OPENBLAS_NUM_THREADS: '1',
			MKL_NUM_THREADS: '1',
			NUMEXPR_NUM_THREADS: '1',
			VECLIB_MAXIMUM_THREADS: '1',
			BLIS_NUM_THREADS: '1',
			TF_NUM_INTRAOP_THREADS: '1',
			TF_NUM_INTEROP_THREADS: '1',
			JULIA_NUM_THREADS: '1',
			XLA_FLAGS: '--xla_cpu_multi_thread_eigen=false intra_op_parallelism_threads=1',
			...workspace,
			TMP: workspace.TMPDIR,
			TEMP: workspace.TMPDIR,
			TEMPDIR: workspace.TMPDIR,
			JAVA_TOOL_OPTIONS: `-Djava.io.tmpdir=${workspace.TMPDIR}`,
			GOENV: 'off',
			GOTELEMETRY: 'off',
			GOTOOLCHAIN: 'local',
			DOTNET_PROCESSOR_COUNT: '1',
			DOTNET_SKIP_FIRST_TIME_EXPERIENCE: '1',
			DOTNET_CLI_TELEMETRY_OPTOUT: '1',
			DOTNET_CLI_WORKLOAD_UPDATE_NOTIFY_DISABLE: '1',
			DOTNET_EnableDiagnostics: '0',
			DOTNET_GENERATE_ASPNET_CERTIFICATE: 'false',
			DOTNET_NOLOGO: '1',
			COMPlus_EnableDiagnostics: '0',
			MSBuildEnableWorkloadResolver: 'false',
			JULIA_PROBE_LIBSTDCXX: '0',
			R_HOME: '/usr/lib/R',
			R_SHARE_DIR: '/usr/share/R/share',
			R_INCLUDE_DIR: '/usr/share/R/include',
			R_DOC_DIR: '/usr/share/R/doc',
			R_DEFAULT_PACKAGES: 'NULL'
		}
	});
}

async function run({ program, input, assetsUrl, aonohako }) {
	const root = runDirectory(aonohako);
	checkProgram(program);
	const sdkUrl = new URL('sdk/dist/web.mjs', assetsUrl);
	const { BaseDisk, checkSupport, createKernel, MemoryFs } = await import(
		/* @vite-ignore */ sdkUrl.href
	).catch((error) => {
		throw new Error(
			`Could not load unkernel. Run node scripts/prepare-gcc-cross-unkernel.mjs and serve the prepared assets. ${error.message}`
		);
	});
	const support = await checkSupport();
	if (!support.ok) throw new Error(support.problems.join('\n'));

	const [alpine, qemu, locale] = await Promise.all([
		loadAsset('alpine.erofs', assetsUrl),
		loadAsset('qemu-x86_64-11.0.5', assetsUrl),
		root && loadLocale(MemoryFs, assetsUrl)
	]);
	// The pinned image is under 4 MiB. A memory-backed read-only disk also works
	// on static hosts that don't serve byte ranges.
	const distro = new BaseDisk({
		size: alpine.byteLength,
		read: (offset, length) => alpine.subarray(offset, offset + length)
	});
	const files = new MemoryFs();
	files.writeFile('/qemu-x86_64', qemu, { mode: 0o555 });
	files.writeFile('/program.elf', program, { mode: 0o555 });
	if (root && input !== null) {
		files.writeFile('/stdin', input, { mode: 0o444 });
		input = new Uint8Array(); // Close the unused pipe instead of sending the bytes twice.
	}
	const mounts = { '/input': { fs: files, readOnly: true } };
	if (locale) mounts['/usr/lib/locale'] = locale;
	// Run the kernel in this dedicated Worker. The page owns its lifetime.
	const cpus = aonohako?.cpus ?? 1;
	const vm = await createKernel({
		worker: false,
		cpus,
		memoryMiB: 384,
		distro,
		mounts
	});
	try {
		// The SDK can fall back to one CPU when shared memory or nested Workers are unavailable.
		if (cpus > 1 && vm.stats().cpus !== cpus)
			throw new Error(`Unkernel could not start the requested ${cpus} guest CPUs.`);
		const child = root
			? await spawnInWorkspace(vm, root, files, aonohako.addressSpaceMiB)
			: await vm.spawn('/input/qemu-x86_64', ['/input/program.elf'], {
					pty: false,
					user: 'user'
				});
		self.postMessage({ started: true });
		// Programs may exit early or close stdin while the terminal is waiting for input.
		void feedInput(child.stdin, input).catch((error) => {
			if (error?.code !== 'EPIPE')
				self.postMessage({ error: error?.message || String(error) });
		});
		try {
			const [end, stdoutTruncated, stderrTruncated] = await Promise.all([
				child.ended,
				forwardOutput(child.stdout, 'stdout', aonohako?.stdoutBytes),
				forwardOutput(child.stderr, 'stderr', aonohako?.stderrBytes)
			]);
			if (end.type !== 'exit' && end.type !== 'signal')
				throw new Error('The guest disconnected before the program exited.');
			return {
				exitCode: end.type === 'exit' ? end.code : null,
				signal: end.type === 'signal' ? end.signal : null,
				...(root && { stdoutTruncated, stderrTruncated })
			};
		} catch (error) {
			child.kill('KILL');
			throw error;
		} finally {
			pendingRead?.(null);
			pendingRead = undefined;
		}
	} finally {
		await vm.stop();
	}
}

self.onmessage = async ({ data }) => {
	if ('stdin' in data) {
		pendingRead?.(data.stdin);
		pendingRead = undefined;
		return;
	}
	try {
		self.postMessage({ result: await run(data) });
	} catch (error) {
		self.postMessage({ error: error instanceof Error ? error.message : String(error) });
	}
};
