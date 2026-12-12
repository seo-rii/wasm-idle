import test from 'node:test';
import assert from 'node:assert/strict';
import { MemoryFileSystem, FsError } from '../../dist/fs/index.js';
import { createRpcBuffer, createRpcClient, createRpcRevisionPublisher, createRpcServer, Operation, RPC_BYTES } from '../../dist/transport/rpc.js';
import { createLiveIo, createRemoteFileSystem } from '../../dist/adapters/wasi-live/io.js';
import { createMessageRpcServer, createPortRpcClient, decodeRpcFrame } from '../../dist/transport/message-rpc.js';
const limits = { maxInputBytes: 1024, maxOutputBytes: 1024 };
function request(buffer, generation, id, op, args = [], payload = new Uint8Array()) {
  const header = new Int32Array(buffer, 0, 16), encoded = new TextEncoder().encode(JSON.stringify(args));
  new Uint8Array(buffer, 64, RPC_BYTES).set(encoded); new Uint8Array(buffer, 64 + RPC_BYTES, RPC_BYTES).set(payload);
  header[4] = id; header[5] = op; header[6] = encoded.length; header[7] = payload.length; header[8] = 0;
  Atomics.store(header, 0, 1);
  return { type: 'io', version: 1, generation, id };
}
test('RPC rejects wrong generation, duplicate requests, invalid lengths and operations before dispatch', async () => {
  for (const corrupt of [
    (header, notice) => { notice.generation++; },
    (header) => { header[6] = RPC_BYTES + 1; },
    (header) => { header[7] = -1; },
    (header) => { header[5] = 255; },
    (header) => { header[1] = 2; },
    (header, notice) => { notice.id = 2; header[4] = 2; }
  ]) {
    const buffer = createRpcBuffer(2 ** 32 + 17); let dispatched = false;
    const server = createRpcServer(buffer, 2 ** 32 + 17, async () => { dispatched = true; return {}; });
    const notice = request(buffer, 2 ** 32 + 17, 1, Operation.Stdin, [1]); corrupt(new Int32Array(buffer), notice);
    await assert.rejects(server.accept(notice)); assert.equal(dispatched, false); server.stop();
  }
});
test('message RPC enforces the worker generation, byte limit, sequence and lifetime', async () => {
  const replies = [];
  const notice = { type: 'io', version: 1, generation: 17, id: 1, operation: Operation.Stdin, args: [1], bytes: new Uint8Array() };
  let resume;
  const server = createMessageRpcServer(17, 5000, () => new Promise(resolve => { resume = resolve; }), text => replies.push(JSON.parse(text)));
  for (const invalid of [{ generation: 16 }, { id: 2 }, { operation: 0 }, { bytes: new Uint8Array(RPC_BYTES + 1) }])
    await assert.rejects(server.accept({ ...notice, ...invalid }), /Invalid live command I\/O request/);
  const first = server.accept(notice);
  await assert.rejects(server.accept(notice));
  resume({ bytes: new Uint8Array([255]) });
  await first;
  assert.deepEqual(replies, [{ id: 1, value: null, bytes: [255] }]);
  await assert.rejects(server.accept(notice));
  const second = server.accept({ ...notice, id: 2 });
  server.stop();
  resume({});
  await second;
  assert.equal(replies.length, 1);
});

test('binary message RPC preserves a full payload and validates generation, id and packet bounds', async () => {
  const payload = Uint8Array.from({ length: RPC_BYTES }, (_, i) => i & 255);
  const generation = 2 ** 32 + 17;
  const notice = { type: 'io', version: 1, generation, id: 1, operation: Operation.Read, args: [4, RPC_BYTES], bytes: new Uint8Array(), binary: true };
  let frame, legacy;
  const server = createMessageRpcServer(generation, 5000,
    async () => ({ value: '한글', bytes: payload }), assert.fail,
    (buffer, fallback) => { frame = buffer; legacy = fallback; });
  await server.accept(notice);
  assert.ok(frame.byteLength < RPC_BYTES + 128);
  assert.deepEqual(decodeRpcFrame(frame, generation, 1), { value: '한글', bytes: payload });
  assert.deepEqual(JSON.parse(legacy()), { id: 1, value: '한글', bytes: Array.from(payload) });
  assert.throws(() => decodeRpcFrame(frame, 17, 1));
  assert.throws(() => decodeRpcFrame(frame, generation, 2));
  assert.throws(() => decodeRpcFrame(frame.slice(0, -1), generation, 1));
  assert.throws(() => decodeRpcFrame(frame.slice(0, 3), generation, 1));
  new DataView(frame).setUint32(0, RPC_BYTES + 129, true);
  assert.throws(() => decodeRpcFrame(frame, generation, 1));
});

