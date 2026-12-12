interface StdioRuntime {
	setStdin(
		options: { read: (buffer: Uint8Array) => number; isatty: boolean } | { error: true }
	): void;
	setStdout(options: { write: (bytes: Uint8Array) => number }): void;
	setStderr(options: { write: (bytes: Uint8Array) => number }): void;
}

interface StdioOptions {
	initialInput?: string;
	readInput: () => string | null;
	emit: (output: string, stream: 'stdout' | 'stderr') => void;
	/** Deliver stdout and stderr in separate batches, each emitted with its stream name. */
	separateStreams?: boolean;
	maxChars?: number;
	maxDelayMs?: number;
	now?: () => number;
}

/** Bound host-message size; also check elapsed time during synchronous Wasm execution. */
export function createPythonStdio(runtime: StdioRuntime, options: StdioOptions) {
	const maxChars = options.maxChars ?? 16384;
	const maxDelayMs = options.maxDelayMs ?? 16;
	if (
		!Number.isSafeInteger(maxChars) ||
		maxChars < 2 ||
		!Number.isFinite(maxDelayMs) ||
		maxDelayMs < 0
	) {
		throw new RangeError('Invalid Python output batch limits');
	}
	const now = options.now ?? (() => performance.now());
	const decoders = [
		new TextDecoder('utf-8', { ignoreBOM: true }),
		new TextDecoder('utf-8', { ignoreBOM: true })
	];
	const encoder = new TextEncoder();
	const parts: string[] = [];
	let chars = 0;
	let hasEmitted = false;
	let lastFlush = now();
	let timer: ReturnType<typeof setTimeout> | undefined;
	let closed = false;
	let batch = true;
	const separateStreams = options.separateStreams === true;
	let batchStream = 0;
	let initialInput = options.initialInput;
	const hasInitialInput = typeof initialInput === 'string';
	let inputEnded = false;
	let inputBytes = new Uint8Array(0);
	let inputOffset = 0;

	function flush() {
		if (timer !== undefined) clearTimeout(timer);
		timer = undefined;
		lastFlush = now();
		if (!chars) return;
		const output = parts.join('');
		parts.length = 0;
		chars = 0;
		hasEmitted = true;
		options.emit(output, batchStream === 1 ? 'stderr' : 'stdout');
	}

	function append(text: string) {
		let offset = 0;
		while (offset < text.length) {
			let take = Math.min(maxChars - chars, text.length - offset);
			const last = text.charCodeAt(offset + take - 1);
			const next = text.charCodeAt(offset + take);
			if (last >= 0xd800 && last <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) take--;
			if (!take) {
				flush();
				continue;
			}
			parts.push(text.slice(offset, offset + take));
			chars += take;
			offset += take;
			if (chars === maxChars || parts.length >= 256) flush();
		}
		if (!chars) return;
		// A synchronous Wasm loop prevents timers from running after its first write.
		// Publish that first output immediately; retain batching for later writes.
		if (!hasEmitted || !batch || now() - lastFlush >= maxDelayMs) flush();
		else if (timer === undefined) timer = setTimeout(flush, maxDelayMs);
	}

	// A batch holds one stream in this mode, so a stream change publishes the previous text first.
	function selectStream(stream: number) {
		if (!separateStreams || stream === batchStream) return;
		if (chars) flush();
		batchStream = stream;
	}

	function write(stream: number, bytes: Uint8Array) {
		if (closed) return bytes.length;
		selectStream(stream);
		// Avoid decoding an unbounded single write into one temporary JS string.
		for (let offset = 0; offset < bytes.length; offset += 16384) {
			append(
				decoders[stream].decode(bytes.subarray(offset, offset + 16384), { stream: true })
			);
		}
		return bytes.length;
	}

	function readInput() {
		flush(); // The prompt must reach the host before a blocking stdin request.
		if (inputEnded) return null;
		let value: string | null;
		if (hasInitialInput) {
			value = initialInput ?? null;
			initialInput = undefined;
		} else value = options.readInput();
		if (value === null) inputEnded = true;
		return value;
	}

	runtime.setStdin({
		read: (buffer) => {
			if (!buffer.length) return 0;
			while (inputOffset === inputBytes.length) {
				const value = readInput();
				if (value === null) return 0;
				inputBytes = encoder.encode(value);
				inputOffset = 0;
			}
			// Return the available chunk as a short read. Pyodide's character-based
			// stdin adapter otherwise requests another line to fill the whole read,
			// blocking native input() even after an interactive newline arrives.
			const length = Math.min(buffer.length, inputBytes.length - inputOffset);
			buffer.set(inputBytes.subarray(inputOffset, inputOffset + length));
			inputOffset += length;
			return length;
		},
		isatty: false
	});
	runtime.setStdout({ write: (bytes) => write(0, bytes) });
	runtime.setStderr({ write: (bytes) => write(1, bytes) });

	return {
		flush,
		prompt(output = '') {
			selectStream(0);
			append(output);
			return readInput();
		},
		disableBatching() {
			batch = false;
			flush();
		},
		close() {
			if (closed) return;
			try {
				for (const stream of [0, 1]) {
					const rest = decoders[stream].decode();
					if (rest) selectStream(stream);
					append(rest);
				}
				flush();
			} finally {
				closed = true;
				if (timer !== undefined) clearTimeout(timer);
				timer = undefined;
				runtime.setStdin({ error: true });
				runtime.setStdout({ write: (bytes) => bytes.length });
				runtime.setStderr({ write: (bytes) => bytes.length });
			}
		}
	};
}

