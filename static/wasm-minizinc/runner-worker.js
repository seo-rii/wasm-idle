// Official MiniZinc WebAssembly build from minizinc@4.6.0, byte-pinned by the sync script.
const MINIZINC_LOCK = {"assets":{"minizinc.mjs":{"bytes":162727,"sha256":"d7ccf58fbc49e8158fccc1efdd9d1b769e6f9b33d05a469e59e15b5459e25326"},"minizinc.wasm":{"bytes":20779160,"sha256":"349dea7288c4ec61271fc69e96519aa302aa2457bfd711ff06567c48f287e61c"},"minizinc.data":{"bytes":534632,"sha256":"8ebdd9062915dddce0b9c82aad7dcaf7256076054911d2e599f2e36f309197ae"}}};
const PAGE_BYTES = 65536;
const INITIAL_MEMORY_PAGES = 512;
const MAXIMUM_MEMORY_PAGES = 32768;
const STDERR_CAPTURE_BYTES = 65536;
const STDIN_DIRECTORY = '/stdin';
// The official minizinc-js Worker writes these preferences before every session.
const OFFICIAL_PREFERENCES = {
	solverDefaults: [
		['org.minizinc.gecode_presolver', '--backend-flags', '--allow-unbounded-vars']
	],
	tagDefaults: [['', 'org.minizinc.gecode_presolver']]
};
const FLAG_OPTIONS = new Set([
	'-a',
	'--all-solutions',
	'--intermediate',
	'--intermediate-solutions',
	'-f',
	'--free-search',
	'-s',
	'--statistics',
	'--solver-statistics',
	'--compiler-statistics',
	'-v',
	'--verbose',
	'--verbose-compilation',
	'--verbose-solving',
	'--two-pass',
	'--use-gecode',
	'--shave',
	'--sac',
	'-O0',
	'-O1',
	'-O2',
	'-O3',
	'-O4',
	'-O5',
	'--no-optimize',
	'--output-objective',
	'--output-time',
	'--no-output-comments',
	'--output-to-stdout',
	'--non-unique',
	'--canonicalize',
	'-e',
	'--model-check-only',
	'--instance-check-only',
	'--model-interface-only',
	'--model-types-only',
	'--json-stream',
	'--debug',
	'-Werror',
	'-w',
	'--disable-warnings',
	'--allow-multiple-assignments',
	'--solvers',
	'--version'
]);
const integer = (min) => (value) =>
	/^-?\d{1,10}$/u.test(value) && Number(value) >= min && Number(value) <= 2 ** 31 - 1;
const VALUE_OPTIONS = new Map([
	['--solver', (value) => /^[A-Za-z0-9][A-Za-z0-9._@-]{0,127}$/u.test(value)],
	['-n', integer(1)],
	['--num-solutions', integer(1)],
	['-r', integer(-(2 ** 31))],
	['--random-seed', integer(-(2 ** 31))],
	['--seed', integer(-(2 ** 31))],
	['--time-limit', integer(0)],
	['--solver-time-limit', integer(0)],
	['--pre-passes', integer(0)],
	['--output-mode', (value) => ['item', 'dzn', 'json', 'checker'].includes(value)],
	['-D', (value) => value.length <= 65536],
	['--cmdline-data', (value) => value.length <= 65536],
	['--cmdline-json-data', (value) => value.length <= 65536],
	['-d', isWorkspaceDataPath],
	['--data', isWorkspaceDataPath]
]);
const UNSUPPORTED_OPTION_REASONS = new Map([
	['-p', 'the browser build is single-threaded'],
	['--parallel', 'the browser build is single-threaded'],
	['-', 'the model comes from the editor and stdin is mapped to a data file'],
	['--input-from-stdin', 'the model comes from the editor and stdin is mapped to a data file']
]);

function isWorkspaceDataPath(value) {
	return (
		typeof value === 'string' &&
		value.length > 0 &&
		value.length <= 1024 &&
		/\.(?:mzn|dzn|json)$/u.test(value) &&
		!/[\\\0]/u.test(value) &&
		!value.startsWith('/') &&
		!value.startsWith('-') &&
		value.split('/').every((part) => part && part !== '.' && part !== '..')
	);
}

/**
 * Accepts the documented MiniZinc driver options that are meaningful in the browser. Every
 * accepted argument is passed to the real driver unchanged, which still validates it against
 * the selected solver.
 */