test('message RPC preserves filesystem error codes and limits blocked calls', async () => {
  const notice = { type: 'io', version: 1, generation: 1, id: 1, operation: Operation.Stat, args: [], bytes: new Uint8Array() };
  const replies = [];
  const fsError = createMessageRpcServer(1, 1000, async () => { throw new FsError('ENOENT', 'missing'); }, text => replies.push(JSON.parse(text)));
  await fsError.accept(notice);
  assert.deepEqual(replies, [{ id: 1, error: 'ENOENT' }]);
  const blocked = createMessageRpcServer(1, 10, () => new Promise(() => {}), assert.fail);
  await assert.rejects(blocked.accept(notice), /deadline exceeded/);
});

test('direct worker port serializes bounded requests, preserves errno and never replays a mutation', async () => {
  const { port1, port2 } = new MessageChannel();
  const fs = new MemoryFileSystem(), io = createLiveIo(fs, limits, 64, assert.fail);
  const ops = [], errors = [], generation = 2 ** 32 + 3;
  const server = createMessageRpcServer(generation, 5000, io.dispatch, assert.fail, buffer => port1.postMessage(buffer, [buffer]));
  port1.onmessage = ({ data }) => {
    ops.push(data.operation);
    void server.accept(data).catch(error => errors.push(error));
  };
  const call = createPortRpcClient(port2, generation, 5000), remote = createRemoteFileSystem(call);
  try {
    await assert.rejects(call(Operation.Write, [3], new Uint8Array(RPC_BYTES + 1)), { code: 'ENOSPC' });
    await assert.rejects(remote.stat('/workspace/file'), { code: 'ENOENT' });
    const fd = await remote.open('/workspace/file', { read: true, write: true, create: true });
    const input = Uint8Array.from({ length: 2 * RPC_BYTES + 5 }, (_, i) => i % 251);
    assert.equal(await remote.write(fd, input), input.length);
    assert.equal(ops.filter(op => op === Operation.Write).length, 3);
    assert.deepEqual(await remote.pread(fd, input.length, 0), input);
    assert.equal(await remote.tell(fd), 2 * RPC_BYTES + 5);
    const pending = remote.fstat(fd);
    await assert.rejects(remote.tell(fd), /unavailable/);
    assert.equal((await pending).size, 2 * RPC_BYTES + 5);
    await remote.close(fd);
    assert.deepEqual(fs.readFile('/workspace/file'), input);
    assert.deepEqual(errors, []);
  } finally { server.stop(); io.dispose(); port1.close(); port2.close(); }
});

test('a port that missed its deadline cannot issue a second request', async () => {
  const { port1, port2 } = new MessageChannel();
  const call = createPortRpcClient(port2, 4, 15);
  try {
    await assert.rejects(call(Operation.Stdin, [1]), /deadline exceeded/);
    await assert.rejects(call(Operation.Stdin, [1]), /unavailable/);
  } finally { port1.close(); port2.close(); }
});

test('stopping a message owner releases a delegated read that never settles', { timeout: 1000 }, async () => {
  const notice = { type: 'io', version: 1, generation: 5, id: 1, operation: Operation.Stdin, args: [1], bytes: new Uint8Array() };
  const server = createMessageRpcServer(5, 5000, () => new Promise(() => {}), assert.fail);
  const pending = server.accept(notice);
  server.stop();
  await pending;
});

