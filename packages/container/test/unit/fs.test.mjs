import test from 'node:test';
import assert from 'node:assert/strict';
import { MemoryFileSystem, FsError } from '../../dist/fs/index.js';

const bytes = (text) => new TextEncoder().encode(text);
const text = (value) => new TextDecoder().decode(value);
const error = (code) => (value) => value instanceof FsError && value.code === code && value.errno === code;

test('VFS owns Buffer inputs across create, overwrite, snapshot and readonly package admission', () => {
  for (const kind of ['create', 'overwrite', 'snapshot', 'package']) {
    let fs = new MemoryFileSystem(); const input = Buffer.from('old'); let path = '/workspace/a';
    if (kind === 'overwrite') fs.writeFile(path, bytes('previous'));
    if (kind === 'snapshot') {
      fs.writeFile(path, bytes('placeholder')); const snapshot = fs.exportSnapshot();
      const entries = snapshot.entries.map(entry => entry.path === path ? { ...entry, data: input } : entry);
      fs = MemoryFileSystem.fromSnapshot({ ...snapshot, entries });
    } else if (kind === 'package') {
      fs.mountReadonly('/opt/toolchains/test', [{ path: 'a', type: 'file', mode: 0o444, data: input }]); path = '/opt/toolchains/test/a';
    } else fs.writeFile(path, input);
    const generation = fs.generation; input.fill(0); fs.readFile(path).fill(0);
    const snapshot = fs.exportSnapshot(); snapshot.entries.find(entry => entry.path === path).data.fill(0);
    assert.equal(text(fs.readFile(path)), 'old', kind); assert.equal(fs.generation, generation, kind);
  }
});

test('FS-01: relative paths, real cwd, UTF-8, and backslash names', () => {
  const fs = new MemoryFileSystem();
  fs.mkdir('/workspace/project/src', { recursive: true });
  fs.mkdir('/workspace/project/include');
  fs.writeFile('../include/한 글.h', bytes('header'), { cwd: '/workspace/project/src', root: '/workspace' });
  fs.writeFile('/workspace/back\\slash', bytes('literal'));
  assert.equal(text(fs.readFile('/workspace/project/src/../include/한 글.h')), 'header');
  assert.equal(fs.realpath('../include/./한 글.h', { cwd: '/workspace/project/src' }), '/workspace/project/include/한 글.h');
  assert.equal(text(fs.readFile('back\\slash')), 'literal');
  assert.throws(() => fs.readFile('/workspace/back/slash'), error('ENOENT'));
  assert.throws(() => fs.stat('x\0y'), error('EINVAL'));
  assert.throws(() => fs.writeFile('bad\ud800', bytes('x')), error('EINVAL'));
  assert.throws(() => fs.stat('/workspace/back\\slash/child'), error('ENOTDIR'));
  assert.throws(() => fs.stat('/workspace/back\\slash/'), error('ENOTDIR'));
  assert.throws(() => fs.stat('.', { cwd: '/workspace/back\\slash' }), error('ENOTDIR'));
  assert.equal(fs.stat('/workspace/project').type, 'directory');
  assert.deepEqual(fs.readdir('/workspace/project'), ['include', 'src']);
});

test('FS-02: symlink traversal precedes .. and enforces directory capabilities', () => {
  const fs = new MemoryFileSystem();
  fs.mkdir('/workspace/first');
  fs.mkdir('/workspace/second/nested', { recursive: true });
  fs.writeFile('/workspace/second/file', bytes('expected'));
  fs.symlink('../second/nested', '/workspace/first/link');
  assert.equal(text(fs.readFile('link/../file', { cwd: '/workspace/first', root: '/workspace' })), 'expected');
  assert.equal(fs.lstat('/workspace/first/link').type, 'symlink');
  assert.equal(fs.stat('/workspace/first/link').type, 'directory');
  assert.equal(fs.readlink('/workspace/first/link'), '../second/nested');
  fs.symlink('/tmp', '/workspace/escape');
  assert.throws(() => fs.stat('/workspace/escape', { root: '/workspace' }), error('EACCES'));
  assert.throws(() => fs.stat('../tmp', { root: '/workspace' }), error('EACCES'));
  assert.throws(() => fs.stat('/tmp', { root: '/workspace' }), error('EACCES'));
  fs.symlink('b', '/workspace/a');
  fs.symlink('a', '/workspace/b');
  assert.throws(() => fs.stat('/workspace/a'), error('ELOOP'));
  assert.equal(fs.realpath('/../../workspace'), '/workspace');
});

test('creation follows a dangling symlink without replacing its dentry', () => {
  const fs = new MemoryFileSystem();
  fs.symlink('new-file', 'link');
  assert.throws(() => fs.open('link', { create: true, exclusive: true, write: true }), error('EEXIST'));
  fs.writeFile('link', bytes('created'));
  assert.equal(fs.lstat('link').type, 'symlink');
  assert.equal(text(fs.readFile('new-file')), 'created');
  fs.symlink('/tmp/new', 'outside');
  assert.throws(() => fs.writeFile('outside', bytes('x'), { root: '/workspace' }), error('EACCES'));
  fs.symlink('new-directory/', 'trailing');
  assert.throws(() => fs.writeFile('trailing', bytes('x')), error('ENOTDIR'));
});

