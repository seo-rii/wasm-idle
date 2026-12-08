const SEQUENCE_INDEX = 0;
const LENGTH_INDEX = 1;
const HEADER_BYTES = Int32Array.BYTES_PER_ELEMENT * 2;
const EOF_LENGTH = -1;
const textEncoder = new TextEncoder();
const stdinDecoder = new TextDecoder();

let currentRun = null;

function postProgress(percent) {
	self.postMessage({ progress: { percent: Math.max(0, Math.min(100, percent)) } });
}

function normalizePath(value) {
	const parts = [];
	for (const part of String(value || '')
		.replace(/^\/+/, '')
		.replaceAll('\\', '/')
		.split('/')) {
		if (!part || part === '.') continue;
		if (part === '..') {
			parts.pop();
			continue;
		}
		if (part.includes('\0')) continue;
		parts.push(part);
	}
	return parts.join('/');
}

function dirname(value) {
	const index = value.lastIndexOf('/');
	return index === -1 ? '' : value.slice(0, index);
}

function basename(value) {
	return value.split('/').pop() || value;
}

function mkdirp(FS, absolutePath) {
	if (!absolutePath || absolutePath === '/') return;
	FS.mkdirTree(absolutePath);
}

function writeFile(FS, absolutePath, content) {
	mkdirp(FS, dirname(absolutePath));
	FS.writeFile(absolutePath, typeof content === 'string' ? textEncoder.encode(content) : content);
}

function fileExists(FS, absolutePath) {
	try {
		FS.lookupPath(absolutePath);
		return true;
	} catch {
		return false;
	}
}

function assetUrl(baseUrl, assetVersion, filePath) {
	const url = new URL(filePath, baseUrl);
	if (assetVersion) url.searchParams.set('v', assetVersion);
	return url.href;
}

function createLazyFile(FS, baseUrl, assetVersion, filePath) {
	const normalized = normalizePath(filePath);
	if (!normalized) return;
	const absolutePath = `/${normalized}`;
	if (fileExists(FS, absolutePath)) return;
	const directory = dirname(absolutePath) || '/';
	mkdirp(FS, directory);
	FS.createLazyFile(
		directory,
		basename(absolutePath),
		assetUrl(baseUrl, assetVersion, normalized),
		true,
		false
	);
}

function payloadViewOf(control) {
	return new Uint8Array(
		control.buffer,
		control.byteOffset + HEADER_BYTES,
		control.byteLength - HEADER_BYTES
	);
}

function readBufferedStdin(control) {
	const length = Atomics.load(control, LENGTH_INDEX);
	if (length === EOF_LENGTH) return null;
	const payload = payloadViewOf(control);
	return stdinDecoder.decode(payload.slice(0, length));
}

function waitForBufferedStdin(control) {
	const sequence = Atomics.load(control, SEQUENCE_INDEX);
	self.postMessage({ buffer: true });
	while (true) {
		const result = Atomics.wait(control, SEQUENCE_INDEX, sequence, 100);
		if (result === 'not-equal') return readBufferedStdin(control);
	}
}