test('I/O namespace never accepts another process descriptor or unrecognized options', async () => {
  const fs = new MemoryFileSystem(); fs.writeFile('/workspace/file', new Uint8Array([42]));
  const a = createLiveIo(fs, limits, 4, assert.fail), b = createLiveIo(fs, limits, 4, assert.fail);
  try {
    const opened = await a.dispatch(Operation.Open, ['/workspace/file', { read: true }], new Uint8Array());
    await assert.rejects(b.dispatch(Operation.Read, [opened.value, 1], new Uint8Array()), { code: 'EBADF' });
    await assert.rejects(a.dispatch(Operation.Open, ['/workspace/file', { execute: true }], new Uint8Array()), { code: 'EINVAL' });
    await assert.rejects(a.dispatch(Operation.Read, [opened.value, RPC_BYTES + 1], new Uint8Array()), { code: 'EINVAL' });
    assert.deepEqual((await a.dispatch(Operation.Read, [opened.value, 1], new Uint8Array())).bytes, new Uint8Array([42]));
  } finally { a.dispose(); b.dispose(); }
  fs.acquireSnapshot().discard();
});
test('stop wakes a pending stdin RPC and prevents its late response being published', async () => {
  const fs = new MemoryFileSystem(), io = createLiveIo(fs, limits, 4, assert.fail), buffer = createRpcBuffer(7);
  const server = createRpcServer(buffer, 7, io.dispatch);
  const pending = server.accept(request(buffer, 7, 1, Operation.Stdin, [4]));
  server.stop(); io.dispose(); await pending;
  assert.equal(Atomics.load(new Int32Array(buffer), 0), 3);
});
test('large directory metadata returns an explicit bounded-profile error', async () => {
  const fs = new MemoryFileSystem(), io = createLiveIo(fs, limits, 4, assert.fail);
  try {
    for (let i = 0; i < 300; i++) fs.writeFile(`/workspace/${'a'.repeat(250)}${i}`, new Uint8Array());
    await assert.rejects(io.dispatch(Operation.Readdir, ['/workspace', {}], new Uint8Array()), { code: 'ENOSPC' });
    const directory = (await io.dispatch(Operation.Open, ['/workspace', { directory: true }], new Uint8Array())).value;
    await assert.rejects(io.dispatch(Operation.DirectoryEntries, [directory], new Uint8Array()), { code: 'ENOSPC' });
  } finally { io.dispose(); }
});
test('atomic path references retain their descriptor root and reject malformed or widened capabilities', async () => {
  const fs = new MemoryFileSystem(), io = createLiveIo(fs, limits, 4, assert.fail), empty = new Uint8Array();
  fs.writeFile('/workspace/file', new Uint8Array([42])); fs.symlink('file', '/workspace/link');
  try {
    const directory = (await io.dispatch(Operation.Open, ['.', { directory: true, root: '/workspace' }], empty)).value;
    const ref = { directory, path: 'file', root: '/workspace' };
    for (const [value, code] of [
      [{ ...ref, directory: 91 }, 'EBADF'],
      [{ ...ref, root: '/' }, 'EACCES'],
      [{ ...ref, path: '/workspace/file' }, 'EACCES'],
      [{ ...ref, extra: true }, 'EINVAL'],
      [{ ...ref, path: 'bad\0path' }, 'EINVAL'],
      [null, 'EINVAL']
    ]) await assert.rejects(io.dispatch(Operation.PathStat, [value, true], empty), { code });
    await assert.rejects(io.dispatch(Operation.PathOpen, [ref, { root: '/' }, true], empty), { code: 'EINVAL' });
    await assert.rejects(io.dispatch(Operation.PathStat, [ref, 1], empty), { code: 'EINVAL' });
    await assert.rejects(io.dispatch(Operation.PathOpen, [{ ...ref, path: 'link' }, { read: true }, false], empty), { code: 'ELOOP' });
    await assert.rejects(io.dispatch(Operation.PathOpen, [{ ...ref, path: '../tmp/file' }, { create: true }, true], empty), { code: 'EACCES' });
    const opened = (await io.dispatch(Operation.PathOpen, [ref, { read: true }, false], empty)).value;
    assert.deepEqual((await io.dispatch(Operation.Read, [opened, 1], empty)).bytes, new Uint8Array([42]));
    assert.equal((await io.dispatch(Operation.DirectoryEntries, [directory], empty)).value.find(entry => entry.name === 'link').stat.type, 'symlink');
  } finally { io.dispose(); }
  fs.acquireSnapshot().discard();
});
test('a backpressured stdin write owns Buffer bytes before its first asynchronous wait', async () => {
  const io = createLiveIo(new MemoryFileSystem(), limits, 2, assert.fail), writer = io.stdin.getWriter();
  try {
    const chunk = Buffer.from([1, 2, 3, 4]); let completed = false;
    const pending = writer.write(chunk).then(() => { completed = true; });
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(completed, false, 'the second part must still be waiting for capacity');
    chunk.fill(99);
    const first = (await io.dispatch(Operation.Stdin, [2], new Uint8Array())).bytes;
    const second = (await io.dispatch(Operation.Stdin, [2], new Uint8Array())).bytes;
    await pending;
    assert.deepEqual([...first, ...second], [1, 2, 3, 4]);
    await writer.close();
  } finally { io.dispose(); writer.releaseLock(); }
});
test('live regular-file transfers repeat bounded RPC chunks until complete, like batch I/O', () => {
  const fs = new MemoryFileSystem(), operations = [];
  const remote = createRemoteFileSystem((op, args, bytes = new Uint8Array()) => {
    operations.push(op); assert.ok(bytes.length <= RPC_BYTES);
    if (op === Operation.Write) return { value: fs.write(args[0], bytes) };
    if (op === Operation.Pwrite) return { value: fs.pwrite(args[0], bytes, args[1]) };
    assert.ok(args[1] <= RPC_BYTES);
    if (op === Operation.Read) return { bytes: fs.read(args[0], args[1]) };
    if (op === Operation.Pread) return { bytes: fs.pread(args[0], args[1], args[2]) };
    throw new Error('unexpected operation');
  });
  const input = Uint8Array.from({ length: 3 * RPC_BYTES + 17 }, (_, i) => i * 7);
  const fd = fs.open('/workspace/big', { read: true, write: true, create: true });
  try {
    assert.equal(remote.write(fd, input), input.length); assert.equal(operations.length, 4);
    fs.seek(fd, 0); assert.deepEqual(remote.read(fd, input.length + 9), input);
    assert.deepEqual(remote.pread(fd, 2 * RPC_BYTES, 5), input.subarray(5, 5 + 2 * RPC_BYTES));
    assert.equal(remote.pwrite(fd, input.subarray(1), 2 * RPC_BYTES), input.length - 1);
    assert.equal(fs.fstat(fd).size, 2 * RPC_BYTES + input.length - 1);
  } finally { fs.close(fd); }
  const failing = errors => createRemoteFileSystem((op, args, bytes) => {
    const error = errors.shift(); if (error) throw error; return { value: bytes.length };
  });
  assert.equal(failing([undefined, new FsError('ENOSPC', 'full')]).write(9, new Uint8Array(RPC_BYTES + 1)), RPC_BYTES, 'errno after progress reports the transferred bytes');
  assert.throws(() => failing([undefined, new Error('RPC stopped or corrupt response')]).write(9, new Uint8Array(RPC_BYTES + 1)), /RPC stopped/);
  assert.throws(() => failing([new FsError('ENOSPC', 'full')]).write(9, new Uint8Array(1)), { code: 'ENOSPC' });
});