test('symlink target trailing slashes require directories without changing regular files', () => {
  for (const target of ['plain/', '/workspace/plain/', 'alias/', 'slash-link']) {
    const fs = new MemoryFileSystem();
    fs.writeFile('plain', bytes('original'));
    fs.symlink('plain', 'alias');
    fs.symlink('plain/', 'slash-link');
    fs.symlink(target, 'link');
    const original = fs.stat('plain');
    const generation = fs.generation;
    for (const operation of [
      () => fs.stat('link'),
      () => fs.realpath('link'),
      () => fs.readFile('link'),
      () => fs.writeFile('link', bytes('replacement')),
      () => fs.open('link', { write: true, truncate: true }),
    ]) {
      assert.throws(operation, error('ENOTDIR'), target);
      assert.equal(text(fs.readFile('plain')), 'original', target);
      assert.deepEqual(fs.stat('plain'), original, target);
      assert.equal(fs.generation, generation, target);
    }
    assert.equal(fs.lstat('link').type, 'symlink', target);
    assert.equal(fs.readlink('link'), target);
  }
});

test('directory symlink targets retain suffix traversal and final nofollow behavior', () => {
  const fs = new MemoryFileSystem();
  fs.mkdir('directory/nested', { recursive: true });
  fs.writeFile('directory/file', bytes('contents'));
  fs.symlink('file', 'directory/leaf');
  fs.symlink('directory', 'alias');
  for (const [index, target] of ['directory/', '/workspace/directory/', 'alias/'].entries()) {
    const link = `link-${index}`;
    fs.symlink(target, link);
    assert.equal(fs.stat(link).type, 'directory', target);
    assert.equal(fs.realpath(link), '/workspace/directory', target);
    assert.equal(text(fs.readFile(`${link}/file`)), 'contents', target);
    assert.equal(text(fs.readFile(`${link}/nested/../file`)), 'contents', target);
    assert.equal(fs.lstat(`${link}/leaf`).type, 'symlink', target);
    assert.equal(fs.readlink(`${link}/leaf`), 'file', target);
    assert.equal(fs.lstat(`${link}/`).type, 'directory', target);
    assert.throws(() => fs.readlink(`${link}/`), error('EINVAL'), target);
    fs.writeFile(`${link}/created-${index}`, bytes('new'));
    assert.equal(text(fs.readFile(`directory/created-${index}`)), 'new', target);
  }
});

test('directory-required dangling symlink chains cannot create regular files', () => {
  for (const [target, innerTarget] of [
    ['missing/', 'unused'],
    ['inner/', 'missing'],
    ['/workspace/inner/', 'missing'],
    ['inner', 'missing/'],
  ]) {
    const fs = new MemoryFileSystem();
    fs.symlink(innerTarget, 'inner');
    fs.symlink(target, 'link');
    const original = fs.exportSnapshot();
    assert.throws(() => fs.writeFile('link', bytes('replacement')), error('ENOTDIR'), target);
    assert.throws(() => fs.open('link', { write: true, create: true }), error('ENOTDIR'), target);
    assert.throws(() => fs.stat('missing'), error('ENOENT'), target);
    assert.deepEqual(fs.exportSnapshot(), original, target);
  }
});

test('symlink target trailing slashes retain directory capability boundaries', () => {
  const fs = new MemoryFileSystem();
  fs.mkdir('directory');
  fs.symlink('directory/', 'inside');
  fs.symlink('/tmp/', 'absolute-escape');
  fs.symlink('../tmp/', 'relative-escape');
  fs.symlink('relative-escape/', 'chained-escape');
  const options = { root: '/workspace' };
  assert.equal(fs.realpath('inside', options), '/workspace/directory');
  for (const link of ['absolute-escape', 'relative-escape', 'chained-escape']) {
    assert.throws(() => fs.stat(link, options), error('EACCES'), link);
    assert.throws(() => fs.writeFile(`${link}/new`, bytes('no'), options), error('EACCES'), link);
  }
  assert.deepEqual(fs.readdir('/tmp'), []);
});

test('FS-03: dup shares offsets, pread/pwrite do not, rename retains inode', () => {
  const fs = new MemoryFileSystem();
  fs.writeFile('source', bytes('abcdef'));
  const inode = fs.stat('source').inode;
  const fd = fs.open('source', { read: true, write: true });
  const duplicate = fs.dup(fd);
  assert.equal(text(fs.read(fd, 2)), 'ab');
  assert.equal(text(fs.read(duplicate, 2)), 'cd');
  assert.equal(text(fs.pread(fd, 2, 0)), 'ab');
  assert.equal(fs.tell(duplicate), 4);
  assert.equal(fs.pwrite(duplicate, bytes('Z'), 1), 1);
  assert.equal(fs.tell(fd), 4);
  fs.rename('source', 'destination');
  assert.equal(fs.stat('destination').inode, inode);
  assert.equal(text(fs.read(fd, 100)), 'ef');
  assert.equal(text(fs.readFile('destination')), 'aZcdef');
  assert.equal(fs.seek(duplicate, -2, 'end'), 4);
  assert.equal(fs.tell(fd), 4);
  fs.close(fd);
  assert.equal(text(fs.read(duplicate, 99)), 'ef');
  fs.close(duplicate);
  assert.throws(() => fs.close(duplicate), error('EBADF'));
});

test('FS-03: unlinked open files remain usable and count against quota until close', () => {
  const fs = new MemoryFileSystem({ maxBytes: 6 });
  fs.writeFile('file', bytes('abcdef'));
  const fd = fs.open('file', { read: true, write: true });
  const inode = fs.fstat(fd).inode;
  fs.unlink('file');
  assert.throws(() => fs.stat('file'), error('ENOENT'));
  assert.throws(() => fs.writeFile('new', bytes('x')), error('ENOSPC'));
  assert.equal(text(fs.read(fd, 6)), 'abcdef');
  fs.seek(fd, 0);
  fs.write(fd, bytes('Z'));
  assert.equal(fs.fstat(fd).inode, inode);
  assert.equal(text(fs.pread(fd, 6, 0)), 'Zbcdef');
  fs.close(fd);
  assert.equal(fs.byteLength, 0);
  fs.writeFile('new', bytes('xyz'));
});

