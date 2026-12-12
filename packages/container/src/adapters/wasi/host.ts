import { type MemoryFileSystem, type OpenOptions, type FileStat, type FileTimes, FsError } from '../../fs/index.js';
import { createBatchStdio, type WasiStdio } from './stdio.js';
import { afterIo, transferChunks, type IoMethods, type IoResult } from './operations.js';

const encoder = new TextEncoder();
// In a guest path the initial UTF-8 bytes for U+FEFF are part of the filename.
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const errno: Record<string, number> = { EACCES: 2, EAGAIN: 6, EBADF: 8, EBUSY: 10, EEXIST: 20, EFAULT: 21, EFBIG: 22, EINVAL: 28, EIO: 29, EISDIR: 31, ELOOP: 32, EMFILE: 33, ENOENT: 44, ENOMEM: 48, ENOSPC: 51, ENOSYS: 52, ENOTDIR: 54, ENOTEMPTY: 55, ENOTSUP: 58, EPERM: 63, EPIPE: 64, EROFS: 69, EXDEV: 75, ENOTCAPABLE: 76 };
class WasiFault extends Error { constructor(readonly errno: number) { super(`WASI errno ${errno}`); } }
class WasiExit { constructor(readonly code: number) {} }
interface Handle { fd: number; root: string; label?: string; flags: number; rights: bigint; inherited: bigint; entries?: readonly WasiDirectoryEntry[]; }
export interface WasiPathReference { readonly directory: number; readonly path: string; readonly root: string; }
export interface WasiDirectoryEntry { readonly name: string; readonly stat: FileStat; }
/** Optional atomic path binding: a live host must resolve dirfds on its resource owner. */
export interface WasiPathBinding {
  open(reference: WasiPathReference, options: OpenOptions, follow: boolean): number;
  stat(reference: WasiPathReference, follow: boolean): FileStat;
  setTimes(reference: WasiPathReference, times: FileTimes, follow: boolean): void;
  mkdir(reference: WasiPathReference): void;
  unlink(reference: WasiPathReference): void;
  rmdir(reference: WasiPathReference): void;
  readlink(reference: WasiPathReference): string;
  symlink(target: string, reference: WasiPathReference): void;
  rename(from: WasiPathReference, to: WasiPathReference): void;
  entries(directory: number): readonly WasiDirectoryEntry[];
}
export type WasiFileSystem = Pick<MemoryFileSystem, 'open' | 'close' | 'stat' | 'lstat' | 'fstat' | 'setTimes' | 'fsetTimes' | 'getDirectoryPath' | 'read' | 'pread' | 'write' | 'pwrite' | 'seek' | 'tell' | 'ftruncate' | 'realpath' | 'readdir' | 'mkdir' | 'unlink' | 'rmdir' | 'readlink' | 'symlink' | 'rename'> & { readonly paths?: WasiPathBinding };
interface HostOptions { fs: WasiFileSystem; args: readonly string[]; env: Readonly<Record<string, string>>; cwd: string; stdin: Uint8Array; maxOutputBytes: number; stdio?: WasiStdio; }
const filetype = (type: string) => type === 'directory' ? 3 : type === 'symlink' ? 7 : type === 'character-device' ? 2 : 4;
const RIGHTS = (1n << 30n) - 1n;
const FD_READ = 2n, FD_SEEK = 4n, FD_TELL = 32n, FD_WRITE = 64n;
// Keep the requested masks for fdstat, but evaluate implications each time:
// removing SEEK must also remove its implicit TELL unless TELL is explicit.
const hasRights = (granted: bigint, requested: bigint) => {
  const effective = granted & FD_SEEK ? granted | FD_TELL : granted;
  return (effective & requested) === requested;
};

export type LiveFileSystem = IoMethods<Omit<WasiFileSystem, 'paths'>> & { paths: IoMethods<WasiPathBinding> };
export type LiveStdio = IoMethods<Pick<WasiStdio, 'read' | 'write' | 'close'>> & Pick<WasiStdio, 'capture' | 'isOpen'>;
type LiveOptions = Omit<HostOptions, 'fs' | 'stdio'> & { fs: LiveFileSystem; stdio: LiveStdio };

