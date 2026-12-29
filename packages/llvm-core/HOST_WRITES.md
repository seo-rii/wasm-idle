# Recording native JS and TypeScript writes to Wasm memory

## Original typed arrays in an ordinary browser

Use `loadBrowserWriter` with a trusted JS or TypeScript module in a development
tab or Worker. Pass source text, a `File`, or a same-origin `URL`. Supply the
TypeScript compiler from your development build, or load the local
`typescript/lib/typescript.js` as a classic script first. The loader does
not add the compiler to the normal playground bundle.

```js
import { loadBrowserWriter } from './scripts/browser-host-writes.mjs';

const writer = await loadBrowserWriter(
	'export function edit(a: Int32Array) { a[98763] = 123; a[98763] = 7; a[99111] = 42; }',
	{ typescript: ts }
);
let release;
try {
	await recordClangOperators(options, {
		...request,
		hostImports(_write, host) {
			release = writer.observeHostWrites(host);
			return {
				native: {
					touch(p) {
						writer.edit(new Int32Array(host.buffer(), p, 100000));
					}
				}
			};
		}
	});
} finally {
	release?.();
}
```

The argument can be an original view saved earlier. The loader instruments
write expressions as the module loads. It leaves the array and its
prototypes intact. The journal receives the touched byte range immediately
after each supported store. A restoration can therefore appear in history
without changing the final value. No polling, buffer snapshot or wrapper is
needed on this path. Ordinary indexed assignment has no standard event
hook in [ECMAScript](https://tc39.es/ecma262/multipage/ordinary-and-exotic-objects-behaviours.html#sec-typedarraysetelement).
For a function loaded earlier, use [sparse checkpoints](#direct-assignments-in-an-already-loaded-script).

Use a context whose script policy permits local module blob URLs. The
loader executes the supplied code with that context's permissions. It does
not load user workspace files automatically. Bind the observer before
calling an exported function. Top-level code runs at import time, before
binding. Literal relative imports and `import.meta.url` use the input URL
or `options.baseURL` for text and files. Imported dependencies run normally,
without instrumentation. Computed dynamic import URLs should be absolute.
The optional `signal` cancels fetching before evaluation.

With a built llvm-core, the local Clang assets and Chromium installed,
run `node scripts/test-operator-browser-writes.mjs` at the workspace root.
For a single offline ES module with TypeScript included, run the following
from the same directory. The output folder also contains the licenses.

```sh
node scripts/build-operator-browser-writer.mjs
node scripts/test-operator-browser-writes.mjs node_modules/.cache/operator-browser-writer/browser-host-writes.mjs
```

In this build, omit the `typescript` option and any extra compiler script.
The test exercises a real tab and a dedicated Worker with a C++ vector of
100,000 elements. The expected history contains three writes, two
candidate elements and one final delta.

## Direct assignments in an already loaded script

For a saved JS function that assigns through a raw typed array, use
[`observeBrowserWrites`](scripts/browser-write-checkpoints.mjs). It works in
a window, a Worker or Node. The module has no compiler dependency. Use
the observer as `observeHostPages` in a `recordClangOperators` request.
The function, its aliases and their prototypes stay intact.

```js
import { observeBrowserWrites } from './scripts/browser-write-checkpoints.mjs';

const observer = observeBrowserWrites((ranges) => [ranges[0] + 4 * 99111], {
	resolveIndex: (ranges, i) => ranges[0] + 4 * (98000 + i)
});
const release = observer.expose();
try {
	await recordClangOperators(options, { ...request, observeHostPages: observer });
} finally {
	release();
}
```

This example uses a 100,000-element int buffer. The first callback sees
the layout as triples of byte start, exclusive end and scalar width, and
the arguments to the current host call. It returns fixed **byte offsets**.
Those words are compared on import entry and return, including JSPI
settlement. Leave out `expose` and `resolveIndex` for this path alone.
For direct use outside the host, call
`const finish = observer.begin(memory, layout, args)`, run the existing
function and call `finish()` once. Rows contain byte offset, width, low
bits and high bits as unsigned 32-bit words.

To see transient changes within a call, set a
[conditional breakpoint](https://developer.chrome.com/docs/devtools/javascript/breakpoints)
in your own running lesson. Use `globalThis.__operatorCheckpoint?.()` at
executable locations after the assignments. The callback always returns
false. Where a computed subarray index `at` is in scope, use
`globalThis.__operatorCheckpoint?.(at)` **before** its assignment as well.
The example above maps `at` into a subarray starting at element 98000.
Each checkpoint drains the preceding destination, then arms the new one.
Only one dynamic baseline and the fixed selections are kept. Return
`undefined` from `resolveIndex` for a location outside the intended region.
The callback receives layout, current numeric index and import arguments.

For automated tests use a fresh DevTools session for the same page and
one exact, already loaded script URL. Install before executing the host
call. The optional `indexName` is a single local identifier. Omit it for
fixed offsets. Optional `startLine` and exclusive `endLine` are zero-based.

```js
import { installWriteBreakpoints } from './scripts/browser-write-breakpoints.mjs';

const session = await page.context().newCDPSession(page);
try {
	const points = await installWriteBreakpoints(session, new URL('/writer.js', page.url()), {
		indexName: 'at'
	});
	try {
		await runLesson();
	} finally {
		await points.remove();
	}
} finally {
	await session.detach();
}
```

On Node, `observeLoadedWrites` from
[`node-write-breakpoints.mjs`](scripts/node-write-breakpoints.mjs) uses
a private inspector session in the calling thread. It takes the URL of an
already imported local file, a selection function and the same options,
including `resolveIndex`. Pass its `observer` to the recorder or call
`observer.begin` directly. Always `await close()` on the returned session.
Run `node packages/llvm-core/scripts/test-loaded-writers.mjs` from the
workspace root to exercise four Workers with the same page. Each edits
and restores 128 locations. Two follow local indices and two use lists.

A checkpoint reports a changed value at an observation boundary. It
carries `checkpointObserved: true`, `sampled: true`, `writer: 0`,
`exact: false` and `ordered: false`. The browser exposes only certain
executable locations. A same-value store, an intervening overwrite, an
unavailable local or a change and restoration between hits can be invisible.
Changes at several selected addresses in one interval have no known order.
The cost of each hit scales with the fixed selection plus one computed
destination. Breakpoints affect timing. No timer scans the buffer and no
code is reloaded. There is no general callback for an arbitrary raw store
in a browser. See [TypedArraySetElement in ECMAScript](https://tc39.es/ecma262/multipage/ordinary-and-exotic-objects-behaviours.html#sec-typedarraysetelement).

From the workspace root, run `node scripts/test-operator-browser-checkpoints.mjs`
for the control with breakpoints off, on and removed. With staged Clang
assets, run `node scripts/test-operator-browser-guest.mjs`. Its original
function makes 257 visible assignments to a C++ vector, restoring 128
elements and changing one. The recorder visits 100,000 elements once,
then sends a single final element.

## Original indexed writes in Windows x64 Node

Use this optional local adapter for a host function that already
has native aliases. It catches direct assignments such as `words[i] = 42`
without compiling the writer, replacing its arrays or patching JS built-ins.
It requires a dedicated Windows x64 Node process and private wasm32 memory.
The browser playground cannot install native page protections.

From `packages/llvm-core`, install matching Node headers with node-gyp and
build with clang++ and the Windows C++ SDK. The build uses the running
Node version and writes only to the local dependency cache. Rebuild after
updating Node. Tested with Node 24 on Windows x64.

```powershell
node-gyp install --ensure
node scripts/build-page-watch.mjs
```

You can also give the script the absolute path to the versioned SDK directory
containing `include/node` and `x64/node.lib`, followed by the path to
`clang++.exe`. The adapter is a development tool in this checkout. It is
not part of the browser bundle or installed by the published package.

```js
import { createRequire } from 'node:module';
const { observeHostPages } = createRequire(import.meta.url)(
	'./node_modules/.cache/operator-page-watch/capture.node'
);

function edit(words, i) {
	words[i] = 138;
	words[i] = 7;
	words[99111] = 42;
}

await recordClangOperators(options, {
	...request,
	observeHostPages,
	hostImports(_write, host) {
		return {
			native: {
				touch(base) {
					edit(new Int32Array(host.buffer(), base, 100000), 98763);
				}
			}
		};
	}
});
```

If the C++ vector starts filled with 7, **Write history** contains all
three observations. Only element 99111 has a different final value. Test
the adapter and the actual C++ example after staging the browser compiler.

```powershell
pnpm exec vitest run runtime/clang/test/operator-page-watch.test.ts
pnpm exec vitest run runtime/clang/test/operator-steps.test.ts -t "untouched"
```

For asynchronous work, return the promise from a normal host import. On
engines with WebAssembly JSPI the recorder keeps the pages protected until
that promise settles, drains the samples and then lets the guest resume.
For example, the host can save an alias in one import and use it in another.

```js
let saved;
function save(p) {
	saved = new Int32Array(host.buffer(), p, 100000);
}
async function finish() {
	await new Promise((resolve) => setImmediate(resolve));
	saved[98763] = 123;
	await Promise.resolve();
	saved[98763] = 7;
	saved[99111] = 42;
	return 19;
}
return { native: { save, finish } };
```

Use this code inside `hostImports(_write, host)`. Supply the plain function
so the recorder can install the JSPI wrapper. An existing opaque
`WebAssembly.Suspending` object cannot be intercepted. Work scheduled for
after the promise settles falls outside the protected call. The recorder
restores protection on rejection, cancellation via the runtime signal, close
and Node Worker shutdown. Native promises returned by another JS realm on
the same thread are awaited as well. Calls on different private memories
may overlap in one event loop or in separate Workers.

The observer only protects pages containing live ranges. Independent sessions
may also use disjoint regions of the same private memory on the owning
thread. Leave at least one unprotected page between their page runs so an
unaligned store cannot span two owners. They can close in either order.
Re-entry into a single journal and overlapping or adjacent page reservations
are rejected. A gap keeps its original protections.

The adapter pins V8's backing store and temporarily uses
[read-only pages](https://learn.microsoft.com/en-us/windows/win32/api/memoryapi/nf-memoryapi-virtualprotect)
during each host import. A write fault supplies the address. The handler
lets the original instruction complete, rearms protection, and records
the element at the fault and changes within the contiguous store footprint.
It checks at most 78 bytes including the edges of two partially touched
elements. It never scans the vector or polls a timer. The recorder drains
these samples on return from the host function. Entries carry
`pageObserved: true` and `exact: false`. This is the value immediately
after a machine instruction. One JS operation can produce several entries.
An unchanged value at a fault can indicate a same-value write or an attempted
write. An optimized-away assignment produces no machine write.

Use trusted JS running on the owning thread in this scope. Avoid other
native debuggers, re-entry into the guest, additional native writers,
memory growth, kernel I/O into the protected buffer and shared memory. An OS call that requires
a writable destination can fail on a protected page. The supported writes
are ordinary CPU stores of up to 64 contiguous bytes. Hardware scatter and
other non-contiguous writes are outside this contract.
The first 131,072 observations fit in the recording history. After overflow the adapter groups further
destinations by page and returns only affected ranges and omission counts.
The final values remain available. Exceptions restore permissions before
returning to JS. When this mode is active
`host.rawView` makes no snapshot and does no periodic checking. Writes
after the import completes have no page observer.

Choose one observer per host operation. Do not also enable
`observeNativeMethods`, report the same write through another adapter, or
supply the page backend to browser workers.

## Shared Windows pages and unmodified workers

The same optional addon exports two additional observers. Each takes the
same live byte ranges as `observeHostPages` and works with private or shared
wasm32 memory. Use one observer per host call. Use the checkout helper
`selectHostWrites` to pick positions inside large buffers.

```js
import { createRequire } from 'node:module';
import { selectHostWrites } from './scripts/select-host-writes.mjs';
const { observeHostWords, observeHostLines } = createRequire(import.meta.url)(
	'./node_modules/.cache/operator-page-watch/capture.node'
);

const observer = selectHostWrites(observeHostWords, (ranges) => {
	const base = ranges[0]; // Start of the first live buffer, in bytes
	return [base + 4 * 98763, base + 4 * 99111];
});
await recordClangOperators(options, { ...request, observeHostPages: observer });
```

The selector receives a copy of the layout metadata, in triples of byte
start, exclusive end and stride. Return live byte addresses. An empty
selection skips observation for the call. Duplicate slots coalesce.
Unsupported layouts fail before the import runs.

- **Data breakpoints** use `observeHostWords` on each participating Worker.
  For private Wasm memory, selecting more than four locations automatically
  uses the selected page runs and reports `pageObserved`. You can also
  pass `observeHostPages` directly to `selectHostWrites`.
  For a single shared virtual address range, Windows x64 supports
  [four hardware data breakpoints](https://learn.microsoft.com/en-us/visualstudio/debugger/using-breakpoints)
  per thread. Larger requests fail before changing any page permissions.
  Use JS statement checkpoints, distinct writer views, or recorded atomic
  operands for larger sets. Each 1, 2, 4 or 8 byte aligned word can overlap other
  writers' addresses. A helper briefly pauses the requesting thread at
  registration and teardown to install and restore its own debug registers.
  Use a dedicated thread with no active native debugger. No page is made
  read-only and no recording lock spans an application store. Each hit
  reads the word after the instruction, even for a same-value write.
  A competing thread may already have overwritten it. A single operation
  such as `Atomics.add` can trigger multiple hits during retries. A hit
  is evidence of a write access, not a count of successful JS assignments.
  Replay marks these entries `wordObserved` with `exact: false`.
- **Cache-line changes** use `observeHostLines` on the observing side only.
  Other Workers can write through existing aliases with no callbacks.
  The selector expands the requested element to its live part of a 64-byte
  line. `observeHostLines.lineCapacity` reports the session budget from
  the system's logical processor count. Each active line uses a native
  waiting thread. A request over budget fails before reading the data.
  No time slicing across targets is used. Setup waits for all selected lines to be armed before
  invoking the host or returning from `begin`. This handshake only runs at
  startup. The writing code never waits for an acknowledgment.
  A CPU with 64-byte WAITPKG support is required.
  [UMONITOR and UMWAIT](https://cdrdv2-public.intel.com/782151/253667-sdm-vol-2b.pdf#page=726)
  let the observer sleep without a polling timer. The observer verifies
  selected values after wakes and on close. Interrupts and OS time limits
  can also wake it. Repeated immediate returns without a change cause the
  observer to yield and eventually fail the session, avoiding a busy loop. It can miss short-lived or same-value stores and cannot
  identify the writer. The samples carry `lineObserved: true`,
  `sampled: true`, `writer: 0` and `ordered: false`.

The same C++ header, `scripts/operator-line-observer.h`, can observe a
stable read-only local mapping with no JavaScript or debugger in either
process. Call `LineObserver::open` with sorted live ranges, a sink and its
context. The sink runs on the observing threads. Close on the owning
thread before unmapping or retiring the supplied data. A physical cache
line shared with a different writable mapping can wake the observer even
when its virtual address differs. The observer does not open other processes.

For a standalone Worker, use the native session directly. The callback
form also works for synchronous operations. Memory and the selected
elements must stay live until the session is closed.

```js
const done = observeHostWords.begin(memory, Float64Array.of(4096, 4100, 4, 4108, 4112, 4));
try {
	writeThroughSavedAlias();
} finally {
	const hits = done(); // Groups of byte offset, width, low bits and high bits
}
```

To see hits in the main debugger **while Workers are still running**, create
one `host.worker(base, lengthInBytes)` port per participating Worker. Send
it along with the shared Wasm memory via structured clone. In that Worker,
pass it as the third argument to `begin`.

```js
const done = observeHostWords.begin(memory, Float64Array.of(p, p + 4, 4), port);
try {
	writeThroughSavedAlias();
} finally {
	done();
}
```

The native sink publishes into the recorder's existing shared queue
after each hit. Use the same third argument with the `begin` method returned by
`selectHostWrites` to publish sparse selections. Each participating Worker
configures only its own breakpoints.
Use the same byte stride as the live collection. The debugger drains
published hits at the next step, labelled with the port's writer ID.
Closing a published session returns an empty array. Releasing a range
invalidates its ports even if later allocations reuse those addresses.
Keep each watch within its live range and close it in the owning Worker.

The debugger uses an assignment arrow for a known operand and “observed
as” for post-access samples. In a race the thread that triggered a data
breakpoint can differ from the thread that supplied the value read there.
Neither mode resolves a global store order for independent
threads. Line delivery order can differ from instruction order even on
one writer. Unselected locations remain outside these observation modes.

## Continuous Windows recordings

In **Operator** mode, expand **External write log** inside the existing
debugger and choose one or more completed `.opwrites` files. Switch files
to change writers. Previous, next, the slider and a 1-based write number
move independently of the main expression. The viewer keeps each
writer's place. It reads the header, footer and at most 256 rows at the
selected position using local file slices. Files stay on the device.

Build these standalone Windows x64 examples in `packages/llvm-core/scripts`
with a Windows SDK and a C++17 compiler. Supply new file names for every
run. The writer creates the file and never replaces an existing one.

```powershell
clang++ -std=c++17 -O2 record-external-writes.cpp -o writer.exe
.\writer.exe loop.opwrites
clang++ -std=c++17 -O2 record-mapped-writes.cpp -o mapped.exe
.\mapped.exe even.opwrites odd.opwrites
clang++ -std=c++17 -O2 record-thread-writes.cpp -o threads.exe
.\threads.exe a.opwrites b.opwrites c.opwrites d.opwrites
```

Use [`operator-write-stream.h`](scripts/operator-write-stream.h) in a
participating writer. The following modes address different sharing cases.

- [`PageRecording`](scripts/record-external-writes.cpp) installs one
  page watch on a dedicated view. An ordinary loop then writes the same
  element one million times, restores zero and stores zero again. The
  optional second argument is an existing local lesson mapping name with
  the `Local\StepLab-` prefix. The owning process can keep its original
  view. Ensure the mapping is at least 400,000 bytes.
- [`MappedRecording<T>`](scripts/record-mapped-writes.cpp) opens a dedicated
  virtual view for each thread of the same physical mapping. Pass a new
  path, an open mapping handle, an aligned file offset, element count and
  an optional vector of zero-based element indices. An empty vector
  selects the whole array. There is no four-address or cache-line budget.
  Each writer uses the returned pointer. The example changes and restores
  interleaved words in the same 4 KiB page, 65,536 records per writer.
- [`WriteStream::store`](scripts/record-thread-writes.cpp) records a
  lock-free integral atomic store's operand even if several threads
  overwrite the same virtual addresses. Its byte offsets are relative to
  the array passed to `store`. The memory order defaults to relaxed.
  Release and sequentially consistent stores can also be requested.
  Check the supplied index against your array bounds. Four threads each
  write 100,000 times to 256 locations spanning 64 lines.

Page recordings require ordinary, naturally aligned, one-element CPU
stores of the specified width. Keep the spans and the allocation alive
through close. Each protected virtual page belongs to exactly one writer.
The fault supplies the destination. Only that element is read after the
instruction, including when the same value was written. Use separate
elements for reliable page samples. A competing overwrite through another
mapping can win before the sample. Vectorized, bulk, unaligned, masked,
kernel and device writes fall outside this scalar contract. The recording
cannot recover a store removed by optimization.

Each file has one owner thread. Check open, each explicit store and close.
The recorder uses two 2,048-row buffers and a file thread. When storage
falls behind the producer waits for space. This changes timing and needs
disk space proportional to the recording. There is no polling or global
store lock. The file is independent of the 131,072-entry inline replay.
A clean close seals the recording. The reader rejects partial sizes,
missing footers and inconsistent counts and validates each requested row.
It makes no claim about the order between different files. An external
process using its own unobserved mapping supplies no such history.
A reader-side hardware wake alone cannot reconstruct overwritten values.

The little-endian format uses a 32-byte header (`OPWRITE1`, 32-bit header
size, row size, process and thread IDs, 64 reserved zero bits), 24-byte
rows (64-bit byte offset and raw bits, 32-bit width and evidence) and a
16-byte footer (`OPEND001` and a 64-bit row count). Evidence 1 is an
operand, 2 a page sample, 3 a hardware data breakpoint sample. The UI
shows the unsigned bits and hexadecimal representation. No process
attachment or live address access is required for replay.

Run `node scripts/test-operator-write-stream.mjs [path-to-clang++]` from
the workspace root to compile all three examples and compare every record
with the expected destination and bits through the debugger's file reader.

## Already loaded code in a recording worker

Set `observeNativeMethods: true` alongside `hostImports` in the request
passed to `recordClangOperators`. This option is for a dedicated, disposable
JavaScript worker or isolated Node process. It is off by default and
rejects browser window contexts. Use trusted modules with standard built-ins.

```js
await recordClangOperators(options, {
	...request,
	observeNativeMethods: true,
	hostImports(_write, host) {
		return {
			example: {
				touch(address) {
					const data = new DataView(host.buffer());
					data.setInt32(address, 42, true);
					data.setInt32(address, 0, true);
				}
			}
		};
	}
});
```

The recorder temporarily intercepts calls to this realm's typed array
`set`, `fill`, `copyWithin`, `reverse` and `sort`, DataView numeric setters
and Atomics store and read-modify-write methods. It restores the methods
when recording ends, including on errors. The views retain their identity.
Only the current Wasm buffer and registered destinations contribute entries.
Use integer indices and ordinary arrays or typed arrays as sources.
A failed compare-exchange produces no event. Bulk calls report their
destination once. These are post-call samples. A competing store may
intervene before the observer reads the value.

Direct indexed assignments, saved function references from before setup,
another JS realm and native I/O can bypass the method hooks. For exposed
buffers the recorder also rechecks words already written in the current
step before freezing them. An unseen, untouched offset has no such check.
Do not combine automatic and explicit reporting for the same operation.

## Loading an original file on demand in Node

With the repository development dependencies installed, pass an original
JS or TS file to `loadHostWriter`. Use a Node release with
[`module.registerHooks`](https://nodejs.org/api/module.html#moduleregisterhooksoptions).
The loader creates a fresh module instance and instruments that one file
in memory. The original file and previously imported functions are unchanged.
Relative dependencies resolve normally and are not instrumented by this call.
The loader removes its temporary hook even if import fails.

```js
import { loadHostWriter } from './scripts/instrument-host-writes.mjs';

const { edit, observeHostWrites } = await loadHostWriter('./writer.ts');
```

Use the recording setup below with these two functions in place of the
static import. This path also observes indexed assignments like
`bytes[index] = 42`. No generated file is needed.

## Building a debug module ahead of time

For a host module you build yourself, compile the **writer** with this
repository's Node tool. The views stay native. Existing references, including
references made before recording starts, keep their identity. The host
module can write to a previously unknown index without registering a window
or comparing the memory before and after a callback.

From `packages/llvm-core`, with the workspace's Node and TypeScript development
dependencies installed, create a separate debug build.

```sh
node scripts/instrument-host-writes.mjs writer.ts writer.debug.mjs
```

The source can be JS or TS. The output is an ES module with an additional
export named `observeHostWrites`. The tool compiles one file at a time.
Keep relative imports resolvable from the output location and compile every
module whose writes you need to see. The browser receives only the generated
module. The TypeScript compiler runs in Node.

The example below uses `writer.ts` as input.

```ts
export function edit(bytes: Uint8Array, index: number) {
	const original = bytes[index];
	bytes[index] = 42;
	bytes[index] = original;
}
```

Pass the recorder's host to the generated module once per recording. The host
can reuse a native view or create one from `host.buffer()` inside an
import. This returns the current memory buffer without taking a snapshot.
Only give it to trusted host code.

```js
import { edit, observeHostWrites } from './writer.debug.mjs';

let detach;
try {
	await recordClangOperators(options, {
		...request,
		hostImports(write, host) {
			detach = observeHostWrites(host);
			return {
				example: {
					touch(index) {
						edit(new Uint8Array(host.buffer()), index);
					}
				}
			};
		}
	});
} finally {
	detach?.();
}
```

The journal only retains the intersecting parts of live watched ranges.
Both assignments reach the journal synchronously, even if the second
restores the original value before the host function returns. A competing
writer can intervene before the post-write sample. These entries carry
observed values and do not establish global execution order.

## Coverage

- Indexed assignments, arithmetic, bitwise and logical compound assignments, and
  prefix or postfix increments and decrements on typed arrays. Numeric
  indices and canonical integer strings are supported. Arbitrary object
  keys are skipped to avoid repeating user-defined coercion.
- Direct calls such as `view.setInt32(offset, value, true)` on native DataViews
  and `Atomics.store(view, index, value)` with integer offsets. The observer
  runs only after a successful operation. The original expression supplies
  the value returned to the program.
- Native typed array `set` with array or typed array input, `fill`,
  `copyWithin`, `reverse` and `sort` report the destination range once.
  Use numeric offsets and bounds. Intermediate changes within one built-in
  method are not visible.
- Short-circuited logical assignments produce no hit. The tool leaves destructuring targets, parameter
  defaults, class field initializers, computed declaration names and optional
  method calls uninstrumented. Aliases of built-in methods,
  other realms, library internals, native I/O and uncompiled modules can
  bypass observation. For known I/O completions, call `host.changed` with
  the exact destination and byte count.
- Use standard built-ins and unmodified native views. Each generated module
  accepts one observer at a time. Detach it before reuse. Reacquire views
  after memory growth. A worker in a different JS realm needs its own
  instrumentation and reporting channel.