function createStdinReader(buffer, initialStdin, log, channel) {
	let bytes = textEncoder.encode(typeof initialStdin === 'string' ? initialStdin : '');
	let offset = 0;
	const control = buffer ? new Int32Array(buffer) : null;
	let eof = typeof initialStdin === 'string' || !control;

	function available() {
		while (offset === bytes.length && !eof) {
			currentRun?.terminal.flushPrompt();
			let chunk;
			if (channel) {
				self.postMessage({ buffer: true });
				for (;;) {
					const request = new XMLHttpRequest();
					request.open('POST', channel, false);
					request.send();
					if (request.getResponseHeader('X-Wasm-Idle-IO') !== '1') throw new Error('Octave input channel unavailable');
					if (request.status === 204) continue;
					if (request.status !== 200 && request.status !== 410) throw new Error('Octave input read failed');
					chunk = request.status === 410 ? null : JSON.parse(request.responseText);
					break;
				}
			} else {
				chunk = waitForBufferedStdin(control);
			}
			if (log) {
				console.log(
					chunk == null
						? '[wasm-idle:octave-stdin] read(bytes=0, eof=true)'
						: `[wasm-idle:octave-stdin] read(bytes=${textEncoder.encode(chunk).byteLength}, text=${JSON.stringify(chunk)})`
				);
			}
			eof = chunk == null;
			bytes = textEncoder.encode(chunk ?? '');
			offset = 0;
		}
		return bytes.length - offset;
	}

	return {
		byte() {
			return available() ? bytes[offset++] : null;
		},
		read(stream, target, start, length) {
			if (!length) return 0;
			const count = Math.min(length, available());
			target.set(bytes.subarray(offset, offset + count), start);
			offset += count;
			if (count) stream.node.atime = Date.now();
			return count;
		}
	};
}

function outputLine(text) {
	if (currentRun?.diagnose) return;
	self.postMessage({ output: `${String(text)}\n` });
}

function terminalWriter() {
	const decoders = {
		stdout: new TextDecoder('utf-8', { ignoreBOM: true }),
		stderr: new TextDecoder('utf-8', { ignoreBOM: true })
	};
	const bytes = new Uint8Array(4096);
	const teardownLine = 'fatal error: octave interpreter context missing\n';
	let channel = 'stdout';
	let length = 0;
	let pending = '';

	function emit(output) {
		if (!output) return;
		if (channel === 'stderr') {
			const diagnostic = output.match(/^error: (?:parse|syntax) error near line [^\n]+/m);
			if (diagnostic) currentRun.parseDiagnostic = diagnostic[0];
		}
		if (!currentRun?.diagnose) self.postMessage({ output });
	}

	function flush(end = false) {
		const output = pending + decoders[channel].decode(bytes.subarray(0, length), { stream: !end });
		length = 0;
		pending = '';
		if (channel === 'stderr') {
			// This build appends its teardown diagnostic to fd 2 even when the
			// last program write has no newline. Keep only a possible suffix.
			for (let n = Math.min(teardownLine.length, output.length); n > 0; n--) {
				if (!output.endsWith(teardownLine.slice(0, n))) continue;
				pending = output.slice(-n);
				break;
			}
		}
		emit(output.slice(0, output.length - pending.length));
	}

	function flushPrompt() {
		flush();
		emit(pending);
		pending = '';
	}

	return {
		flushPrompt,
		write(stream, value) {
			if (stream !== channel) {
				flushPrompt();
				channel = stream;
			}
			if (value == null) return flush();
			bytes[length++] = value;
			if (value === 10 || length === bytes.length) flush();
		},
		finish() {
			flush(true);
			if (pending !== teardownLine) emit(pending);
			for (const decoder of Object.values(decoders)) emit(decoder.decode());
		}
	};
}

function isKnownOctaveShutdownError(value) {
	const text = String(value?.stack || value?.message || value || '');
	return (
		text.includes('fatal error: octave interpreter context missing') ||
		text.includes('memory access out of bounds') ||
		text.includes('Program terminated with exit(0)')
	);
}

function finishSuccess() {
	if (!currentRun || currentRun.sent) return;
	if (currentRun.errorFile && fileExists(self.FS, currentRun.errorFile) && !fileExists(self.FS, currentRun.statusFile)) {
		const detail = self.FS.readFile(currentRun.errorFile, { encoding: 'utf8' });
		finishError(new Error(detail === 'Octave execution failed' ? currentRun.parseDiagnostic || detail : detail));
		return;
	}
	if (currentRun.statusFile && fileExists(self.FS, currentRun.statusFile)) {
		const status = Number(self.FS.readFile(currentRun.statusFile, { encoding: 'utf8' }));
		if (status !== 0) {
			finishError(new Error(`Octave exited with status ${status}.`));
			return;
		}
	}
	currentRun.terminal.finish();
	currentRun.sent = true;
	postProgress(100);
	self.postMessage({ results: true });
}