test('directory descriptors follow rename and detect unlink', () => {
  const fs = new MemoryFileSystem();
  fs.mkdir('before');
  const fd = fs.open('before', { directory: true, root: '/workspace' });
  fs.rename('before', 'after');
  assert.equal(fs.getDirectoryPath(fd), '/workspace/after');
  assert.equal(fs.fstat(fd).type, 'directory');
  fs.rmdir('after');
  assert.throws(() => fs.getDirectoryPath(fd), error('ENOENT'));
  fs.close(fd);
});

test('rename replacement preserves the destination open inode and rejects subtree cycles', () => {
  const fs = new MemoryFileSystem();
  fs.writeFile('a', bytes('a'));
  fs.writeFile('b', bytes('b'));
  const fd = fs.open('b');
  fs.rename('a', 'b');
  assert.equal(text(fs.readFile('b')), 'a');
  assert.equal(text(fs.read(fd, 1)), 'b');
  fs.close(fd);
  fs.mkdir('dir/nested', { recursive: true });
  assert.throws(() => fs.rename('dir', 'dir/nested/moved'), error('EINVAL'));
  assert.throws(() => fs.rmdir('dir'), error('ENOTEMPTY'));
  assert.throws(() => fs.unlink('dir'), error('EISDIR'));
  assert.throws(() => fs.rename('b', 'dir'), error('EISDIR'));
});

test('FS-04: readonly targets and parents, separate mounts, readonly command tree', () => {
  const fs = new MemoryFileSystem();
  fs.mountReadonly('/opt/toolchains/pinned', [
    { path: 'include', type: 'directory', mode: 0o755 },
    { path: 'include/a.h', type: 'file', mode: 0o444, data: bytes('header') },
    { path: 'alias.h', type: 'symlink', mode: 0o777, target: 'include/a.h' },
  ]);
  assert.equal(text(fs.readFile('/opt/toolchains/pinned/alias.h')), 'header');
  assert.throws(() => fs.writeFile('/opt/toolchains/pinned/include/a.h', bytes('tamper')), error('EROFS'));
  fs.symlink('/opt/toolchains/pinned/include/a.h', 'file-link');
  fs.symlink('/opt/toolchains/pinned/include', 'directory-link');
  assert.throws(() => fs.writeFile('file-link', bytes('tamper')), error('EROFS'));
  assert.throws(() => fs.writeFile('directory-link/new.h', bytes('tamper')), error('EROFS'));
  assert.throws(() => fs.unlink('directory-link/a.h'), error('EROFS'));
  assert.throws(() => fs.mkdir('directory-link/new'), error('EROFS'));
  fs.writeFile('file', bytes('data'));
  assert.throws(() => fs.rename('/workspace/file', '/tmp/file'), error('EXDEV'));
  assert.throws(() => fs.writeFile('/usr/bin/clang', bytes('replacement')), error('EROFS'));
  fs.unlink('file-link');
  assert.equal(text(fs.readFile('/opt/toolchains/pinned/include/a.h')), 'header');
});

test('readonly mounts validate the complete tree and publish nothing on failure', () => {
  const fs = new MemoryFileSystem();
  const before = fs.exportSnapshot();
  for (const entries of [
    [{ path: '../escape', type: 'file', mode: 0o444, data: bytes('x') }],
    [{ path: '/absolute', type: 'file', mode: 0o444, data: bytes('x') }],
    [{ path: 'missing/child', type: 'file', mode: 0o444, data: bytes('x') }],
    [{ path: 'escape', type: 'symlink', mode: 0o777, target: '/workspace' }],
    [{ path: 'loop', type: 'symlink', mode: 0o777, target: 'loop' }],
    [{ path: 'dup', type: 'directory', mode: 0o755 }, { path: 'dup', type: 'directory', mode: 0o755 }],
    [{ path: 'file', type: 'file', mode: 0o444, data: bytes('x') }, { path: 'file/child', type: 'directory', mode: 0o755 }],
  ]) {
    assert.throws(() => fs.mountReadonly('/opt/bad', entries), FsError);
    assert.deepEqual(fs.exportSnapshot(), before);
  }
  assert.throws(() => fs.mountReadonly('/workspace/pkg', []), error('EBUSY'));
});

test('FD-01/02: zero I/O, short reads, binary data, sparse write and append', () => {
  const fs = new MemoryFileSystem();
  const raw = new Uint8Array([0, 255, 0xe2, 0x82, 0xac, 0]);
  fs.writeFile('binary', raw);
  raw.fill(12);
  const fd = fs.open('binary', { read: true, write: true });
  assert.equal(fs.read(fd, 0).length, 0);
  assert.equal(fs.tell(fd), 0);
  assert.deepEqual(fs.read(fd, 3), new Uint8Array([0, 255, 0xe2]));
  assert.deepEqual(fs.read(fd, 100), new Uint8Array([0x82, 0xac, 0]));
  assert.equal(fs.read(fd, 1).length, 0);
  fs.seek(fd, 8);
  fs.write(fd, new Uint8Array());
  assert.equal(fs.fstat(fd).size, 6);
  fs.write(fd, new Uint8Array([42]));
  assert.deepEqual(fs.pread(fd, 4, 5), new Uint8Array([0, 0, 0, 42]));
  fs.ftruncate(fd, 2);
  assert.equal(fs.tell(fd), 9);
  fs.close(fd);
  const append = fs.open('binary', { write: true, append: true });
  fs.write(append, new Uint8Array());
  assert.equal(fs.tell(append), 0);
  fs.write(append, new Uint8Array([3]));
  fs.seek(append, 0);
  fs.write(append, new Uint8Array([4]));
  assert.deepEqual(fs.readFile('binary'), new Uint8Array([0, 255, 3, 4]));
  fs.pwrite(append, new Uint8Array([8]), 0);
  assert.deepEqual(fs.readFile('binary'), new Uint8Array([8, 255, 3, 4]));
  fs.close(append);
});