function localPaths(fs: WasiFileSystem): WasiPathBinding {
  const pathOptions = (reference: WasiPathReference) => ({ cwd: fs.getDirectoryPath(reference.directory), root: reference.root });
  // Batch bindings are synchronous, so resolution and mutation cannot interleave.
  // Live bindings replace the whole operation, including lookup flags and metadata.
  return fs.paths ?? {
    open(reference, flags, follow) {
      const context = pathOptions(reference);
      if (!follow) {
        try { if (fs.lstat(reference.path, context).type === 'symlink') throw new FsError('ELOOP', 'Final symlink requires follow permission'); }
        catch (error) { if (!(error instanceof FsError) || error.code !== 'ENOENT') throw error; }
      }
      return fs.open(reference.path, { ...flags, ...context });
    },
    stat: (reference, follow) => follow ? fs.stat(reference.path, pathOptions(reference)) : fs.lstat(reference.path, pathOptions(reference)),
    setTimes: (reference, times, follow) => fs.setTimes(reference.path, times, pathOptions(reference), follow),
    mkdir: reference => fs.mkdir(reference.path, pathOptions(reference)),
    unlink: reference => fs.unlink(reference.path, pathOptions(reference)),
    rmdir: reference => fs.rmdir(reference.path, pathOptions(reference)),
    readlink: reference => fs.readlink(reference.path, pathOptions(reference)),
    symlink: (target, reference) => fs.symlink(target, reference.path, pathOptions(reference)),
    rename(from, to) {
      if (from.root !== to.root) throw new FsError('EACCES', 'Rename requires a common root capability');
      const a = pathOptions(from), b = pathOptions(to);
      fs.rename(`${a.cwd}/${from.path}`, `${b.cwd}/${to.path}`, { root: from.root, cwd: from.root });
    },
    entries(directory) {
      const path = fs.getDirectoryPath(directory);
      return fs.readdir(path).map(name => ({ name, stat: fs.lstat(`${path}/${name}`) }));
    }
  };
}

const preopen = { directory: true, read: true };
/** Synchronous bindings for batch, shared memory and legacy service-worker I/O. */
export function createWasiHost(options: HostOptions) {
  const host = createBindings(options, options.fs, localPaths(options.fs),
    options.stdio ?? createBatchStdio(options.stdin, options.maxOutputBytes),
    options.fs.open(options.cwd, preopen), options.fs.open('/', preopen));
  return {
    // These factories exclusively accept synchronous filesystem and stdio bindings.
    imports: host.imports as Record<string, (...args: any[]) => number>,
    filesystemImports: host.filesystemImports as Record<string, (...args: number[]) => number>,
    processImports: host.processImports,
    run: host.run, runInteractive: host.runInteractive,
    dispose() { for (const fd of host.takeDescriptors()) options.fs.close(fd); }
  };
}

/** A live process owns only its directory descriptors, never the owner's VFS.
 * The guest sees the same Preview1 values when one of its imports suspends. */
export async function createJspiWasiHost(options: LiveOptions) {
  const jspi = WebAssembly as typeof WebAssembly & {
    Suspending: new (fn: (...args: any[]) => IoResult<number>) => WebAssembly.ImportValue;
    promising(fn: () => unknown): () => Promise<unknown>;
  };
  if (typeof jspi.Suspending !== 'function' || typeof jspi.promising !== 'function')
    throw new Error('Live worker requires JSPI');
  const { fs, stdio } = options;
  const cwd = await fs.open(options.cwd, preopen);
  let root: number;
  try { root = await fs.open('/', preopen); }
  catch (error) { await fs.close(cwd); throw error; }
  const host = createBindings(options, fs, fs.paths, stdio, cwd, root);
  const suspend = (imports: typeof host.imports) => Object.fromEntries(
    Object.entries(imports).map(([name, fn]) => [name, new jspi.Suspending(fn)])
  );
  return {
    imports: suspend(host.imports), filesystemImports: suspend(host.filesystemImports), processImports: host.processImports,
    async run(instance: WebAssembly.Instance) {
      host.bindMemory(instance);
      let code = 0;
      try { await jspi.promising(instance.exports._start as () => void)(); }
      catch (error) { if (error instanceof WasiExit) code = error.code; else throw error; }
      return { code, ...stdio.capture() };
    },
    async dispose() { for (const fd of host.takeDescriptors()) await fs.close(fd); }
  };
}