test('live timestamp operations retain owner capabilities, descriptor ownership and cancellation boundaries', async () => {
  const fs = new MemoryFileSystem(); fs.writeFile('/workspace/file', new Uint8Array([42])); fs.symlink('file', '/workspace/link');
  const a = createLiveIo(fs, limits, 4, assert.fail), b = createLiveIo(fs, limits, 4, assert.fail), empty = new Uint8Array();
  try {
    const directory = (await a.dispatch(Operation.Open, ['.', { directory: true, root: '/workspace' }], empty)).value;
    const ref = { directory, path: 'link', root: '/workspace' };
    await a.dispatch(Operation.PathSetTimes, [ref, { atimeMs: 10, mtimeMs: 20 }, false], empty);
    assert.equal(fs.lstat('/workspace/link').mtimeMs, 20);
    assert.notEqual(fs.stat('/workspace/file').mtimeMs, 20);
    await a.dispatch(Operation.PathSetTimes, [ref, { atimeMs: 30, mtimeMs: 40 }, true], empty);
    assert.equal(fs.stat('/workspace/file').mtimeMs, 40);
    const descriptor = (await a.dispatch(Operation.PathOpen, [{ ...ref, path: 'file' }, { read: true }, true], empty)).value;
    await a.dispatch(Operation.FsetTimes, [descriptor, { mtimeMs: 50 }], empty);
    assert.equal(fs.stat('/workspace/file').mtimeMs, 50);
    const before = fs.exportSnapshot();
    await assert.rejects(b.dispatch(Operation.FsetTimes, [descriptor, { mtimeMs: 60 }], empty), { code: 'EBADF' });
    for (const [reference, code] of [[{ ...ref, root: '/' }, 'EACCES'], [{ ...ref, path: '../tmp/file' }, 'EACCES'], [{ ...ref, extra: true }, 'EINVAL']]) {
      await assert.rejects(a.dispatch(Operation.PathSetTimes, [reference, { mtimeMs: 60 }, true], empty), { code });
    }
    for (const times of [{ ctimeMs: 1 }, { atimeMs: -1 }, { mtimeMs: 0.5 }, null]) {
      await assert.rejects(a.dispatch(Operation.PathSetTimes, [ref, times, true], empty), { code: 'EINVAL' });
    }
    assert.deepEqual(fs.exportSnapshot(), before);
    const buffer = createRpcBuffer(1), server = createRpcServer(buffer, 1, a.dispatch);
    await server.accept(request(buffer, 1, 1, Operation.PathSetTimes, [ref, { mtimeMs: 70 }, true]));
    assert.equal(fs.stat('/workspace/file').mtimeMs, 70);
    const generation = fs.generation; server.stop();
    await server.accept(request(buffer, 1, 2, Operation.PathSetTimes, [ref, { mtimeMs: 80 }, true]));
    assert.equal(fs.generation, generation, 'a stopped channel cannot dispatch a later metadata write');
    a.dispose();
    await assert.rejects(a.dispatch(Operation.FsetTimes, [descriptor, { mtimeMs: 90 }], empty), { code: 'EBADF' });
    assert.equal(fs.stat('/workspace/file').mtimeMs, 70, 'completed live metadata survives cancellation');
  } finally { a.dispose(); b.dispose(); }
  fs.acquireSnapshot().discard();
});