test('quotas and malformed operations cannot truncate existing bytes', () => {
  const fs = new MemoryFileSystem({ maxBytes: 4, maxInodes: new MemoryFileSystem().inodeCount + 1 });
  fs.writeFile('file', bytes('abcd'));
  const original = fs.readFile('file');
  assert.throws(() => fs.writeFile('file', bytes('overflow')), error('ENOSPC'));
  assert.throws(() => fs.writeFile('other', bytes('')), error('ENOSPC'));
  assert.throws(() => fs.truncate('file', 5), error('ENOSPC'));
  assert.deepEqual(fs.readFile('file'), original);
  const readOnly = fs.open('file');
  assert.throws(() => fs.write(readOnly, bytes('x')), error('EBADF'));
  assert.throws(() => fs.seek(readOnly, -1), error('EINVAL'));
  assert.throws(() => fs.pread(readOnly, -1, 0), error('EINVAL'));
  assert.throws(() => fs.open('file', { truncate: true }), error('EINVAL'));
  fs.close(readOnly);
  const copy = fs.readFile('file');
  copy.fill(0);
  assert.deepEqual(fs.readFile('file'), original);
});

test('FS-05/06: snapshot lease blocks edits, normal/nonzero commit applies complete diff', () => {
  const fs = new MemoryFileSystem();
  fs.writeFile('source', bytes('source'));
  fs.writeFile('removed', bytes('old'));
  const inode = fs.stat('source').inode;
  const before = fs.generation;
  const lease = fs.acquireSnapshot();
  assert.throws(() => fs.writeFile('source', bytes('editor')), error('EBUSY'));
  assert.throws(() => fs.mkdir('busy'), error('EBUSY'));
  assert.throws(() => fs.open('source'), error('EBUSY'));
  assert.throws(() => fs.acquireSnapshot(), error('EBUSY'));
  assert.equal(text(fs.readFile('source')), 'source');
  const worker = MemoryFileSystem.fromSnapshot(lease.snapshot);
  worker.writeFile('source', bytes('changed by guest'));
  worker.writeFile('new', bytes('produced before exit 1'));
  worker.unlink('removed');
  assert.equal(text(fs.readFile('source')), 'source');
  lease.commit(worker.exportSnapshot());
  assert.equal(text(fs.readFile('source')), 'changed by guest');
  assert.equal(text(fs.readFile('new')), 'produced before exit 1');
  assert.throws(() => fs.stat('removed'), error('ENOENT'));
  assert.equal(fs.stat('source').inode, inode);
  assert.equal(fs.generation, before + 1);
  assert.throws(() => lease.commit(worker.exportSnapshot()), error('ECONFLICT'));
  lease.discard();
  fs.writeFile('source', bytes('editor can continue'));
});

test('FS-05: crash/cancel discard and malformed/readonly diff leave original data intact', () => {
  const fs = new MemoryFileSystem();
  fs.writeFile('source', bytes('original'));
  fs.mountReadonly('/opt/pkg', [{ path: 'tool', type: 'file', mode: 0o555, data: bytes('trusted') }]);
  for (let i = 0; i < 2; i++) {
    const lease = fs.acquireSnapshot();
    const worker = MemoryFileSystem.fromSnapshot(lease.snapshot);
    worker.writeFile('source', bytes('private output'));
    lease.discard();
    lease.discard();
    assert.equal(text(fs.readFile('source')), 'original');
  }
  const before = fs.exportSnapshot();
  const lease = fs.acquireSnapshot();
  const tampered = structuredClone(lease.snapshot);
  tampered.entries.find(entry => entry.path === '/opt/pkg/tool').data = bytes('tampered');
  assert.throws(() => lease.commit(tampered), error('EROFS'));
  assert.deepEqual(fs.exportSnapshot(), before);
  assert.throws(() => fs.writeFile('source', bytes('still busy')), error('EBUSY'));
  lease.discard();
  fs.writeFile('source', bytes('recovered'));
});

test('snapshot admission and parsing reject host handles, malformed trees, quota and mount edits', () => {
  const fs = new MemoryFileSystem();
  fs.writeFile('file', bytes('data'));
  const fd = fs.open('file');
  assert.throws(() => fs.acquireSnapshot(), error('EBUSY'));
  fs.mountReadonly('/opt/pkg', []);
  assert.deepEqual(fs.read(fd, 4), bytes('data'));
  fs.close(fd);
  const snapshot = fs.exportSnapshot();
  const mutate = (fn) => { const copy = structuredClone(snapshot); fn(copy); return copy; };
  for (const invalid of [
    mutate(value => value.entries.push(value.entries[0])),
    mutate(value => value.entries.push({ path: '/workspace/../escape', type: 'directory', mode: 0o755 })),
    mutate(value => value.entries.push({ path: '/workspace/file/child', type: 'directory', mode: 0o755 })),
    mutate(value => value.mounts[0].readonly = false),
    mutate(value => value.entries.find(entry => entry.path === '/workspace/file').data = 'wrong type'),
  ]) assert.throws(() => MemoryFileSystem.fromSnapshot(invalid), FsError);
  assert.throws(() => MemoryFileSystem.fromSnapshot(snapshot, { maxBytes: 3 }), error('ENOSPC'));
  const lease = fs.acquireSnapshot();
  const edited = structuredClone(snapshot);
  edited.mounts.find(mount => mount.path === '/workspace').readonly = true;
  assert.throws(() => lease.commit(edited), error('EROFS'));
  lease.discard();
});