function finishError(error) {
	if (!currentRun || currentRun.sent) return;
	currentRun.terminal.finish();
	currentRun.sent = true;
	const fallbackMessage = error?.message || String(error || 'Octave execution failed');
	self.postMessage({ error: currentRun.userError || fallbackMessage });
}

async function loadManifest(manifestUrl) {
	const response = await fetch(manifestUrl, { cache: 'no-store' });
	if (!response.ok) {
		throw new Error(
			`failed to load Octave runtime manifest from ${manifestUrl}: ${response.status}`
		);
	}
	return await response.json();
}

self.onerror = function (_message, _source, _lineno, _colno, error) {
	if (!currentRun) return false;
	if (currentRun.sent && isKnownOctaveShutdownError(error)) return true;
	if (currentRun.hadExecutionError) {
		finishError(error);
		return true;
	}
	return false;
};

self.onunhandledrejection = function (event) {
	if (!currentRun) return;
	if (currentRun.sent && isKnownOctaveShutdownError(event.reason)) {
		event.preventDefault();
		return;
	}
	if (currentRun.hadExecutionError || isKnownOctaveShutdownError(event.reason)) {
		event.preventDefault();
		if (currentRun.hadExecutionError) finishError(event.reason);
		else finishSuccess();
	}
};

self.onmessage = async (event) => {
	const {
		baseUrl,
		manifestUrl,
		buffer,
		code,
		args = [],
		stdin,
		activePath = 'main.m',
		workspaceFiles = [],
		diagnose = false,
		log
	} = event.data || {};

	currentRun = {
		terminal: terminalWriter(),
		hadExecutionError: false,
		diagnose: !!diagnose,
		sent: false,
		userError: ''
	};

	const runDirectory = '/tmp/wasm-idle-octave-' + crypto.randomUUID();
	const entry = normalizePath(activePath) || 'main.m';
	const driver = runDirectory + '/' + basename(entry);
	const statusFile = runDirectory + '/exit-status';
	const errorFile = runDirectory + '/uncaught-error';
	const quote = (text) => "'" + text.replaceAll("'", "''") + "'";
	try {
		postProgress(2);
		const manifest = await loadManifest(manifestUrl);
		const runtimeBaseUrl = new URL('./', baseUrl || manifestUrl).href;
		const entryScript = manifest.entryScript || 'bin/octave-cli-10.3.0';
		const assetVersion = manifest.fingerprint || manifest.version || '';
		const files = Array.isArray(manifest.files) ? manifest.files : [];
		const filePaths = files
			.map((file) => (typeof file === 'string' ? file : file.path))
			.filter(Boolean);
		postProgress(8);

		const input = createStdinReader(buffer, stdin, log, event.data.stdinChannel);
		self.Module = {
			arguments: [
				'--no-gui',
				'--quiet',
				'--no-init-file',
				'--',
				driver,
				...args
			],
			thisProgram: '/bin/octave-cli-10.3.0',
			locateFile(fileName) {
				const match = filePaths.find((filePath) => basename(filePath) === fileName);
				return assetUrl(runtimeBaseUrl, assetVersion, match || `bin/${fileName}`);
			},
			stdout: (byte) => currentRun.terminal.write('stdout', byte),
			stderr: (byte) => currentRun.terminal.write('stderr', byte),
			print: outputLine,
			printErr(text) {
				const message = String(text);
				if (isKnownOctaveShutdownError(message)) return;
				outputLine(message);
			},
			stdin: input.byte,
			onRuntimeInitialized() {
				// Emscripten’s default byte callback waits for a full libc buffer. A terminal
				// read returns the available bytes so the guest can act after one line.
				self.FS.getStream(0).stream_ops.read = input.read;
				postMessage({
					progress: {
						kind: 'ready',
						state: 'running',
						reason: 'started',
						label: 'Octave program started'
					}
				});
			},
			preRun: [
				() => {
					const FS = self.FS;
					if (Array.isArray(self.arguments_) && Array.isArray(self.Module?.arguments)) {
						self.arguments_.splice(0, self.arguments_.length, ...self.Module.arguments);
					}
					for (const filePath of filePaths)
						createLazyFile(FS, runtimeBaseUrl, assetVersion, filePath);
					mkdirp(FS, '/workspace');
					for (const file of workspaceFiles) {
						const normalized = normalizePath(file.path);
						if (!normalized) continue;
						writeFile(FS, `/workspace/${normalized}`, file.content || '');
					}
					const normalizedActivePath = normalizePath(activePath) || 'main.m';
					writeFile(FS, `/workspace/${normalizedActivePath}`, code || '');
					// This packaged Octave aborts during final teardown, before its
					// C exit status reaches Emscripten. Record explicit guest exits
					// before invoking Octave's real termination primitive.
					const helperDirectory = runDirectory + '/functions';
					// Octave's interactive readline and its file stream use different
					// lookahead buffers for fd 0. Buffered jobs must consume one cursor.
					if (typeof stdin === 'string') {
						writeFile(FS, helperDirectory + '/input.m', `function value = input(prompt, mode)
  if (nargin < 1 || nargin > 2 || ! ischar(prompt))
    error("usage: input (prompt [, s])");
  endif
  if (nargin == 2 && ! strcmp(mode, 's'))
    error("input: second argument must be 's'");
  endif
  fputs(stdout, prompt);
  fflush(stdout);
  line = fgetl(stdin);
  if (! ischar(line))
    error("input: reading user-input failed!");
  elseif (nargin == 2)
    value = line;
  elseif (isempty(line) || all(isspace(line)))
    value = [];
  else
    value = evalin('caller', line);
  endif
endfunction
`);
					}
					for (const name of ['exit', 'quit']) {
						writeFile(FS, helperDirectory + '/' + name + '.m', `function ${name}(varargin)
  value = 0;
  if (!isempty(varargin) && isnumeric(varargin{1}) && isscalar(varargin{1}))
    value = fix(varargin{1});
  endif
  fid = fopen(${quote(statusFile)}, 'w');
  fprintf(fid, '%d', value);
  fclose(fid);
  try
    builtin('${name}', varargin{:});
  catch err
    unlink(${quote(statusFile)});
    rethrow(err);
  end_try_catch
  unlink(${quote(statusFile)});
endfunction
`);
					}
					writeFile(FS, driver, `state = warning('query', 'Octave:shadowed-function');
warning('off', 'Octave:shadowed-function');
addpath(${quote(helperDirectory)});
warning(state.state, 'Octave:shadowed-function');
clear state;
try
  source(${quote('/workspace/' + entry)});
  unlink(${quote(errorFile)});
catch err
  __wasm_idle_error_file__ = fopen(${quote(errorFile)}, 'w');
  fputs(__wasm_idle_error_file__, err.message);
  fclose(__wasm_idle_error_file__);
  rethrow(err);
end_try_catch
`);
					currentRun.statusFile = statusFile;
					currentRun.errorFile = errorFile;
					writeFile(FS, errorFile, 'Octave execution failed');
					FS.chdir('/workspace');
					postProgress(20);
				}
			],
			postRun: [finishSuccess],
			monitorRunDependencies(left) {
				postProgress(left > 0 ? 30 : 70);
			}
		};

		if (log) {
			console.log(
				`[wasm-idle:octave-worker] run start bytes=${String(code || '').length} activePath=${activePath}`
			);
		}
		importScripts(assetUrl(runtimeBaseUrl, assetVersion, entryScript));
	} catch (error) {
		if (log) {
			console.error('[wasm-idle:octave-worker] failed', error);
		}
		if (currentRun?.hadExecutionError) finishError(error);
		else if (isKnownOctaveShutdownError(error)) finishSuccess();
		else finishError(error);
	}
};