function validateMiniZincArgs(args) {
	if (args === undefined) return [];
	if (!Array.isArray(args) || args.length > 64)
		throw invalidArgs('MiniZinc options must be an array of at most 64 strings.');
	const accepted = [];
	for (let index = 0; index < args.length; index++) {
		const arg = args[index];
		if (typeof arg !== 'string') throw invalidArgs('MiniZinc options must be strings.');
		const name =
			arg.includes('=') && arg.startsWith('--') ? arg.slice(0, arg.indexOf('=')) : arg;
		if (UNSUPPORTED_OPTION_REASONS.has(name))
			throw invalidArgs(
				`MiniZinc option ${name} is not supported: ${UNSUPPORTED_OPTION_REASONS.get(name)}.`
			);
		if (FLAG_OPTIONS.has(arg)) {
			accepted.push(arg);
			continue;
		}
		const validate = VALUE_OPTIONS.get(name);
		if (validate) {
			if (name !== arg)
				throw invalidArgs(
					`MiniZinc expects "${name} <value>" as two arguments, not "${arg}".`
				);
			const value = args[++index];
			if (typeof value !== 'string' || !validate(value))
				throw invalidArgs(`Invalid value for MiniZinc option ${name}.`);
			accepted.push(arg, value);
			continue;
		}
		if (isWorkspaceDataPath(arg)) {
			accepted.push(arg);
			continue;
		}
		throw invalidArgs(
			`Unsupported MiniZinc option ${JSON.stringify(arg)}. Supported options: ${[
				...FLAG_OPTIONS,
				...VALUE_OPTIONS.keys()
			].join(', ')}, and workspace .mzn/.dzn/.json files.`
		);
	}
	return accepted;
}

function invalidArgs(message) {
	return Object.assign(new Error(message), {
		code: 'runtime-configuration',
		phase: 'configuration'
	});
}

/**
 * MiniZinc models never read stdin. Preloaded stdin is the instance data instead: a JSON object
 * becomes stdin.json, any other non-empty text becomes stdin.dzn, and empty input adds no file.
 */
function stdinDataFile(stdin) {
	if (typeof stdin !== 'string' || stdin.length === 0) return null;
	const trimmed = stdin.trim();
	if (trimmed.startsWith('{')) {
		try {
			const value = JSON.parse(trimmed);
			if (value && typeof value === 'object' && !Array.isArray(value))
				return { path: `${STDIN_DIRECTORY}/stdin.json`, content: stdin };
		} catch {
			// Not JSON: let the MiniZinc data parser report the dzn syntax error.
		}
	}
	return { path: `${STDIN_DIRECTORY}/stdin.dzn`, content: stdin };
}

// MiniZinc reports a location after "Error:"/"Warning:", or before the source excerpt for
// syntax errors: <file>:<line>.<col>[-[<line>.]<col>][:]
const LOCATION = /^(.+?):(\d+)\.(\d+)(?:-(?:(\d+)\.)?(\d+))?:?$/u;
function minizincDiagnostics(stderr) {
	const lines = stderr.split(/\r?\n/u);
	const diagnostics = [];
	let pendingLocation = null;
	for (let index = 0; index < lines.length; index++) {
		const line = lines[index];
		const location = LOCATION.exec(line);
		if (location && line.endsWith(':')) {
			pendingLocation = { match: location, line: index };
			continue;
		}
		const message = /^(Error|Warning): (.*)$/u.exec(line);
		if (!message) continue;
		const following = LOCATION.exec(lines[index + 1] || '');
		const match =
			following ||
			(pendingLocation && index - pendingLocation.line <= 3 ? pendingLocation.match : null);
		pendingLocation = null;
		if (!match || !match[1].startsWith('/workspace/')) continue;
		const lineNumber = Number(match[2]);
		const columnNumber = Number(match[3]);
		const endLine = match[4] ? Number(match[4]) : lineNumber;
		diagnostics.push({
			fileName: match[1],
			lineNumber,
			columnNumber,
			...(match[5] && endLine === lineNumber
				? { endColumnNumber: Number(match[5]) + 1 }
				: {}),
			severity: message[1].toLowerCase(),
			message: message[2]
		});
	}
	return diagnostics;
}

