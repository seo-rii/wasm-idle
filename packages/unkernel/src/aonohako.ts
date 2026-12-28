import type { AonohakoOptions } from './types.js';

const MiB = 1024 * 1024;
export const defaultFileSizeBytes = 128 * MiB;

export interface JudgeJob {
	/** The job directory. The program runs in its `box`. */
	root: string;
	cpus: number;
	addressSpaceMiB?: number;
	stackReserveMiB: number;
	translationCacheMiB?: number;
	allowProcesses: boolean;
	allowThreadSignals: boolean;
	fileSizeBytes: number;
	stdinBytes: number;
	stdoutBytes: number;
	stdoutCaptureBytes?: number;
	stderrBytes: number;
}

export function judgeJob(options: AonohakoOptions | undefined): JudgeJob | undefined {
	if (options === undefined) return;
	const allowed = [
		'workRoot',
		'runId',
		'cpus',
		'addressSpaceMiB',
		'stackReserveMiB',
		'translationCacheMiB',
		'allowProcesses',
		'allowThreadSignals',
		'fileSizeBytes',
		'stdinBytes',
		'stdoutBytes',
		'stdoutCaptureBytes',
		'stderrBytes'
	];
	if (
		!options ||
		Object.getPrototypeOf(options) !== Object.prototype ||
		Object.keys(options).some((key) => !allowed.includes(key))
	)
		throw new TypeError(`Expected Aonohako options with optional ${allowed.join(', ')}.`);
	const {
		workRoot = '/work',
		runId = crypto.getRandomValues(new Uint32Array(1))[0],
		cpus = 1,
		addressSpaceMiB,
		stackReserveMiB = 128,
		translationCacheMiB,
		allowProcesses = false,
		allowThreadSignals = false,
		fileSizeBytes = 0,
		stdinBytes = 64 * MiB,
		stdoutBytes = 8 * MiB,
		stdoutCaptureBytes,
		stderrBytes = MiB
	} = options;
	if (workRoot !== '/work' && workRoot !== '/tmp')
		throw new TypeError('Aonohako workRoot must be /work or /tmp.');
	if (!Number.isInteger(runId) || runId < 0 || runId > 0xffffffff)
		throw new TypeError('Aonohako runId must be an unsigned 32-bit integer.');
	if (!Number.isInteger(cpus) || cpus < 1 || cpus > 16)
		throw new TypeError('Aonohako cpus must be an integer from 1 to 16.');
	// Aonohako's batch C/C++ limit is max(512, memoryMB + 64) with memoryMB up to 4096.
	if (
		addressSpaceMiB !== undefined &&
		(!Number.isInteger(addressSpaceMiB) || addressSpaceMiB < 512 || addressSpaceMiB > 4160)
	)
		throw new TypeError('Aonohako addressSpaceMiB must be an integer from 512 to 4160.');
	if (!Number.isInteger(stackReserveMiB) || stackReserveMiB < 8 || stackReserveMiB > 128)
		throw new TypeError('Aonohako stackReserveMiB must be an integer from 8 to 128.');
	if (
		translationCacheMiB !== undefined &&
		(!Number.isInteger(translationCacheMiB) ||
			translationCacheMiB < 1 ||
			translationCacheMiB > 128)
	)
		throw new TypeError('Aonohako translationCacheMiB must be an integer from 1 to 128.');
	if (typeof allowProcesses !== 'boolean')
		throw new TypeError('Aonohako allowProcesses must be a boolean.');
	if (typeof allowThreadSignals !== 'boolean')
		throw new TypeError('Aonohako allowThreadSignals must be a boolean.');
	if (!Number.isInteger(fileSizeBytes) || fileSizeBytes < 0 || fileSizeBytes > 1024 * MiB)
		throw new TypeError('Aonohako fileSizeBytes must be an integer from 0 to 1073741824.');
	const limits = { stdinBytes, stdoutBytes, stderrBytes };
	for (const [name, value] of Object.entries(limits)) {
		const min = name === 'stderrBytes' ? 0 : 1;
		if (!Number.isInteger(value) || value < min || value > 64 * MiB)
			throw new TypeError(`Aonohako ${name} must be an integer from ${min} to 67108864.`);
	}
	if (
		stdoutCaptureBytes !== undefined &&
		(!Number.isInteger(stdoutCaptureBytes) ||
			stdoutCaptureBytes < 0 ||
			stdoutCaptureBytes > 8 * MiB)
	)
		throw new TypeError('Aonohako stdoutCaptureBytes must be an integer from 0 to 8388608.');
	// Aonohako caps each stream at the execution limit before applying capture limits.
	limits.stderrBytes = Math.min(stderrBytes, stdoutBytes);
	if (cpus > 1 && !globalThis.crossOriginIsolated)
		throw new Error('Multiple guest CPUs require cross-origin isolation (COOP and COEP).');
	return {
		root: `${workRoot}/aonohako-run-${runId}`,
		cpus,
		addressSpaceMiB,
		stackReserveMiB,
		translationCacheMiB,
		allowProcesses,
		allowThreadSignals,
		fileSizeBytes: fileSizeBytes || defaultFileSizeBytes,
		stdoutCaptureBytes,
		...limits
	};
}

export function judgeEmulatorArgs(job: JudgeJob) {
	// QEMU maps a fixed main stack even with an unlimited stack rlimit.
	const args = ['-s', String(job.stackReserveMiB * MiB)];
	// QEMU takes the stack in bytes and the code cache in MiB.
	if (job.translationCacheMiB !== undefined)
		args.push('-tb-size', String(job.translationCacheMiB));
	if (!job.allowProcesses) args.push('-deny-processes');
	if (!job.allowThreadSignals) args.push('-deny-thread-signals');
	args.push(`${job.root}/box/Main`);
	return args;
}

/** Match WorkspaceScopedDirs and WorkspaceScopedEnv in Aonohako's internal/security/env.go. */
export function judgeEnvironment(root: string) {
	const directories = {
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
	const environment: Record<string, string> = {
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
		...directories,
		TMP: directories.TMPDIR,
		TEMP: directories.TMPDIR,
		TEMPDIR: directories.TMPDIR,
		JAVA_TOOL_OPTIONS: `-Djava.io.tmpdir=${directories.TMPDIR}`,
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
		R_DEFAULT_PACKAGES: 'NULL',
		// Match sandboxBaseEnvironment when Aonohako runs a job without network access.
		http_proxy: '',
		https_proxy: '',
		HTTP_PROXY: '',
		HTTPS_PROXY: '',
		NO_PROXY: '*',
		no_proxy: '*'
	};
	return { directories: Object.values(directories), environment };
}