test('snapshot-preserved descriptions keep inode identity, dup offsets and append flags', () => {
  const fs = new MemoryFileSystem();
  fs.mkdir('dir'); fs.writeFile('dir/log', bytes('old'));
  const fd = fs.open('dir/log', { read: true, write: true, snapshot: 'preserve' });
  const dup = fs.dup(fd), appender = fs.open('dir/log', { write: true, append: true, snapshot: 'preserve' });
  const directory = fs.open('dir', { directory: true, snapshot: 'preserve' });
  const inode = fs.fstat(fd).inode;
  assert.equal(text(fs.read(dup, 1)), 'o');
  const lease = fs.acquireSnapshot();
  const guest = MemoryFileSystem.fromSnapshot(lease.snapshot);
  guest.writeFile('dir/log', bytes('changed')); guest.rename('dir', 'moved');
  assert.equal(text(fs.pread(fd, 20, 0)), 'old', 'private changes are not visible before commit');
  assert.throws(() => fs.write(fd, bytes('x')), error('EBUSY'));
  assert.throws(() => fs.ftruncate(fd), error('EBUSY'));
  assert.throws(() => fs.acquireLive(), error('EBUSY'));
  assert.throws(() => fs.open('dir/log', { snapshot: 'preserve' }), error('EBUSY'));
  lease.commit(guest.exportSnapshot());
  assert.equal(fs.fstat(fd).inode, inode);
  assert.equal(fs.tell(dup), 1, 'dup still shares the open description');
  assert.equal(text(fs.read(fd, 2)), 'ha');
  assert.equal(fs.tell(dup), 3);
  assert.equal(fs.getDirectoryPath(directory), '/workspace/moved');
  fs.write(appender, bytes('!'));
  assert.equal(text(fs.readFile('moved/log')), 'changed!');
  for (const handle of [fd, dup, appender, directory]) fs.close(handle);
  fs.unlink('moved/log');
  assert.equal(fs.byteLength, 0, 'published reference counts release after the final close');
});

test('snapshot removal of an open linked inode conflicts without publishing any changes', () => {
  const fs = new MemoryFileSystem();
  fs.writeFile('log', bytes('before'));
  const fd = fs.open('log', { read: true, write: true, snapshot: 'preserve' });
  const before = fs.exportSnapshot(), lease = fs.acquireSnapshot();
  const guest = MemoryFileSystem.fromSnapshot(lease.snapshot);
  guest.writeFile('log', bytes('private')); guest.unlink('log'); guest.writeFile('new', bytes('private'));
  assert.throws(() => lease.commit(guest.exportSnapshot()), error('ECONFLICT'));
  assert.deepEqual(fs.exportSnapshot(), before);
  assert.equal(text(fs.pread(fd, 20, 0)), 'before');
  assert.throws(() => fs.write(fd, bytes('blocked')), error('EBUSY'));
  // Closing the last host reference during a lease makes namespace removal safe.
  fs.close(fd); lease.commit(guest.exportSnapshot());
  assert.throws(() => fs.stat('log'), error('ENOENT'));
  assert.equal(text(fs.readFile('new')), 'private');
});

test('snapshot commits account for previously unlinked retained descriptors and reject resurrection', () => {
  const fs = new MemoryFileSystem({ maxBytes: 10 });
  fs.writeFile('held', bytes('123456'));
  const fd = fs.open('held', { snapshot: 'preserve' }), inode = fs.fstat(fd).inode;
  fs.unlink('held');
  const lease = fs.acquireSnapshot(), guest = MemoryFileSystem.fromSnapshot(lease.snapshot);
  guest.writeFile('new', bytes('12345'));
  assert.throws(() => lease.commit(guest.exportSnapshot()), error('ENOSPC'));
  assert.equal(fs.byteLength, 6); assert.equal(text(fs.pread(fd, 6, 0)), '123456');
  const reused = structuredClone(lease.snapshot);
  reused.entries.push({ inode, path: '/workspace/resurrected', type: 'file', mode: 0o644, data: bytes('x') });
  assert.throws(() => lease.commit(reused), error('ECONFLICT'));
  guest.writeFile('new', bytes('1234')); lease.commit(guest.exportSnapshot());
  assert.equal(fs.byteLength, 10); assert.equal(text(fs.pread(fd, 6, 0)), '123456');
  fs.close(fd); assert.equal(fs.byteLength, 4);
});

test('discard keeps snapshot-preserved handles usable and invalid policies cannot create files', () => {
  const fs = new MemoryFileSystem();
  fs.writeFile('log', bytes('original'));
  const fd = fs.open('log', { read: true, write: true, snapshot: 'preserve' });
  fs.seek(fd, 3);
  const lease = fs.acquireSnapshot(), guest = MemoryFileSystem.fromSnapshot(lease.snapshot);
  guest.writeFile('log', bytes('private')); lease.discard(); lease.discard();
  assert.equal(text(fs.read(fd, 2)), 'gi');
  fs.write(fd, bytes('!')); assert.equal(text(fs.readFile('log')), 'origi!al');
  fs.close(fd);
  assert.throws(() => fs.open('invalid', { write: true, create: true, snapshot: 'anything' }), error('EINVAL'));
  assert.throws(() => fs.stat('invalid'), error('ENOENT'));
});