function createOutput(stream, capture = () => {}) {
	const decoder = new TextDecoder();
	const pending = [];
	const emit = (text) => {
		if (!text) return;
		capture(text);
		self.postMessage({ output: text, stream });
	};
	const flush = (final = false) => {
		emit(decoder.decode(Uint8Array.from(pending), { stream: !final }));
		pending.length = 0;
	};
	return {
		byte(value) {
			if (value === null || value === undefined) return;
			pending.push(value & 255);
			if (value === 10 || pending.length >= 4096) flush();
		},
		line(value) {
			flush();
			emit(`${value}\n`);
		},
		flush
	};
}

async function verifyPayload(payload) {
	if (!payload || payload.fingerprint !== MINIZINC_LOCK.assets['minizinc.wasm'].sha256)
		throw new Error('MiniZinc runtime profile mismatch');
	for (const [name, expected] of Object.entries(MINIZINC_LOCK.assets)) {
		const bytes = payload[name];
		if (!(bytes instanceof Uint8Array) || bytes.byteLength !== expected.bytes)
			throw new Error(`MiniZinc ${name} size mismatch`);
		const digest = Array.from(
			new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)),
			(b) => b.toString(16).padStart(2, '0')
		).join('');
		if (digest !== expected.sha256) throw new Error(`MiniZinc ${name} SHA-256 mismatch`);
	}
}

function memoryLimitError(maximumBytes) {
	return Object.assign(new Error('MiniZinc requires at least 32 MiB of Wasm memory'), {
		code: 'resource-limit',
		resource: 'wasm-memory',
		actual: INITIAL_MEMORY_PAGES * PAGE_BYTES,
		limit: maximumBytes
	});
}

// Change only the declared maximum of the one exported wasm32 memory. All instructions, data
// and imports remain the upstream program; the browser enforces this cap on memory.grow.
function boundMiniZincMemory(bytes, maximumBytes) {
	const input = new Uint8Array(bytes);
	let offset = 8;
	const read = () => {
		let value = 0,
			shift = 0,
			byte;
		do {
			if (offset >= input.length || shift > 28) throw new Error('Invalid MiniZinc Wasm LEB');
			byte = input[offset++];
			value += (byte & 127) * 2 ** shift;
			shift += 7;
		} while (byte & 128);
		return value;
	};
	const encode = (value) => {
		const result = [];
		do {
			const byte = value % 128;
			value = Math.floor(value / 128);
			result.push(byte | (value ? 128 : 0));
		} while (value);
		return result;
	};
	while (offset < input.length) {
		const sectionStart = offset;
		const id = input[offset++],
			length = read(),
			end = offset + length;
		if (end > input.length) throw new Error('Invalid MiniZinc Wasm section');
		if (id === 5) {
			if (read() !== 1 || read() !== 1) throw new Error('Unexpected MiniZinc memory layout');
			const initial = read(),
				maximum = read();
			if (
				offset !== end ||
				initial !== INITIAL_MEMORY_PAGES ||
				maximum !== MAXIMUM_MEMORY_PAGES
			)
				throw new Error('Unexpected MiniZinc memory bounds');
			const cap = Math.min(maximum, Math.floor(maximumBytes / PAGE_BYTES));
			if (!Number.isSafeInteger(cap) || cap < initial) throw memoryLimitError(maximumBytes);
			const section = [1, 1, ...encode(initial), ...encode(cap)];
			const header = [5, ...encode(section.length), ...section];
			const result = new Uint8Array(sectionStart + header.length + input.length - end);
			result.set(input.subarray(0, sectionStart));
			result.set(header, sectionStart);
			result.set(input.subarray(end), sectionStart + header.length);
			return result;
		}
		offset = end;
	}
	throw new Error('Missing MiniZinc memory');
}

function workspacePath(value) {
	if (
		typeof value !== 'string' ||
		!value ||
		/[\\\0]/u.test(value) ||
		value.startsWith('/') ||
		value.split('/').some((p) => !p || p === '.' || p === '..')
	)
		throw new Error('Invalid MiniZinc workspace path');
	return '/workspace/' + value;
}

function writeFile(module, filePath, content) {
	module.FS.mkdirTree(filePath.slice(0, filePath.lastIndexOf('/')));
	module.FS.writeFile(filePath, content);
}