function createBindings(options: Pick<HostOptions, 'args' | 'env' | 'cwd'>,
  fs: IoMethods<Omit<WasiFileSystem, 'paths'>>, paths: IoMethods<WasiPathBinding>, stdio: LiveStdio, cwd: number, root: number) {
  let memory: WebAssembly.Memory;
  const bindMemory = (instance: WebAssembly.Instance) => { memory = instance.exports.memory as WebAssembly.Memory; };
  const handles = new Map<number, Handle>();
  const standard = new Set([0, 1, 2].filter(fd => stdio.isOpen?.(fd) ?? true));
  for (const [index, fd, label] of [[3, cwd, '.'], [4, root, '/']] as const)
    handles.set(index, { fd, root: '/', label, flags: 0, rights: RIGHTS, inherited: RIGHTS });
  const span = (ptr: number, length: number) => {
    ptr >>>= 0; length >>>= 0;
    if (!memory || ptr + length > memory.buffer.byteLength) throw new WasiFault(21);
    return new Uint8Array(memory.buffer, ptr, length);
  };
  const view = (ptr: number, length: number) => { span(ptr, length); return new DataView(memory.buffer, ptr >>> 0, length); };
  const put32 = (ptr: number, value: number) => view(ptr, 4).setUint32(0, value, true);
  const text = (ptr: number, length: number) => {
    if ((length >>> 0) > 4096) throw new WasiFault(28);
    try { const value = decoder.decode(span(ptr, length)); if (value.includes('\0')) throw new WasiFault(28); return value; }
    catch (error) { if (error instanceof WasiFault) throw error; throw new WasiFault(28); }
  };
  const handle = (fd: number, right = 0n) => {
    const h = handles.get(fd);
    if (!h) throw new WasiFault(8);
    if (!hasRights(h.rights, right)) throw new WasiFault(76);
    return h;
  };
  const relative = (fd: number, ptr: number, len: number, right = 0n) => {
    const h = handle(fd, right), path = text(ptr, len);
    if (path.startsWith('/')) throw new WasiFault(76);
    return { path, directory: h.fd, root: h.root };
  };
  const iovecs = (ptr: number, count: number) => {
    count >>>= 0;
    if (count > 1024) throw new WasiFault(28);
    const table = view(ptr, count * 8);
    return Array.from({ length: count }, (_, i) => span(table.getUint32(i * 8, true), table.getUint32(i * 8 + 4, true)));
  };
  const strings = (values: readonly string[], ptr: number, data: number) => {
    const encoded = values.map((value) => encoder.encode(value + '\0'));
    span(ptr, encoded.length * 4); span(data, encoded.reduce((n, b) => n + b.length, 0));
    for (let i = 0; i < encoded.length; i++) { put32(ptr + i * 4, data); span(data, encoded[i]!.length).set(encoded[i]!); data += encoded[i]!.length; }
    return 0;
  };
  const sizes = (values: readonly string[], count: number, bytes: number) => {
    span(count, 4); span(bytes, 4);
    put32(count, values.length); put32(bytes, values.reduce((n, value) => n + encoder.encode(value).length + 1, 0)); return 0;
  };
  const env = Object.entries(options.env).map(([key, value]) => `${key}=${value}`);
  const stat = (ptr: number, info: ReturnType<MemoryFileSystem['stat']>) => {
    const dest = span(ptr, 64); dest.fill(0); const v = view(ptr, 64);
    v.setBigUint64(8, BigInt(info.inode), true); v.setUint8(16, filetype(info.type)); v.setBigUint64(24, BigInt(info.nlink), true);
    v.setBigUint64(32, BigInt(info.size), true);
    v.setBigUint64(40, BigInt(Math.trunc(info.atimeMs)) * 1000000n, true);
    v.setBigUint64(48, BigInt(Math.trunc(info.mtimeMs)) * 1000000n, true);
    v.setBigUint64(56, BigInt(Math.trunc(info.ctimeMs)) * 1000000n, true);
    return 0;
  };
  const safeOffset = (value: bigint) => { const n = Number(value); if (!Number.isSafeInteger(n)) throw new WasiFault(28); return n; };
  const times = (atime: bigint, mtime: bigint, flags: number): FileTimes => {
    if (flags & ~15 || (flags & 3) === 3 || (flags & 12) === 12) throw new WasiFault(28);
    const milliseconds = (value: bigint) => {
      if (typeof value !== 'bigint' || value < -0x8000000000000000n || value > 0xffffffffffffffffn) throw new WasiFault(28);
      // WebAssembly exposes i64 parameters as signed BigInts; Preview1 timestamp
      // interprets those same bits as an unsigned nanosecond count.
      return Number(BigInt.asUintN(64, value) / 1000000n);
    };
    return {
      ...(flags & 1 ? { atimeMs: milliseconds(atime) } : flags & 2 ? { atimeMs: 'now' as const } : {}),
      ...(flags & 4 ? { mtimeMs: milliseconds(mtime) } : flags & 8 ? { mtimeMs: 'now' as const } : {})
    };
  };
  let resumedInput: Uint8Array | undefined;
  const fdRead = (fd: number, ptr: number, count: number, result: number, offset?: bigint) => {
    span(result, 4); const buffers = iovecs(ptr, count);
    const input = fd === 0 && standard.has(fd);
    const h = input ? undefined : handle(fd, FD_READ | (offset === undefined ? 0n : FD_SEEK));
    if (input && offset !== undefined) throw new WasiFault(70);
    const length = buffers.reduce((total, buffer) => Math.min(1024 * 1024, total + buffer.length), 0);
    if (!length) { put32(result, 0); return 0; }
    // A stream read must return bytes already available without blocking again on
    // the next iovec. Perform one bounded read, then scatter its partial result.
    const bytes = input ? resumedInput ?? stdio.read(length) : offset === undefined
      ? fs.read(h!.fd, length)
      : fs.pread(h!.fd, length, safeOffset(offset));
    return afterIo(bytes, data => {
      if (data.length > length) throw new WasiFault(29);
      let copied = 0;
      for (const buffer of buffers) {
        const n = Math.min(buffer.length, data.length - copied);
        buffer.set(data.subarray(copied, copied + n)); copied += n;
        if (copied === data.length) break;
      }
      put32(result, copied); return 0;
    });
  };
  const fdWrite = (fd: number, ptr: number, count: number, result: number, offset?: bigint) => {
    span(result, 4); const buffers = iovecs(ptr, count);
    const output = (fd === 1 || fd === 2) && standard.has(fd);
    const h = output ? undefined : handle(fd, FD_WRITE | (offset === undefined ? 0n : FD_SEEK));
    if (output && offset !== undefined) throw new WasiFault(70);
    let index = 0;
    const total = transferChunks(done => {
      while (index < buffers.length && done < 1024 * 1024) {
        const bytes = buffers[index++]!.subarray(0, 1024 * 1024 - done);
        if (!bytes.length) continue;
        const count = output ? stdio.write(fd, bytes) : offset === undefined
          ? fs.write(h!.fd, bytes) : fs.pwrite(h!.fd, bytes, safeOffset(offset) + done);
        return { length: bytes.length, count };
      }
    });
    return afterIo(total, n => { put32(result, n); return 0; });
  };
  const success = () => 0;
  const funcs: Record<string, (...args: any[]) => IoResult<number>> = {
    args_sizes_get: (a, b) => sizes(options.args, a, b), args_get: (a, b) => strings(options.args, a, b),
    environ_sizes_get: (a, b) => sizes(env, a, b), environ_get: (a, b) => strings(env, a, b),
    proc_exit: (code) => { throw new WasiExit(code >>> 0); },
    fd_read: fdRead, fd_pread: (fd, ptr, count, offset, result) => fdRead(fd, ptr, count, result, offset),
    fd_write: fdWrite, fd_pwrite: (fd, ptr, count, offset, result) => fdWrite(fd, ptr, count, result, offset),
    fd_close: (fd) => {
      if (standard.delete(fd)) return afterIo(stdio.close?.(fd), success);
      return afterIo(fs.close(handle(fd).fd), () => { handles.delete(fd); return 0; });
    },
    fd_seek: (fd, offset, whence, ptr) => {
      span(ptr, 8); if (whence < 0 || whence > 2) throw new WasiFault(28);
      if (standard.has(fd)) return 70; // ESPIPE: an open byte stream has no position.
      const right = whence === 1 && offset === 0n ? FD_TELL : FD_SEEK;
      const position = fs.seek(handle(fd, right).fd, safeOffset(offset), (['set', 'cur', 'end'] as const)[whence]!);
      return afterIo(position, value => { view(ptr, 8).setBigUint64(0, BigInt(value), true); return 0; });
    },
    fd_tell: (fd, ptr) => {
      if (standard.has(fd)) return 70;
      span(ptr, 8);
      return afterIo(fs.tell(handle(fd, FD_TELL).fd), pos => { view(ptr, 8).setBigUint64(0, BigInt(pos), true); return 0; });
    },
    fd_fdstat_get: (fd, ptr) => {
      span(ptr, 24); const h = standard.has(fd) ? undefined : handle(fd);
      return afterIo(h ? fs.fstat(h.fd) : undefined, info => {
        const v = view(ptr, 24); span(ptr, 24).fill(0);
        // Preview1 has no FIFO type. Byte streams are not terminal character devices.
        v.setUint8(0, info ? filetype(info.type) : 0); v.setUint16(2, h?.flags ?? 0, true);
        v.setBigUint64(8, h?.rights ?? (fd === 0 ? 2n : 64n), true); v.setBigUint64(16, h?.inherited ?? 0n, true); return 0;
      });
    },
    fd_fdstat_set_rights: (fd, base, inherited) => { const h = handle(fd); if (!hasRights(h.rights, base) || !hasRights(h.inherited, inherited)) return 76; h.rights = base; h.inherited = inherited; return 0; },
    fd_fdstat_set_flags: (fd, flags) => {
      // Standard streams report no flags; only that unchanged value is accepted.
      if (standard.has(fd)) return flags === 0 ? 0 : 58;
      const h = handle(fd, 8n);
      // Files/directories complete synchronously; NONBLOCK does not change I/O.
      // APPEND is part of the open description and cannot be changed here yet.
      if ((flags & ~5) || (flags & 1) !== (h.flags & 1)) return 58;
      h.flags = flags; return 0;
    },
    fd_filestat_get: (fd, ptr) => {
      if (!standard.has(fd)) return afterIo(fs.fstat(handle(fd, 1n << 21n).fd), info => stat(ptr, info));
      span(ptr, 64).fill(0); return 0;
    },
    fd_filestat_set_size: (fd, length) => { const h = handle(fd, 1n << 22n); return afterIo(fs.ftruncate(h.fd, safeOffset(length)), success); },
    fd_filestat_set_times: (fd, atime, mtime, flags) => {
      const values = times(atime, mtime, flags), h = handle(fd, 1n << 23n);
      return afterIo(fs.fsetTimes(h.fd, values), success);
    },
    fd_prestat_get: (fd, ptr) => { const h = handle(fd); if (h.label === undefined) return 8; span(ptr, 8).fill(0); put32(ptr + 4, encoder.encode(h.label).length); return 0; },
    fd_prestat_dir_name: (fd, ptr, length) => { const h = handle(fd); if (h.label === undefined) return 8; const bytes = encoder.encode(h.label); if ((length >>> 0) < bytes.length) return 37; span(ptr, bytes.length).set(bytes); return 0; },
    path_open: (fd, flags, ptr, len, oflags, rights, inherited, fdflags, result) => {
      span(result, 4); if ((flags & ~1) || (oflags & ~15) || (fdflags & ~5)) return 58;
      const parent = handle(fd, 1n << 13n);
      if (!hasRights(parent.inherited, rights) || !hasRights(parent.inherited, inherited)) return 76;
      if ((oflags & 1) && !(parent.rights & (1n << 10n))) return 76;
      if ((oflags & 8) && (!(parent.rights & (1n << 19n)) || !(rights & 64n))) return 76;
      const p = relative(fd, ptr, len);
      let newFd = 0; while (handles.has(newFd) || standard.has(newFd)) newFd++; if (newFd >= 256) return 33;
      // Resize is independent of byte writes and does not turn directory opens into writable files.
      const write = Boolean(rights & 64n), resize = Boolean(rights & (1n << 22n));
      const opened = paths.open(p, { read: Boolean(rights & 2n) || !(write || resize), write, resize, create: Boolean(oflags & 1), directory: Boolean(oflags & 2), exclusive: Boolean(oflags & 4), truncate: Boolean(oflags & 8), append: Boolean(fdflags & 1) }, Boolean(flags & 1));
      return afterIo(opened, descriptor => {
        handles.set(newFd, { fd: descriptor, root: parent.root, flags: fdflags, rights, inherited }); put32(result, newFd); return 0;
      });
    },
    path_filestat_get: (fd, flags, ptr, len, result) => { span(result, 64); if (flags & ~1) return 28; const p = relative(fd, ptr, len, 1n << 18n); return afterIo(paths.stat(p, Boolean(flags & 1)), info => stat(result, info)); },
    path_filestat_set_times: (fd, lookup, ptr, len, atime, mtime, flags) => {
      if (lookup & ~1) return 28;
      const values = times(atime, mtime, flags), p = relative(fd, ptr, len, 1n << 20n);
      return afterIo(paths.setTimes(p, values, Boolean(lookup & 1)), success);
    },
    path_create_directory: (fd, ptr, len) => { const p = relative(fd, ptr, len, 1n << 9n); return afterIo(paths.mkdir(p), success); },
    path_unlink_file: (fd, ptr, len) => { const p = relative(fd, ptr, len, 1n << 26n); return afterIo(paths.unlink(p), success); },
    path_remove_directory: (fd, ptr, len) => { const p = relative(fd, ptr, len, 1n << 25n); return afterIo(paths.rmdir(p), success); },
    path_readlink: (fd, ptr, len, buf, length, result) => {
      span(result, 4); span(buf, length); const p = relative(fd, ptr, len, 1n << 15n);
      return afterIo(paths.readlink(p), target => {
        const bytes = encoder.encode(target).subarray(0, length >>> 0);
        span(buf, bytes.length).set(bytes); put32(result, bytes.length); return 0;
      });
    },
    path_symlink: (ptr, len, fd, newPtr, newLen) => { const target = text(ptr, len), p = relative(fd, newPtr, newLen, 1n << 24n); return afterIo(paths.symlink(target, p), success); },
    path_rename: (oldFd, oldPtr, oldLen, newFd, newPtr, newLen) => {
      const a = relative(oldFd, oldPtr, oldLen, 1n << 16n), b = relative(newFd, newPtr, newLen, 1n << 17n);
      return afterIo(paths.rename(a, b), success);
    },
    fd_readdir: (fd, ptr, length, cookie, result) => {
      const h = handle(fd, 1n << 14n);
      span(result, 4); const destination = span(ptr, length); let written = 0;
      const start = safeOffset(cookie);
      if (start < 0) return 28;
      if (!destination.length) { put32(result, 0); return 0; }
      // Cookies index one listing owned by this open directory, not a re-sorted
      // namespace after each mutation. Explicit rewind refreshes that listing.
      return afterIo(start === 0 || !h.entries ? paths.entries(h.fd) : h.entries, entries => {
        h.entries = entries;
        for (let i = start; i < entries.length && written < destination.length; i++) {
          const { name, stat: info } = entries[i]!, encoded = encoder.encode(name);
          const record = new Uint8Array(24 + encoded.length), v = new DataView(record.buffer);
          v.setBigUint64(0, BigInt(i + 1), true); v.setBigUint64(8, BigInt(info.inode), true); v.setUint32(16, encoded.length, true); v.setUint8(20, filetype(info.type)); record.set(encoded, 24);
          const n = Math.min(record.length, destination.length - written); destination.set(record.subarray(0, n), written); written += n;
        }
        put32(result, written); return 0;
      });
    },
    random_get: (ptr, length) => { const data = span(ptr, length); for (let i = 0; i < data.length; i += 65536) crypto.getRandomValues(data.subarray(i, i + 65536)); return 0; },
    clock_time_get: (clock, _precision, ptr) => { if (clock !== 0 && clock !== 1) return 28; const ns = clock === 0 ? BigInt(Date.now()) * 1000000n : BigInt(Math.trunc(performance.now() * 1e6)); view(ptr, 8).setBigUint64(0, ns, true); return 0; },
    clock_res_get: (clock, ptr) => { if (clock !== 0 && clock !== 1) return 28; view(ptr, 8).setBigUint64(0, 1000000n, true); return 0; },
    sched_yield: () => 0,
    // Unsupported sync, metadata mutation, process and polling are explicit errno failures.
    poll_oneoff: () => 52, fd_sync: () => 58, fd_datasync: () => 58,
    path_link: () => 58,
    proc_raise: () => 58
  };
  const protect = (operations: typeof funcs, sign: number) => {
    const failed = (error: unknown) => {
      if (error instanceof WasiFault) return sign * error.errno;
      if (error instanceof FsError) return sign * (errno[error.code] ?? 29);
      throw error;
    };
    return Object.fromEntries(Object.entries(operations).map(([name, fn]) => [name, (...args: any[]) => {
      try {
        const value = fn(...args);
        return value instanceof Promise ? value.catch(failed) : value;
      } catch (error) { return failed(error); }
    }]));
  };
  const imports = protect(funcs, 1);
  /** Optional versioned metadata ABI: true stored mode bits, no host identity model. */
  const filesystemImports = protect({
    path_mode(fd: number, ptr: number, length: number, lookup: number) {
      if (lookup & ~1) throw new WasiFault(28);
      return afterIo(paths.stat(relative(fd, ptr, length, 1n << 18n), Boolean(lookup & 1)), info => info.mode);
    },
    fd_mode(fd: number) { return afterIo(fs.fstat(handle(fd, 1n << 21n).fd), info => info.mode); }
  }, -1);
  const processImports = {
    initial_cwd(ptr: number, capacity: number) {
      const bytes = encoder.encode(options.cwd + '\0');
      try {
        if ((capacity >>> 0) < bytes.length) return -1;
        span(ptr, capacity).subarray(0, bytes.length).set(bytes);
        return bytes.length;
      } catch (error) { if (error instanceof WasiFault) return -1; throw error; }
    }
  };
  return {
    imports, filesystemImports, processImports, bindMemory,
    run(instance: WebAssembly.Instance) {
      bindMemory(instance);
      let code = 0;
      try { (instance.exports._start as () => void)(); }
      catch (error) { if (error instanceof WasiExit) code = error.code; else throw error; }
      return { code, ...stdio.capture() };
    },
    /** Execute an ordinary-memory module with real terminal input in a JSPI realm. */
    async runInteractive(module: WebAssembly.Module, read: (maximum: number) => Uint8Array | Promise<Uint8Array>, interactive?: {
      // Injected by the bundling host. Native ESM guest workers have no import map.
      createClockPoll?: (memory: () => ArrayBufferLike, fallback: (...args: number[]) => unknown, signal?: AbortSignal) => (...args: number[]) => number | Promise<number>;
      signal?: AbortSignal;
    }) {
      const jspi = WebAssembly as typeof WebAssembly & {
        Suspending: new (callback: (...args: number[]) => number | Promise<number>) => WebAssembly.ImportValue;
        promising(fn: () => unknown): () => Promise<unknown>;
      };
      const readError = (error: unknown) => {
        if (error instanceof WasiFault) return error.errno;
        if (error instanceof FsError) return errno[error.code] ?? 29;
        throw error;
      };
      const fd_read = new jspi.Suspending((fd, ptr, count, result) => {
        if (fd !== 0 || !standard.has(fd)) return imports.fd_read!(fd, ptr, count, result);
        const resume = (bytes: Uint8Array) => {
          resumedInput = bytes;
          // fdRead reacquires all guest memory views after an asynchronous read.
          try { return fdRead(fd, ptr, count, result); }
          catch (error) { return readError(error); }
          finally { resumedInput = undefined; }
        };
        try {
          span(result, 4);
          const length = iovecs(ptr, count).reduce((n, buffer) => Math.min(1024 * 1024, n + buffer.length), 0);
          const input = length ? read(length) : new Uint8Array();
          return ArrayBuffer.isView(input) ? resume(input) : Promise.resolve(input).then(resume, readError);
        } catch (error) { return readError(error); }
      });
      const poll = interactive?.createClockPoll?.(() => memory.buffer, imports.poll_oneoff!, interactive.signal);
      const instance = await WebAssembly.instantiate(module, {
        wasi_snapshot_preview1: { ...imports, fd_read, ...(poll && { poll_oneoff: new jspi.Suspending(poll) }) },
        wasm_idle_fs_v1: filesystemImports,
        wasm_idle_process_v1: processImports,
      });
      bindMemory(instance);
      let code = 0;
      try { await jspi.promising(instance.exports._start as () => unknown)(); }
      catch (error) { if (error instanceof WasiExit) code = error.code; else throw error; }
      return { code, ...stdio.capture() };
    },
    takeDescriptors() { const fds = [...handles.values()].map(h => h.fd); handles.clear(); return fds; }
  };
}