test('snapshot inode quota includes retained unlinked handles until their final close', () => {
  const fs = new MemoryFileSystem({ maxInodes: new MemoryFileSystem().inodeCount + 2 });
  fs.writeFile('held', bytes('x'));
  const fd = fs.open('held', { snapshot: 'preserve' }); fs.unlink('held');
  const lease = fs.acquireSnapshot(), guest = MemoryFileSystem.fromSnapshot(lease.snapshot);
  guest.writeFile('one', bytes('1')); guest.writeFile('two', bytes('2'));
  assert.throws(() => lease.commit(guest.exportSnapshot()), error('ENOSPC'));
  assert.equal(text(fs.read(fd, 1)), 'x');
  assert.throws(() => fs.stat('one'), error('ENOENT'));
  fs.close(fd); lease.commit(guest.exportSnapshot());
  assert.equal(text(fs.readFile('one')), '1');
  assert.equal(text(fs.readFile('two')), '2');
});

test('cwd-relative creation and directory moves keep canonical paths snapshot-representable', () => {
  const fs = new MemoryFileSystem();
  const longDirectory = `/workspace/${'a'.repeat(4000)}`;
  fs.mkdir(longDirectory);
  const before = fs.exportSnapshot();
  const longName = 'b'.repeat(200);
  assert.throws(() => fs.writeFile(longName, bytes('x'), { cwd: longDirectory }), error('EINVAL'));
  assert.throws(() => fs.mkdir(longName, { cwd: longDirectory }), error('EINVAL'));
  assert.throws(() => fs.symlink('target', longName, { cwd: longDirectory }), error('EINVAL'));
  assert.throws(() => fs.open(longName, { cwd: longDirectory, create: true, write: true }), error('EINVAL'));
  assert.deepEqual(fs.exportSnapshot(), before);
  const deep = Array(100).fill('d').join('/');
  fs.mkdir(`/workspace/x/${deep}`, { recursive: true });
  fs.mkdir(`/workspace/y/${deep}`, { recursive: true });
  fs.writeFile('/workspace/moved', bytes('file'));
  assert.throws(() => fs.rename('/workspace/x', `/workspace/y/${deep}/x`), error('EINVAL'));
  assert.throws(() => fs.rename('/workspace/moved', `${longDirectory}/${longName}`), error('EINVAL'));
  assert.equal(fs.stat(`/workspace/x/${deep}`).type, 'directory');
  assert.equal(text(fs.readFile('/workspace/moved')), 'file');
  fs.rename('/workspace/x', `/workspace/y/${Array(20).fill('d').join('/')}/x`);
  const lease = fs.acquireSnapshot();
  const worker = MemoryFileSystem.fromSnapshot(lease.snapshot);
  lease.commit(worker.exportSnapshot());
});

test('independent filesystems never share mutable bytes or inode namespaces', () => {
  const first = new MemoryFileSystem();
  first.writeFile('same', bytes('first'));
  const second = MemoryFileSystem.fromSnapshot(first.exportSnapshot());
  second.writeFile('same', bytes('second'));
  assert.equal(text(first.readFile('same')), 'first');
  assert.equal(text(second.readFile('same')), 'second');
  second.unlink('same');
  assert.equal(text(first.readFile('same')), 'first');
});

test('snapshot commit preserves renamed directory/file identities and gives replacement paths new identities', () => {
  const fs = new MemoryFileSystem();
  fs.mkdir('tree');
  fs.writeFile('tree/child', bytes('original'));
  fs.writeFile('replaced', bytes('replacement destination'));
  const directory = fs.stat('tree').inode;
  const child = fs.stat('tree/child').inode;
  const replaced = fs.stat('replaced').inode;
  const lease = fs.acquireSnapshot();
  const guest = MemoryFileSystem.fromSnapshot(lease.snapshot);
  assert.equal(guest.stat('tree/child').inode, child);
  guest.rename('tree', 'moved');
  guest.mkdir('tree');
  guest.rename('moved/child', 'replaced');
  guest.writeFile('moved/new', bytes('new file'));
  lease.commit(guest.exportSnapshot());
  assert.equal(fs.stat('moved').inode, directory);
  assert.equal(fs.stat('replaced').inode, child);
  assert.notEqual(fs.stat('tree').inode, directory);
  assert.notEqual(fs.stat('moved/new').inode, replaced);
  assert.equal(new Set(fs.exportSnapshot().entries.map((entry) => entry.inode)).size, fs.inodeCount);
});

test('snapshot inode allocation never reuses removed IDs across restores, commits or mounts', () => {
  const fs = new MemoryFileSystem();
  fs.writeFile('removed', bytes('old'));
  const retired = fs.stat('removed').inode;
  fs.unlink('removed');
  const lease = fs.acquireSnapshot();
  const guest = MemoryFileSystem.fromSnapshot(lease.snapshot);
  guest.writeFile('temporary', bytes('temporary'));
  const temporary = guest.stat('temporary').inode;
  assert.ok(temporary > retired);
  guest.unlink('temporary');
  lease.commit(guest.exportSnapshot());
  fs.mountReadonly('/opt/toolchain', [{ path: 'file', type: 'file', mode: 0o444, data: bytes('tool') }]);
  assert.ok(fs.stat('/opt/toolchain/file').inode > temporary);
  const existing = fs.stat('/opt/toolchain/file').inode;
  fs.writeFile('later', bytes('later'));
  assert.ok(fs.stat('later').inode > existing);
  assert.equal(fs.stat('/opt/toolchain/file').inode, existing);
});