test('remote timestamp bindings retain NOW and explicit nofollow semantics across JSON RPC', () => {
  const seen = [], remote = createRemoteFileSystem((operation, args) => { seen.push([operation, JSON.parse(JSON.stringify(args))]); return {}; });
  remote.setTimes('file', { atimeMs: 'now' });
  remote.fsetTimes(7, { mtimeMs: 0 });
  const ref = { directory: 3, path: 'link', root: '/workspace' };
  remote.paths.setTimes(ref, { atimeMs: 1 }, false);
  assert.deepEqual(seen, [
    [Operation.SetTimes, ['file', { atimeMs: 'now' }, {}, true]],
    [Operation.FsetTimes, [7, { mtimeMs: 0 }]],
    [Operation.PathSetTimes, [ref, { atimeMs: 1 }, false]]
  ]);
});

// A synchronous owner double: local descriptors are the filesystem's own, and the
// revision is read straight from the filesystem, as a published channel would be.
function lookupOwner(fs, { tracked = true } = {}) {
  const calls = [];
  const call = (operation, args) => {
    calls.push(operation);
    const [a, b] = JSON.parse(JSON.stringify(args));
    const reference = value => ({ path: value.path, cwd: fs.getDirectoryPath(value.directory), root: value.root });
    switch (operation) {
      case Operation.Stat: return { value: fs.stat(a, b) };
      case Operation.Lstat: return { value: fs.lstat(a, b) };
      case Operation.Readlink: return { value: fs.readlink(a, b) };
      case Operation.Fstat: return { value: fs.fstat(a) };
      case Operation.Open: return { value: fs.open(a, b) };
      case Operation.Close: fs.close(a); return {};
      case Operation.PathReadlink: { const ref = reference(a); return { value: fs.readlink(ref.path, ref) }; }
      case Operation.PathOpen: { const ref = reference(a); return { value: fs.open(ref.path, { ...b, cwd: ref.cwd, root: ref.root }) }; }
      default: throw new Error(`unexpected operation ${operation}`);
    }
  };
  if (tracked) call.revision = () => fs.generation | 0;
  return { call, calls, count: operation => calls.filter(seen => seen === operation).length };
}

test('remote lookups are reused only while the owner revision is unchanged', () => {
  const fs = new MemoryFileSystem(); fs.writeFile('/workspace/file', new Uint8Array([1]));
  const owner = lookupOwner(fs), remote = createRemoteFileSystem(owner.call);
  const first = remote.stat('/workspace/file');
  first.size = 99;
  assert.equal(remote.stat('/workspace/file').size, 1, 'a reused stat is a private copy');
  assert.equal(owner.count(Operation.Stat), 1);
  for (let i = 0; i < 3; i++) assert.throws(() => remote.readlink('/workspace/file'), { code: 'EINVAL' });
  for (let i = 0; i < 3; i++) assert.throws(() => remote.lstat('/workspace/missing'), { code: 'ENOENT' });
  assert.equal(owner.count(Operation.Readlink), 1); assert.equal(owner.count(Operation.Lstat), 1);
  // Another process (here the owner itself) mutates: every reused answer is dropped.
  fs.writeFile('/workspace/file', new Uint8Array([1, 2, 3])); fs.writeFile('/workspace/missing', new Uint8Array());
  assert.equal(remote.stat('/workspace/file').size, 3);
  assert.equal(remote.lstat('/workspace/missing').type, 'file');
  assert.equal(owner.count(Operation.Stat), 2); assert.equal(owner.count(Operation.Lstat), 2);
});

