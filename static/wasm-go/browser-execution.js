import { createWasiClockPoll, wasiStringImports } from './vendor/wasi-host.js';
import { Directory, Fd, Inode, PreopenDirectory, WASI, WASIProcExit, wasi } from './vendor/browser_wasi_shim/index.js';
import { resolveVersionedAssetUrl } from './asset-url.js';
import { fetchRuntimeAssetBytes } from './runtime-asset.js';
import { loadRuntimeManifest, normalizeRuntimeManifest, resolveTargetManifest } from './runtime-manifest.js';
import { CaptureFd, toStandaloneBytes, writeGuestFile } from './wasi-guest.js';
import { assertGoInstanceMemoryLimit, capGoWasmMemory } from './wasm-memory.js';
export const supportsGoMessageStdin = true;
const DEFAULT_RUNTIME_MANIFEST_URL = new URL('./runtime/runtime-manifest.v1.json', import.meta.url);
const DEFAULT_RUNTIME_BASE_URL = new URL('./runtime/', import.meta.url);
const DEFAULT_MAX_WASM_MEMORY_BYTES = 512 * 1024 * 1024;
const DEFAULT_RUN_TIMEOUT_MS = 30_000;
function throwIfAborted(signal) {
    if (signal?.aborted) {
        throw signal.reason ?? new DOMException('Go execution aborted', 'AbortError');
    }
}
function positiveLimit(value, fallback, label) {
    const resolved = value ?? fallback;
    if (!Number.isSafeInteger(resolved) || resolved <= 0) {
        throw new Error(`${label} must be a positive safe integer`);
    }
    return resolved;
}
function runWithDeadline(operation, timeoutMs, signal) {
    return new Promise((resolve, reject) => {
        let settled = false;
        const finish = (callback) => {
            if (settled)
                return;
            settled = true;
            clearTimeout(timer);
            signal?.removeEventListener('abort', abort);
            callback();
        };
        const abort = () => finish(() => reject(signal?.reason ?? new DOMException('Go execution aborted', 'AbortError')));
        const timer = setTimeout(() => finish(() => reject(new DOMException(`Go execution timed out after ${timeoutMs} ms`, 'TimeoutError'))), timeoutMs);
        signal?.addEventListener('abort', abort, { once: true });
        if (signal?.aborted)
            abort();
        operation.then((value) => finish(() => resolve(value)), (error) => finish(() => reject(error)));
    });
}
function createRuntimeFetch() {
    return (async (input, init) => {
        const url = new URL(input.toString());
        if (url.protocol !== 'file:') {
            return fetch(url, init);
        }
        if (init?.signal?.aborted)
            throw init.signal.reason;
        const [{ readFile }, { fileURLToPath }] = await Promise.all([
            import('node:fs/promises'),
            import('node:url')
        ]);
        try {
            return new Response(await readFile(fileURLToPath(url)));
        }
        catch (error) {
            const code = error && typeof error === 'object' && 'code' in error
                ? error.code
                : '';
            return new Response(null, {
                status: code === 'ENOENT' ? 404 : 500
            });
        }
    });
}
class BufferedExecutionInput {
    readInput;
    bytes = new Uint8Array(0);
    offset = 0;
    eof = false;
    constructor(readInput) {
        this.readInput = readInput;
    }
    accept(chunk) {
        if (chunk === null)
            this.eof = true;
        else {
            if (typeof chunk !== 'string' &&
                !(chunk instanceof Uint8Array) &&
                !(chunk instanceof ArrayBuffer))
                throw new TypeError('Invalid Go stdin chunk');
            this.bytes = toStandaloneBytes(chunk);
            this.offset = 0;
        }
    }
    ready() {
        while (!this.eof && this.offset === this.bytes.length) {
            const chunk = this.readInput ? this.readInput() : null;
            if (chunk != null && typeof chunk === 'object' && 'then' in chunk)
                return Promise.resolve(chunk).then((value) => {
                    this.accept(value);
                    return this.ready();
                });
            this.accept(chunk);
        }
    }
    take(size) {
        const bytes = this.bytes.subarray(this.offset, this.offset + size);
        this.offset += bytes.length;
        return bytes;
    }
    read(size) {
        const ready = size ? this.ready() : undefined;
        return ready ? ready.then(() => this.take(size)) : this.take(size);
    }
}
class StdinFd extends Fd {
    ino = Inode.issue_ino();
    source;
    preparedRead = false;
    constructor(source) {
        super();
        this.source = source;
    }
    fd_filestat_get() {
        return {
            ret: wasi.ERRNO_SUCCESS,
            filestat: new wasi.Filestat(this.ino, wasi.FILETYPE_CHARACTER_DEVICE, 0n)
        };
    }
    fd_fdstat_get() {
        const fdstat = new wasi.Fdstat(wasi.FILETYPE_CHARACTER_DEVICE, 0);
        fdstat.fs_rights_base = BigInt(wasi.RIGHTS_FD_READ);
        return {
            ret: wasi.ERRNO_SUCCESS,
            fdstat
        };
    }
    fd_read(size) {
        const data = this.preparedRead ? this.source.take(size) : this.source.read(size);
        if (data instanceof Promise) {
            void data.catch(() => { });
            throw new Error('Asynchronous Go WASI stdin requires WebAssembly JSPI.');
        }
        return { ret: wasi.ERRNO_SUCCESS, data };
    }
}
export function createBrowserWasiHost(options = {}) {
    const rootDirectory = new Directory(new Map());
    for (const file of options.files || []) {
        writeGuestFile(rootDirectory, file.path, file.contents);
    }
    const stdin = new BufferedExecutionInput(options.stdin);
    const stdout = new CaptureFd(options.stdout);
    const stderr = new CaptureFd(options.stderr);
    const env = new Map([['PWD', '/']]);
    for (const [key, value] of Object.entries(options.env || {})) {
        env.set(key, value);
    }
    return {
        args: ['main.wasm', ...(options.args || [])],
        envEntries: Array.from(env.entries()).map(([key, value]) => `${key}=${value}`),
        rootDirectory,
        stdout,
        stderr,
        fds: [
            new StdinFd(stdin),
            stdout,
            stderr,
            new PreopenDirectory('/tmp', new Map()),
            new PreopenDirectory('/', rootDirectory.contents)
        ]
    };
}
export async function executeBrowserGoArtifact(artifact, options = {}) {
    throwIfAborted(options.signal);
    const maxWasmMemoryBytes = positiveLimit(options.maxWasmMemoryBytes, DEFAULT_MAX_WASM_MEMORY_BYTES, 'maxWasmMemoryBytes');
    const runTimeoutMs = positiveLimit(options.runTimeoutMs, DEFAULT_RUN_TIMEOUT_MS, 'runTimeoutMs');
    if (artifact.target === 'js/wasm' && artifact.format === 'js-wasm') {
        const fetchImpl = options.fetchImpl || createRuntimeFetch();
        const runtimeManifestUrl = options.runtimeManifestUrl || DEFAULT_RUNTIME_MANIFEST_URL;
        const derivedRuntimeBaseUrl = new URL('./', runtimeManifestUrl.toString());
        derivedRuntimeBaseUrl.search = new URL(runtimeManifestUrl.toString()).search;
        const runtimeBaseUrl = options.runtimeBaseUrl || derivedRuntimeBaseUrl;
        const stdin = new BufferedExecutionInput(options.stdin);
        const manifest = options.manifest
            ? normalizeRuntimeManifest(options.manifest)
            : await loadRuntimeManifest(runtimeManifestUrl, fetchImpl, undefined, options);
        const target = resolveTargetManifest(manifest, artifact.target);
        if (target.execution.kind !== 'js-wasm-exec' || !target.execution.wasmExecJs) {
            throw new Error(`wasm-go target ${artifact.target} is not configured for wasm_exec.js execution.`);
        }
        const wasmExecSource = new TextDecoder().decode(toStandaloneBytes(await fetchRuntimeAssetBytes(resolveVersionedAssetUrl(runtimeBaseUrl, target.execution.wasmExecJs), 'wasm_exec.js', fetchImpl, true, undefined, options)));
        const out = new CaptureFd(options.stdout);
        const err = new CaptureFd(options.stderr);
        const previousGo = globalThis.Go;
        const previousFs = globalThis.fs;
        const enosys = () => {
            const error = new Error('not implemented');
            error.code = 'ENOSYS';
            return error;
        };
        let retired = false;
        const fsShim = {
            ...(previousFs && typeof previousFs === 'object'
                ? previousFs
                : {}),
            constants: previousFs &&
                typeof previousFs === 'object' &&
                'constants' in previousFs &&
                previousFs.constants
                ? previousFs.constants
                : {
                    O_WRONLY: -1,
                    O_RDWR: -1,
                    O_CREAT: -1,
                    O_TRUNC: -1,
                    O_APPEND: -1,
                    O_EXCL: -1,
                    O_DIRECTORY: -1
                },
            writeSync(fd, buf) {
                (fd === 2 ? err : out).fd_write(buf);
                return buf.length;
            },
            write(fd, buf, offset, length, position, callback) {
                if (offset !== 0 || position !== null) {
                    callback(new Error('unsupported fs.write signature'));
                    return;
                }
                callback(null, this.writeSync(fd, buf.subarray(0, length)));
            },
            chmod(_path, _mode, callback) {
                callback(enosys());
            },
            chown(_path, _uid, _gid, callback) {
                callback(enosys());
            },
            close(_fd, callback) {
                callback(enosys());
            },
            fchmod(_fd, _mode, callback) {
                callback(enosys());
            },
            fchown(_fd, _uid, _gid, callback) {
                callback(enosys());
            },
            fstat(_fd, callback) {
                callback(enosys());
            },
            fsync(_fd, callback) {
                callback(null);
            },
            ftruncate(_fd, _length, callback) {
                callback(enosys());
            },
            lchown(_path, _uid, _gid, callback) {
                callback(enosys());
            },
            link(_path, _link, callback) {
                callback(enosys());
            },
            lstat(_path, callback) {
                callback(enosys());
            },
            mkdir(_path, _perm, callback) {
                callback(enosys());
            },
            open(_path, _flags, _mode, callback) {
                callback(enosys());
            },
            read(fd, buffer, offset, length, position, callback) {
                if (fd !== 0) {
                    callback(enosys());
                    return;
                }
                if (position !== null ||
                    offset < 0 ||
                    length < 0 ||
                    offset > buffer.length ||
                    offset + length > buffer.length) {
                    callback(new Error('unsupported fs.read signature'));
                    return;
                }
                const copy = (bytes) => {
                    if (retired)
                        return;
                    buffer.set(bytes, offset);
                    callback(null, bytes.byteLength);
                };
                const bytes = stdin.read(length);
                if (bytes instanceof Promise)
                    void bytes.then(copy, (error) => {
                        if (!retired)
                            callback(error instanceof Error ? error : new Error(String(error)));
                    });
                else
                    copy(bytes);
            },
            readdir(_path, callback) {
                callback(enosys());
            },
            readlink(_path, callback) {
                callback(enosys());
            },
            rename(_from, _to, callback) {
                callback(enosys());
            },
            rmdir(_path, callback) {
                callback(enosys());
            },
            stat(_path, callback) {
                callback(enosys());
            },
            symlink(_path, _link, callback) {
                callback(enosys());
            },
            truncate(_path, _length, callback) {
                callback(enosys());
            },
            unlink(_path, callback) {
                callback(enosys());
            },
            utimes(_path, _atime, _mtime, callback) {
                callback(enosys());
            }
        };
        let exitCode = 0;
        try {
            globalThis.fs = fsShim;
            delete globalThis.Go;
            Function(wasmExecSource)();
            const GoRuntime = globalThis.Go;
            if (typeof GoRuntime !== 'function') {
                throw new Error('wasm_exec.js did not register a Go runtime constructor');
            }
            const go = new GoRuntime();
            go.argv = ['main.wasm', ...(options.args || [])];
            go.env = { ...(options.env || {}) };
            go.exit = (code) => {
                exitCode = code;
            };
            throwIfAborted(options.signal);
            const instantiated = (await WebAssembly.instantiate(capGoWasmMemory(artifact.bytes instanceof Uint8Array
                ? artifact.bytes
                : new Uint8Array(artifact.bytes), maxWasmMemoryBytes, 'Go program'), go.importObject));
            const instance = ('instance' in instantiated ? instantiated.instance : instantiated);
            assertGoInstanceMemoryLimit(instance, maxWasmMemoryBytes, 'Go program');
            await runWithDeadline(go.run(instance), runTimeoutMs, options.signal);
            assertGoInstanceMemoryLimit(instance, maxWasmMemoryBytes, 'Go program');
        }
        finally {
            retired = true;
            if (previousGo === undefined) {
                delete globalThis.Go;
            }
            else {
                globalThis.Go = previousGo;
            }
            if (previousFs === undefined) {
                delete globalThis.fs;
            }
            else {
                globalThis.fs = previousFs;
            }
        }
        return {
            exitCode,
            stdout: out.getText(),
            stderr: err.getText()
        };
    }
    if ((artifact.target !== 'wasip1/wasm' &&
        artifact.target !== 'wasip2/wasm' &&
        artifact.target !== 'wasip3/wasm') ||
        artifact.format !== 'wasi-core-wasm') {
        throw new Error('wasm-go currently executes only wasi core-wasm or js/wasm artifacts in-process.');
    }
    const host = createBrowserWasiHost(options);
    const wasiInstance = new WASI(host.args, host.envEntries, host.fds, { debug: false });
    const bytes = artifact.bytes instanceof Uint8Array
        ? new Uint8Array(artifact.bytes)
        : new Uint8Array(artifact.bytes);
    throwIfAborted(options.signal);
    const cappedBytes = capGoWasmMemory(bytes, maxWasmMemoryBytes, 'Go program');
    const module = await WebAssembly.compile(cappedBytes.slice().buffer);
    const wasm = WebAssembly;
    const stdin = host.fds[0];
    const memory = () => wasiInstance.inst.exports.memory.buffer;
    Object.assign(wasiInstance.wasiImport, wasiStringImports(memory, wasiInstance.args, wasiInstance.env));
    const imports = { ...wasiInstance.wasiImport };
    const useJspi = (!!options.stdin ||
        WebAssembly.Module.imports(module).some((entry) => entry.name === 'poll_oneoff')) &&
        typeof wasm.Suspending === 'function' &&
        typeof wasm.promising === 'function';
    let retired = false;
    if (useJspi) {
        imports.poll_oneoff = new wasm.Suspending(createWasiClockPoll(memory, wasiInstance.wasiImport.poll_oneoff, options.signal));
        stdin.preparedRead = true;
        imports.fd_read = new wasm.Suspending((fd, iovs, count, nread) => {
            const read = () => {
                if (retired)
                    throw new Error('Go execution has ended');
                return wasiInstance.wasiImport.fd_read(fd, iovs, count, nread);
            };
            if (wasiInstance.fds[fd] !== stdin)
                return read();
            const view = new DataView(wasiInstance.inst.exports.memory.buffer);
            for (let i = 0; i < count >>> 0; i++) {
                if (view.getUint32((iovs >>> 0) + i * 8 + 4, true)) {
                    const ready = stdin.source.ready();
                    return ready ? ready.then(read) : read();
                }
            }
            return read();
        });
    }
    const instance = await WebAssembly.instantiate(module, { wasi_snapshot_preview1: imports });
    assertGoInstanceMemoryLimit(instance, maxWasmMemoryBytes, 'Go program');
    throwIfAborted(options.signal);
    const guest = instance;
    let exitCode = 0;
    if (useJspi) {
        wasiInstance.inst = guest;
        try {
            await runWithDeadline(wasm.promising(guest.exports._start)(), runTimeoutMs, options.signal);
        }
        catch (error) {
            if (!(error instanceof WASIProcExit))
                throw error;
            exitCode = error.code;
        }
        finally {
            retired = true;
        }
    }
    else
        exitCode = wasiInstance.start(guest);
    assertGoInstanceMemoryLimit(instance, maxWasmMemoryBytes, 'Go program');
    throwIfAborted(options.signal);
    return {
        exitCode,
        stdout: host.stdout.getText(),
        stderr: host.stderr.getText()
    };
}
//# sourceMappingURL=browser-execution.js.map