test('snapshot decoder rejects missing, duplicate, invalid and exhausted inode identities', () => {
  const fs = new MemoryFileSystem();
  const snapshot = fs.exportSnapshot();
  for (const mutate of [
    (value) => { delete value.entries[0].inode; },
    (value) => { value.entries[0].inode = value.entries[1].inode; },
    (value) => { value.entries[0].inode = 0; },
    (value) => { value.entries[0].inode = -1; },
    (value) => { value.entries[0].inode = 1.5; },
    (value) => { value.entries[0].inode = Number.MAX_SAFE_INTEGER; },
    (value) => { delete value.nextInode; },
    (value) => { value.nextInode = value.entries.at(-1).inode; },
    (value) => { value.nextInode = Number.MAX_SAFE_INTEGER + 1; }
  ]) {
    const invalid = structuredClone(snapshot); mutate(invalid);
    assert.throws(() => MemoryFileSystem.fromSnapshot(invalid), error('EINVAL'));
  }
});

test('snapshot commit rejects recycled identities, type/mount changes and readonly identity substitution', () => {
  const fs = new MemoryFileSystem();
  fs.writeFile('retired', bytes('old')); const retired = fs.stat('retired').inode; fs.unlink('retired');
  fs.writeFile('file', bytes('current'));
  fs.mountReadonly('/opt/pkg', [{ path: 'tool', type: 'file', mode: 0o444, data: bytes('trusted') }]);
  const lease = fs.acquireSnapshot();
  for (const mutate of [
    (value) => { value.entries.find((entry) => entry.path === '/workspace/file').inode = retired; },
    (value) => { const entry = value.entries.find((entry) => entry.path === '/workspace/file'); entry.type = 'directory'; delete entry.data; },
    (value) => { value.entries.find((entry) => entry.path === '/workspace/file').path = '/tmp/file'; },
    (value) => { value.entries.find((entry) => entry.path === '/opt/pkg/tool').inode = value.nextInode++; }
  ]) {
    const tampered = structuredClone(lease.snapshot); mutate(tampered);
    assert.throws(() => lease.commit(tampered), FsError);
    assert.equal(text(fs.readFile('file')), 'current');
  }
  lease.discard();
});

test('readonly package closure publishes every mount in one generation with stable existing identities', () => {
  const fs = new MemoryFileSystem(); fs.writeFile('user', bytes('workspace'));
  const inode = fs.stat('user').inode; const generation = fs.generation;
  fs.mountReadonlyPackages([
    { path: '/opt/toolchains/one', entries: [{ path: 'a', type: 'file', mode: 0o444, data: bytes('one') }] },
    { path: '/opt/toolchains/two', entries: [{ path: 'b', type: 'file', mode: 0o555, data: bytes('two') }] }
  ]);
  assert.equal(text(fs.readFile('/opt/toolchains/one/a')), 'one');
  assert.equal(text(fs.readFile('/opt/toolchains/two/b')), 'two');
  assert.equal(fs.generation, generation + 1); assert.equal(fs.stat('user').inode, inode);
  assert.throws(() => fs.writeFile('/opt/toolchains/one/a', bytes('changed')), error('EROFS'));
  assert.throws(() => fs.unlink('/opt/toolchains/two/b'), error('EROFS'));
  const before = fs.exportSnapshot(); fs.mountReadonlyPackages([]); assert.deepEqual(fs.exportSnapshot(), before);
});

test('invalid second package leaves no first mount, namespace, allocation or generation changes', () => {
  const fs = new MemoryFileSystem(); fs.writeFile('user', bytes('workspace'));
  const before = fs.exportSnapshot();
  const good = { path: '/opt/toolchains/one', entries: [{ path: 'a', type: 'file', mode: 0o444, data: bytes('one') }] };
  for (const bad of [
    { path: '/opt/toolchains/two', entries: [{ path: '../escape', type: 'file', mode: 0o444, data: bytes('bad') }] },
    { path: '/opt/toolchains/two', entries: [{ path: 'link', type: 'symlink', mode: 0o777, target: '/workspace/user' }] },
    { path: '/opt/toolchains/two', entries: [{ path: 'missing/child', type: 'file', mode: 0o444, data: bytes('bad') }] },
    { path: '/opt/toolchains/one/nested', entries: [] }
  ]) {
    assert.throws(() => fs.mountReadonlyPackages([good, bad]), FsError);
    assert.deepEqual(fs.exportSnapshot(), before);
    assert.throws(() => fs.stat('/opt/toolchains'), error('ENOENT'));
  }
});

test('combined readonly package quotas are checked before any package is published', () => {
  const packages = [
    { path: '/opt/one', entries: [{ path: 'a', type: 'file', mode: 0o444, data: bytes('one') }] },
    { path: '/opt/two', entries: [{ path: 'b', type: 'file', mode: 0o444, data: bytes('two') }] }
  ];
  for (const options of [{ maxBytes: 5 }, { maxInodes: 13 }]) {
    const fs = new MemoryFileSystem(options); const before = fs.exportSnapshot();
    assert.throws(() => fs.mountReadonlyPackages(packages), error('ENOSPC'));
    assert.deepEqual(fs.exportSnapshot(), before);
  }
});

test('resolved create and relocated subtree respect absolute path budgets', () => {
  const fs = new MemoryFileSystem();
  const deep = '/workspace/' + Array(127).fill('d').join('/');
  fs.mkdir(deep, { recursive: true });
  const snapshot = fs.exportSnapshot();
  assert.throws(() => fs.mkdir('extra', { cwd: deep }), { code: 'EINVAL' });
  assert.deepEqual(fs.exportSnapshot(), snapshot);
  fs.mkdir('/workspace/tree/child', { recursive: true });
  const before = fs.exportSnapshot();
  const parent = deep.slice(0, -2);
  assert.throws(() => fs.rename('/workspace/tree', parent + '/tree'), { code: 'EINVAL' });
  assert.deepEqual(fs.exportSnapshot(), before);
  assert.doesNotThrow(() => MemoryFileSystem.fromSnapshot(fs.exportSnapshot()));
});