test('remote opens reuse only misses, and a closed descriptor never answers from the cache', () => {
  const fs = new MemoryFileSystem(); fs.writeFile('/workspace/file', new Uint8Array([1])); fs.symlink('file', '/workspace/link');
  const owner = lookupOwner(fs), remote = createRemoteFileSystem(owner.call);
  for (let i = 0; i < 2; i++) assert.throws(() => remote.open('/workspace/absent', { read: true }), { code: 'ENOENT' });
  assert.equal(owner.count(Operation.Open), 1);
  const a = remote.open('/workspace/file', { read: true }), b = remote.open('/workspace/file', { read: true });
  assert.notEqual(a, b, 'each successful open allocates its own descriptor');
  assert.equal(owner.count(Operation.Open), 3);
  assert.equal(remote.fstat(a).size, 1); assert.equal(remote.fstat(a).size, 1);
  assert.equal(owner.count(Operation.Fstat), 1);
  remote.close(a);
  assert.throws(() => remote.fstat(a), { code: 'EBADF' });
  assert.throws(() => remote.fstat(a), { code: 'EBADF' });
  assert.equal(owner.count(Operation.Fstat), 3, 'EBADF is never reused');
  const directory = remote.open('/workspace', { directory: true }), reference = { directory, path: 'link', root: '/' };
  assert.equal(remote.paths.readlink(reference), 'file'); assert.equal(remote.paths.readlink(reference), 'file');
  assert.equal(owner.count(Operation.PathReadlink), 1);
  for (let i = 0; i < 2; i++) assert.throws(() => remote.paths.open({ ...reference, path: 'nope' }, { read: true }, true), { code: 'ENOENT' });
  assert.equal(owner.count(Operation.PathOpen), 1);
  remote.close(directory);
  assert.throws(() => remote.paths.readlink(reference), { code: 'EBADF' }, 'references to a closed directory are forgotten');
  remote.close(b);
});

test('remote lookups are not recorded across a concurrent mutation, nor without a published revision', () => {
  const fs = new MemoryFileSystem(); fs.writeFile('/workspace/file', new Uint8Array([1]));
  const owner = lookupOwner(fs);
  const racing = createRemoteFileSystem(Object.assign((operation, args) => {
    const reply = owner.call(operation, args);
    // A mutation lands after the owner answered but before the worker resumed.
    if (owner.calls.length === 1) fs.writeFile('/workspace/file', new Uint8Array([1, 2]));
    return reply;
  }, { revision: owner.call.revision }));
  assert.equal(racing.stat('/workspace/file').size, 1);
  assert.equal(racing.stat('/workspace/file').size, 2, 'an answer straddling a revision change is not reused');
  const untracked = lookupOwner(fs, { tracked: false }), plain = createRemoteFileSystem(untracked.call);
  plain.stat('/workspace/file'); plain.stat('/workspace/file');
  assert.equal(untracked.count(Operation.Stat), 2, 'an owner without revisions is always asked');
});

test('owners publish every filesystem revision into the RPC header for clients', () => {
  const fs = new MemoryFileSystem(), buffer = createRpcBuffer(5), seen = [];
  const client = createRpcClient(buffer, 5, () => {}, 1000);
  assert.equal(client.revision(), undefined, 'an older owner never publishes a revision');
  const publish = createRpcRevisionPublisher(buffer, 5);
  const stop = fs.onGenerationChange(publish), observe = fs.onGenerationChange(value => seen.push(value));
  publish(fs.generation);
  assert.equal(client.revision(), fs.generation);
  fs.writeFile('/workspace/a', new Uint8Array([1]));
  assert.equal(client.revision(), fs.generation, 'published before the mutating call returns');
  assert.deepEqual(seen, [fs.generation]);
  stop(); fs.writeFile('/workspace/b', new Uint8Array());
  assert.equal(client.revision(), fs.generation - 1);
  observe();
  assert.throws(() => publish(-1), /Invalid filesystem revision/);
  const failing = fs.onGenerationChange(() => { throw new Error('listener failed'); });
  fs.writeFile('/workspace/c', new Uint8Array()); failing();
  assert.equal(fs.readFile('/workspace/c').length, 0, 'a failing listener never vetoes a mutation');
});