/** Keep native print/input and stream identity, while observing explicit flush boundaries. */
export const PYTHON_FLUSH_HOOK_FACTORY = String.raw`
def __wasm_idle_make_flush_installer():
    import builtins
    import sys
    original_input, original_print = builtins.input, builtins.print
    original_open = builtins.open
    stdin, stdout, stderr = sys.stdin, sys.stdout, sys.stderr
    output_configurations = [
        {name: getattr(stream, name) for name in
         ("encoding", "errors", "line_buffering", "write_through") if hasattr(stream, name)}
        for stream in (stdout, stderr)
    ]

    def recover_output(stream, descriptor, configuration):
        # Native stdio descriptors belong to the runtime. A closed Python wrapper
        # can be replaced without closing or replacing the underlying descriptor.
        if stream.closed:
            stream = original_open(descriptor, "w", buffering=1, closefd=False,
                                   encoding=configuration.get("encoding", "utf-8"),
                                   errors=configuration.get("errors", "strict"))
        reconfigure = getattr(stream, "reconfigure", None)
        if reconfigure is not None:
            # Native runtime text streams start with the platform newline policy.
            reconfigure(newline=None, **configuration)
        return stream

    def install(drain, request_input=None):
        builtins.input, builtins.print = original_input, original_print
        # setStdin changes the device callback, but Python's buffered reader can
        # still contain bytes from the previous run. Give each run its own reader.
        if request_input is None:
            run_stdin = original_open(0, "r", encoding=stdin.encoding, errors=stdin.errors, closefd=False)
        else:
            import io
            from pyodide.ffi import run_sync

            class MessageInput(io.RawIOBase):
                name = "<stdin>"
                mode = "rb"

                def __init__(self):
                    self.pending = memoryview(b"")
                    self.eof = False

                def readable(self):
                    return True

                def fileno(self):
                    return 0

                def readinto(self, dest):
                    if not len(dest):
                        return 0
                    if not self.pending and not self.eof:
                        drain()
                        chunk = run_sync(request_input())
                        self.pending = memoryview(chunk.encode("utf-8"))
                        self.eof = not self.pending
                    n = min(len(dest), len(self.pending))
                    dest[:n] = self.pending[:n]
                    self.pending = self.pending[n:]
                    return n

            run_stdin = io.TextIOWrapper(io.BufferedReader(MessageInput()), encoding=stdin.encoding,
                                         errors=stdin.errors)
        sys.stdin, sys.stdout, sys.stderr = run_stdin, stdout, stderr
        patches = []
        writing = [0]
        restored = [False]

        def patch(stream, name, replacement):
            namespace = vars(stream)
            patches.append((stream, name, name in namespace, namespace.get(name)))
            setattr(stream, name, replacement)

        def undo():
            nonlocal stdout, stderr
            for stream, name, existed, value in reversed(patches):
                if existed:
                    setattr(stream, name, value)
                else:
                    try:
                        delattr(stream, name)
                    except AttributeError:
                        pass
            try:
                run_stdin.close()
            finally:
                try:
                    previous_stdout, previous_stderr = stdout, stderr
                    stdout = recover_output(stdout, 1, output_configurations[0])
                    stderr = recover_output(stderr, 2, output_configurations[1])
                    if sys.__stdout__ is previous_stdout:
                        sys.__stdout__ = stdout
                    if sys.__stderr__ is previous_stderr:
                        sys.__stderr__ = stderr
                finally:
                    sys.stdin, sys.stdout, sys.stderr = stdin, stdout, stderr
                    builtins.input, builtins.print = original_input, original_print

        def guarded_write(original):
            def write(*args, **kwargs):
                writing[0] += 1
                try:
                    return original(*args, **kwargs)
                finally:
                    writing[0] -= 1
            return write

        def observed_flush(original):
            def flush():
                try:
                    return original()
                finally:
                    # TextIO's implicit line-buffer flush is not an explicit user flush.
                    if writing[0] == 0:
                        drain()
            return flush

        try:
            if request_input is not None:
                # Python-level descriptor reads share the raw device's unread chunk.
                # Buffering semantics match mixing os.read and a buffered stdin.
                import os
                import operator
                native_read = os.read
                original_fd = os.fstat(0)
                device = run_stdin.buffer.raw
                def read(fd, count, /):
                    if operator.index(fd) != 0:
                        return native_read(fd, count)
                    current = os.fstat(0)
                    if (current.st_dev, current.st_ino) != (original_fd.st_dev, original_fd.st_ino):
                        return native_read(fd, count)
                    count = operator.index(count)
                    if count < 0:
                        return native_read(fd, count)
                    return device.read(min(count, 65536))
                patch(os, "read", read)
            seen = set()
            for stream in (stdout, stderr):
                patch(stream, "write", guarded_write(stream.write))
                patch(stream, "writelines", guarded_write(stream.writelines))
                current = stream
                while current is not None and id(current) not in seen:
                    seen.add(id(current))
                    patch(current, "flush", observed_flush(current.flush))
                    current = getattr(current, "buffer", getattr(current, "raw", None))
        except BaseException:
            undo()
            raise

        def restore():
            if restored[0]:
                return
            restored[0] = True
            try:
                try:
                    if not stdout.closed:
                        stdout.flush()
                finally:
                    if not stderr.closed:
                        stderr.flush()
            finally:
                undo()
        return restore
    return install

__wasm_idle_flush_installer = __wasm_idle_make_flush_installer()
del __wasm_idle_make_flush_installer
__wasm_idle_flush_installer
`;