test('snapshot and readonly validation preserve inode timestamps', () => {
  const fs = new MemoryFileSystem(); fs.writeFile('file', bytes('data'));
  const snapshot = fs.exportSnapshot();
  const entry = snapshot.entries.find((e) => e.path === '/workspace/file');
  entry.mtimeMs = 123; entry.ctimeMs = 456;
  const restored = MemoryFileSystem.fromSnapshot(snapshot);
  assert.equal(restored.stat('file').mtimeMs, 123); assert.equal(restored.stat('file').ctimeMs, 456);
  assert.deepEqual(restored.exportSnapshot(), snapshot);
  entry.mtimeMs = -1; assert.throws(() => MemoryFileSystem.fromSnapshot(snapshot), { code: 'EINVAL' });
  const lease = restored.acquireSnapshot();
  const result = structuredClone(lease.snapshot); result.entries.find((e) => e.path === '/').mtimeMs++;
  assert.throws(() => lease.commit(result), { code: 'EROFS' }); lease.discard();
});

test('mkdir of the root, "." or ".." reports EEXIST once the path resolves', () => {
  const fs = new MemoryFileSystem();
  fs.mkdir('/workspace/a', { recursive: true });
  for (const [path, options] of [['/', {}], ['.', { cwd: '/workspace' }], ['/workspace/..', {}], ['a/.', { cwd: '/workspace' }], ['/workspace/a/../a/..', {}]])
    assert.throws(() => fs.mkdir(path, options), error('EEXIST'), path);
  assert.throws(() => fs.mkdir('/missing/..'), error('ENOENT'));
  assert.throws(() => fs.mkdir('/workspace/missing/.'), error('ENOENT'));
  fs.writeFile('/workspace/file', bytes('x'));
  assert.throws(() => fs.mkdir('/workspace/file/.'), error('ENOTDIR'));
  // An existing entry wins over a read-only parent, as on Linux; a new one does not.
  for (const path of ['/workspace', '/workspace/', '/opt', '/usr/bin']) assert.throws(() => fs.mkdir(path), error('EEXIST'), path);
  assert.throws(() => fs.mkdir('/new-top-level'), error('EROFS'));
  // Recursive creation through an absolute path still starts at the root.
  fs.mkdir('/workspace/x/y', { recursive: true });
  assert.equal(fs.stat('/workspace/x/y').type, 'directory');
});

test('rename preserves the modification time of the moved inode and requires a directory for a trailing slash', () => {
  const fs = new MemoryFileSystem();
  fs.writeFile('source', bytes('unchanged'));
  fs.setTimes('source', { mtimeMs: 123 });
  const before = fs.stat('source');
  for (const [from, to] of [['source', 'source/'], ['source/', 'source'], ['source/', 'source/']]) {
    assert.throws(() => fs.rename(from, to), error('ENOTDIR'));
  }
  assert.deepEqual(fs.stat('source'), before);
  fs.mkdir('destination');
  fs.rename('source', 'destination/moved');
  const after = fs.stat('destination/moved');
  assert.equal(after.inode, before.inode);
  assert.equal(after.mtimeMs, 123);
  assert.equal(after.ctimeMs, fs.stat('destination').mtimeMs);
  fs.setTimes('destination', { mtimeMs: 456 });
  fs.rename('destination/', 'renamed/');
  assert.equal(fs.stat('renamed').mtimeMs, 456);
  assert.equal(fs.stat('renamed/moved').mtimeMs, 123);
});

test('granting execute permission preserves file contents and mtime', () => {
  const fs = new MemoryFileSystem();
  fs.writeFile('out', bytes('program'));
  fs.setTimes('out', { mtimeMs: 1000 });
  const version = fs.captureFileVersion('out');
  assert.equal(fs.grantExecutable(version), true);
  assert.equal(fs.stat('out').mode, 0o755);
  assert.equal(fs.stat('out').mtimeMs, 1000);
  assert.equal(text(fs.readFile('out')), 'program');
  assert.equal(fs.grantExecutable(version), false);
});

test('synchronous generation snapshots include the published write metadata', () => {
  const fs = new MemoryFileSystem();
  fs.writeFile('entry', bytes('before'));
  fs.setTimes('entry', { mtimeMs: 123 });
  let snapshot, version;
  fs.onGenerationChange(() => {
    snapshot = fs.exportSnapshot();
    version = fs.captureFileVersion('entry');
  });
  fs.writeFile('entry', bytes('after'));
  assert.deepEqual(snapshot, fs.exportSnapshot());
  assert.equal(version, fs.captureFileVersion('entry'));
});

test('an open inode records the status change when its last name is removed', t => {
  t.mock.method(Date, 'now', () => 1000);
  for (const operation of ['unlink', 'replace', 'rmdir']) {
    const fs = new MemoryFileSystem();
    if (operation === 'rmdir') fs.mkdir('entry');
    else fs.writeFile('entry', bytes('original'));
    const fd = fs.open('entry');
    const before = fs.fstat(fd);
    Date.now.mock.mockImplementation(() => before.ctimeMs + 10);
    if (operation === 'unlink') fs.unlink('entry');
    else if (operation === 'rmdir') fs.rmdir('entry');
    else { fs.writeFile('next', bytes('replacement')); fs.rename('next', 'entry'); }
    assert.equal(fs.fstat(fd).nlink, 0);
    assert.equal(fs.fstat(fd).ctimeMs, before.ctimeMs + 10);
    assert.equal(fs.fstat(fd).mtimeMs, before.mtimeMs);
    fs.close(fd);
  }
});