let used = false;
self.onmessage = async ({ data }) => {
	if (!data?.run) return;
	let moduleUrl;
	let phase = 'startup';
	try {
		if (used) throw new Error('MiniZinc requires a fresh Worker per invocation');
		used = true;
		const userArgs = validateMiniZincArgs(data.args);
		await verifyPayload(data.runtimePreflight);
		const payload = data.runtimePreflight;
		const compiled = await WebAssembly.compile(
			boundMiniZincMemory(payload['minizinc.wasm'], data.limits?.maxWasmMemoryBytes)
		);
		let stderrText = '';
		const stdout = createOutput('stdout'),
			stderr = createOutput('stderr', (text) => {
				stderrText += text.slice(0, Math.max(0, STDERR_CAPTURE_BYTES - stderrText.length));
			});
		const flushOutput = (final = false) => {
			stdout.flush(final);
			stderr.flush(final);
		};
		moduleUrl = URL.createObjectURL(
			new Blob([payload['minizinc.mjs']], { type: 'text/javascript' })
		);
		const { default: createMiniZinc } = await import(moduleUrl);
		const module = await createMiniZinc({
			thisProgram: 'minizinc',
			noInitialRun: true,
			noExitRuntime: true,
			instantiateWasm(imports, receive) {
				const instance = new WebAssembly.Instance(compiled, imports);
				receive(instance, compiled);
				return instance.exports;
			},
			getPreloadedPackage: () => payload['minizinc.data'].slice().buffer,
			locateFile: (name) => {
				if (name === 'minizinc.wasm' || name === 'minizinc.data') return name;
				throw new Error(`Unverified MiniZinc asset request: ${name}`);
			},
			print: stdout.line,
			printErr: stderr.line,
			preRun: [
				(instance) => {
					instance.FS.init(null, stdout.byte, stderr.byte);
					instance.FS.mkdirTree('/home/web_user/.minizinc');
					instance.FS.writeFile(
						'/home/web_user/.minizinc/Preferences.json',
						JSON.stringify(OFFICIAL_PREFERENCES)
					);
				}
			]
		});
		module.FS.mkdirTree('/workspace');
		for (const file of data.workspaceFiles || [])
			writeFile(module, workspacePath(file.path), file.content);
		const activePath = data.activePath || 'main.mzn';
		writeFile(module, workspacePath(activePath), data.code);
		const stdinFile = stdinDataFile(data.stdin);
		if (stdinFile) writeFile(module, stdinFile.path, stdinFile.content);
		module.FS.chdir('/workspace');
		phase = 'execute';
		self.postMessage({ type: 'execution-ready' });
		let exitCode;
		try {
			exitCode = module.callMain([
				...userArgs,
				activePath,
				...(stdinFile ? [stdinFile.path] : [])
			]);
		} catch (error) {
			if (error?.name === 'ExitStatus' && Number.isInteger(error.status))
				exitCode = error.status;
			else throw error;
		} finally {
			flushOutput();
			flushOutput(true);
		}
		if (exitCode !== 0) {
			for (const diagnostic of minizincDiagnostics(stderrText))
				self.postMessage({ diagnostic });
			const reason = /^(?:Error: .*|.*: Unrecognized option.*)$/mu.exec(stderrText)?.[0];
			throw Object.assign(
				new Error(
					reason
						? `MiniZinc exited with status ${exitCode}: ${reason}`
						: `MiniZinc exited with status ${exitCode}.`
				),
				{ code: 'runtime' }
			);
		}
		self.postMessage({ results: true });
	} catch (error) {
		const memoryFailure =
			error?.code === 'resource-limit' ||
			/Maximum memory size exceeded|Aborted\(OOM\)|Cannot enlarge memory|Out of memory/iu.test(
				String(error?.message || error)
			);
		self.postMessage({
			error: error?.message || String(error),
			failure: {
				name: error?.name || 'Error',
				message: error?.message || String(error),
				runtimeId: 'MINIZINC',
				code: memoryFailure ? 'resource-limit' : error?.code || 'runtime',
				phase: error?.phase || phase,
				...(memoryFailure
					? {
							resource: 'wasm-memory',
							actual: error?.actual,
							limit: error?.limit ?? data?.limits?.maxWasmMemoryBytes
						}
					: {})
			}
		});
	} finally {
		if (moduleUrl) URL.revokeObjectURL(moduleUrl);
	}
};
