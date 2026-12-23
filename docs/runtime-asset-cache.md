# Persistent runtime asset cache

wasm-idle can retain verified compiler, runtime, debugger and language-server downloads across
page reloads. It stores binary bodies in **CacheStorage**, with SHA-256, version references and
LRU metadata in **IndexedDB**. This cache does not use localStorage for binaries or store user
programs, stdin, execution state, credentials or mutable Wasm instances. The Gleam runner keeps
the modules it compiles from a user program in a separate CacheStorage cache; see
[Storage outside this cache](#storage-outside-this-cache).

This is separate from the in-memory compiler and compiled-program caches owned by
`createRuntimeSession`. Session `clear()`, language changes and `dispose()` do not delete the
persistent asset cache. Persistent bytes avoid downloading again; they do not eliminate Wasm
compilation, decompression or interpreter initialization.

## Configuration

The cache is enabled by default and downloads lazily. Importing the package never downloads
all languages. Configure defaults once in the browser before creating sessions or LSP workers:

```ts
import { configureRuntimeAssetCache, createRuntimeSession } from 'wasm-idle';

configureRuntimeAssetCache({
	enabled: true,
	maxBytes: 512 * 1024 * 1024,
	maxEntryBytes: 128 * 1024 * 1024,
	maxEntries: 4096,
	storageReserveBytes: 64 * 1024 * 1024,
	eviction: 'lru',
	namespace: 'my-editor'
});

const session = createRuntimeSession(
	{ rootUrl: '/runtime-assets/' },
	{ persistentCache: { maxBytes: 256 * 1024 * 1024 } }
);
const panel = session.createBinding();
const sandbox = await panel.load('PYTHON');
await sandbox.load('print("hello")', false, [], { persistentCache: false });
```

Use `configureRuntimeAssetCache(false)` to disable persistent reads and writes globally.
Use `persistentCache: false` in session/binding options or a `load`, `run`, or `execute` call
to disable them at that scope. A `run`/`execute` override does not change the following
execution's policy. A direct `load` supplies the worker's initialization policy and the baseline
for its later lazy downloads until the next load.
This does **not** disable the browser's ordinary HTTP cache or existing in-memory caches.
`configureRuntimeAssetCache({})` resets the global defaults. A later `{ enabled: true }`
explicitly re-enables caching; changing only a byte budget does not undo an earlier `false`.

Precedence is global defaults, shared `runtimeAssets.persistentCache`, runtime-specific
configuration (where supported), binding/session options, then function options. For example,
`runtimeAssets.python.persistentCache` can differ from `runtimeAssets.clang.persistentCache`.
LSP creation options and LLDB session options also accept `persistentCache`.
Worker startup receives a serializable policy snapshot. Changing global configuration does
not retroactively reconfigure an already initialized independent worker.

| Option                | Default                   | Meaning                                                  |
| --------------------- | ------------------------- | -------------------------------------------------------- |
| `enabled`             | `true`                    | Persistent reads and writes allowed                      |
| `maxBytes`            | 512 MiB                   | Stored binary body budget per namespace                  |
| `maxEntryBytes`       | 512 MiB                   | Largest individually cacheable body                      |
| `maxEntries`          | 4096                      | Maximum distinct content hashes                          |
| `storageReserveBytes` | 64 MiB                    | Leave estimated origin quota headroom                    |
| `eviction`            | `'lru'`                   | Evict oldest bodies; `'none'` skips new writes when full |
| `namespace`           | `'wasm-idle'`             | Isolate independently managed cache owners               |
| `version`             | wasm-idle release version | Reference label; does not replace SHA verification       |

Byte limits exclude browser implementation overhead and IndexedDB metadata. Other storage on
the same application origin shares the browser quota. Quota estimates are advisory, not a
reservation. A zero byte/entry budget bypasses storage. Oversized assets still load subject to
the runtime's independent execution/download limits; they simply are not persisted.

## Version pinning and storage lifetime

The generated release lock records expected asset hashes and compressed/logical byte lengths.
Cache hits are checked against the expected hash before use. Versions can reference the same
content-addressed body without making duplicate copies. URL, redirect, MIME and size-validation
policies remain part of loader eligibility: a permissive loader does not vouch for a stricter one.
Generated artifacts also record the reader's current version on a verified cache hit. Clearing
the version that originally generated a body therefore preserves a newer version's reference.

Storage belongs to the **application's origin**, not the asset CDN's origin. Two applications
on different origins cannot share this cache. CacheStorage, IndexedDB and Web Locks must be
available; blocked/private-mode storage, missing APIs, corruption and quota failures fall back
to the normal verified download path. A corrupt metadata record is dropped when it is next
listed; it does not disable writes for the rest of the namespace. Integrity mismatches still fail
rather than accepting unverified bytes. Concurrent tabs coordinate storage updates using a
namespace-scoped lock.

`loadPersistentRuntimeAsset`, `readPersistentRuntimeAsset`, and `writePersistentRuntimeAsset`
snapshot and validate the receipt before asynchronous work. A malformed digest, byte count or
identity rejects with `TypeError`, including when storage is disabled or unavailable.
`loadPersistentRuntimeAsset` verifies downloaded bytes before returning them, even when storage
is disabled or unavailable, and rejects with an integrity error on a mismatch.
`writePersistentRuntimeAsset` verifies only bytes it is about to store: when storage is disabled
or unavailable, or the body exceeds the byte budget, it returns `false` without checking them.
A loader that downloads bytes itself and then calls the write helper must verify them separately,
or use the load helper instead.

Calls wait up to 30 seconds for the namespace lock, so a load queued behind another tab's or
call's storage work does not miss and download again. Once the lock is held, each storage
attempt has a three-second deadline covering database/cache opening, body reads, verification,
metadata transactions and quota estimation. A lock or storage timeout becomes a cache miss;
caller cancellation rejects with the caller's reason. Body readers are cancelled without waiting
indefinitely for their cancellation promise, and active IndexedDB transactions are aborted. The
load callback still owns its network deadline and cancellation.

CacheStorage writes/deletes cannot be cancelled. When one stalls, the caller still returns at
the deadline, but the callback retains the namespace lock until that native mutation settles.
No later mutation or metadata publication is allowed from that expired operation. Other tabs
or calls fall back to cache misses after waiting 30 seconds for the lock. Once a lock wait has
expired, later calls in the same context wait at most three seconds until the lock is granted
again, so a stalled holder does not add the full wait to both the read and the write of every
load. A subsequent writer removes orphaned bodies after the lock becomes available. This deliberately prevents an old
write from racing a new writer or version cleanup; it does not promise recovery of a browser
storage API that never settles at all.

The browser may evict best-effort data. Persistence is an explicit host action, never an automatic
permission request:

```ts
import {
	getRuntimeAssetCacheStats,
	clearRuntimeAssetCache,
	pruneRuntimeAssetCache,
	requestRuntimeAssetCachePersistence
} from 'wasm-idle';

const stats = await getRuntimeAssetCacheStats(); // available, bytes, entries, versions, quota
const persisted = await requestRuntimeAssetCachePersistence(); // browser may return false
await clearRuntimeAssetCache({ version: 'old-release' }); // keeps bodies another version uses
await pruneRuntimeAssetCache(); // enforce current limits, remove orphaned bodies
await clearRuntimeAssetCache(); // this namespace only; never other applications' caches
```

Management operations respect `enabled: false` too. To explicitly delete while global caching
is disabled, pass `clearRuntimeAssetCache({ cache: { enabled: true } })`.

## Explicit downloads and prefetch

Custom byte loaders can use the same storage with trusted, caller-supplied receipts:

```ts
import { fetchPinnedRuntimeAsset, prefetchRuntimeAssets } from 'wasm-idle';

const asset = { url: wasmUrl, receipt: { sha256: expectedSha256, bytes: expectedBytes } };
await prefetchRuntimeAssets({ assets: [asset], concurrency: 2, signal });
const bytes = await fetchPinnedRuntimeAsset({ ...asset, signal });
```

These helpers require an absolute HTTP(S) URL and a full exact-URL response, omit credentials,
reject redirects and partial responses, enforce bounds, and verify the expected digest.
`prefetchRuntimeAssets` returns `{ completed, stored, skipped }`. Disabled/unavailable storage
skips downloads. `stored` counts accepted hits/writes at processing time, not guaranteed future
retention. Prefetch is for the paired pinned loader; it does not initialize a language, traverse
an import graph, or bypass another loader's stricter validation policy.

Producer adapters can use `createRuntimeAssetCacheBackend(options)` from `@wasm-idle/core`
or `wasm-idle`. It returns receipt-keyed `read(identity, signal?)` and
`write(identity, bytes, signal?)` methods bound to an immutable policy snapshot. Create the
backend for the operation whose options it represents. The structural contract lets a producer
accept it without importing Core. Nested Workers use the producer's explicit MessagePort bridge,
not functions inside `postMessage` or a mutable, process-wide fetch interceptor.

## Integration boundaries

The shared verified preflight/byte loaders, Clang/Python/TeaVM asset bridge, LLVM streaming
compiler path, static-runtime preflights, LSP verified asset loaders, and LLDB/WAMR loaders use
this cache. Explicitly provided integrity receipts remain authoritative. Custom base URLs or
custom loaders are not treated as a stock release merely because filenames match.

The cache guarantees only that the bytes it stores and returns match their receipts. Checking an
uncached network download is the loader's job: the load and pinned-fetch helpers always verify,
while a loader that relies on `writePersistentRuntimeAsset` alone gets no check when storage is
disabled, unavailable or skipped. A `.gz` file that a host sends with `Content-Encoding: gzip`
reaches the loader decompressed; it is checked and stored under the receipt's logical hash. The
asset bridge does not store other responses that arrive with `Content-Encoding`.

TinyGo's exact profile-pinned gzip toolchain payloads, JSON manifests and root archive also use
the cache. Its probes for a logical file URL are answered from the pinned gzip delivery; other
query variants retain their native fetch/fallback behavior. Lisp caches its raw manifest only with a byte-level `manifestReceipt`; a canonical
manifest fingerprint alone is not a raw-byte SHA. The stock Lisp configuration supplies the
receipt from the release lock, while custom distributions must provide their own.

Rust's inner compiler Worker and OCaml's nested native-tool Workers receive an explicit,
receipt-authorized MessagePort cache bridge. Their compiler, sysroot, preload and runtime-pack
byte loaders retain their existing integrity and download-limit checks on both network and
cached paths. Host `load`/`run` policies are captured per operation; an opt-out does not become
sticky for later executions. Custom distributions need their own trusted receipts.

### Files that a runtime downloads itself

Some producers load files with native `import()`, `importScripts()`, `XMLHttpRequest` or a nested
Worker, which do not pass through a loader. Their host prepares these files instead:

- `loadLockedRuntimeAsset` reads one release file through the cache.
- `importLockedRuntimeModule` imports a release module and its dependencies from Blob URLs.
  `runtime-module-graph.generated.ts` lists each module's imports and hash, so no JavaScript is
  parsed in the browser. `import.meta.url` keeps the release URL.
- `createLockedRuntimeWorker` starts a release Worker whose listed files come from the cache.

A file takes this path only when the release lock describes it below the asset root and its bytes
match. Otherwise, as for a rebuilt or custom distribution, a content security policy without
`blob:`, or a disabled cache, the runtime loads its original URL. Before a Worker uses Blob URLs,
`supportsBlobWorkers` starts a tiny one to check that `worker-src`, `script-src` and `connect-src`
permit them.

A language server uses the release lock only when the host passes `rootUrl`. A runtime-specific
`baseUrl` or `moduleUrl` below that root is then cached as well.

This is **not an all-language offline mode**. `import()`, `importScripts()` and Worker startup are
not globally intercepted, and application bootstrap still requires network access. These files are
not stored:

- Octave's library files (about 1,100 small `.m` files), which the interpreter requests one at a
  time when a program first uses them. Its script and Wasm are stored.
- Python LSP's `pyodide-lock.json`, because a distribution may customize it. A wheel is stored
  only when that lock names the release file's digest.

Unpinned custom assets are not persisted. No service worker is registered
or installed by this feature. The playground app registers its own service worker for
cross-origin isolation and compressed runtime files; see
[Deploying the playground](deployment.md#service-worker-fallback).

## Storage outside this cache

The Gleam runner (`scripts/runtime-workers/wasm-gleam-runner-worker.js`, published as
`static/wasm-gleam/runner-worker.js`) compiles the user's program and workspace modules to
JavaScript and writes the generated modules to the CacheStorage cache
`wasm-idle-dynamic-modules-v1`, under `__wasm_idle_dynamic_modules__/<project>/` URLs beside the
Gleam runtime directory. The playground service worker answers `import()` requests for those URLs
from that cache. The runner deletes the entries when the run finishes, but a Worker that is
terminated mid-run, for example by cancellation, can leave them in CacheStorage. This storage is
not part of the persistent asset cache: it has no receipts, budget or namespace, and
`configureRuntimeAssetCache(false)` and `clearRuntimeAssetCache()` do not affect it.

## Updating the release lock

After changing verified static assets, run `pnpm run assets:lock` and review the generated lock and
module graph along with the asset changes. A module that a host imports with
`importLockedRuntimeModule` must be listed in `scripts/generate-runtime-module-graph.mjs`. `pnpm run check:assets-lock` detects version or content drift.
`pnpm run page:build` regenerates and checks it after preparing static assets, and npm release
preparation (`scripts/release-npm.mjs`) regenerates it after version synchronization.
The generated source is shipped in `@wasm-idle/core`, not fetched from an
untrusted remote manifest at runtime.

### Preparing the complete release lock inputs

The release lock describes ignored compiler payloads as well as tracked files.
A fresh or selectively prepared checkout must restore those inputs before its
full lock check. `pnpm run check:assets-lock` now audits every required physical
delivery and lists all missing or corrupt paths, their pinned lengths/hashes and
preparation groups, rather than stopping at the first missing Clang binary.
A raw identity file does not replace a required gzip or layer delivery.

Run `pnpm run prepare:assets-lock` to restore missing groups with the existing
receipt-pinned preparers, then verify the entire existing lock. Preparation
checks available storage before downloading, refuses to overwrite corrupt
existing files, isolates producer outputs and generated version modules, and
publishes only absent files already named in the committed graph. It materializes
only gzip aliases that the frozen graph already declares, checking both raw and
encoded receipts. It never regenerates the lock or delivery indexes and does not
run a general compression pass that could change unrelated direct assets.

For a separate prepared asset tree, invoke
`node scripts/runtime-asset-lock-inputs.mjs /path/to/static --prepare` and later
`node scripts/runtime-asset-lock-inputs.mjs /path/to/static --check`. Copy the
existing committed metadata and present delivery files there first. Checks remain
offline; downloads occur only with the explicit prepare command. Unknown runtime
groups need their own pinned sync step and are reported as manual preparation.

Prepare the current graph **before** intentionally updating runtime assets.
After the update, `pnpm run assets:lock` generates the new lock; review that change
with the corresponding payload changes, then run the strict full check. The
preparation command is for reproducing the existing graph, not repinning a
changed payload or accepting new producer output automatically.
