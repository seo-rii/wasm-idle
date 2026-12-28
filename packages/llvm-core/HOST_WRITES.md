# Recording native JS and TypeScript writes to Wasm memory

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

- Indexed assignments, arithmetic and bitwise compound assignments, and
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
- The tool leaves logical assignments, destructuring targets, parameter
  defaults, class field initializers, computed declaration names and optional
  method calls uninstrumented. Aliases of built-in methods,
  other realms, library internals, native I/O and uncompiled modules can
  bypass observation. For known I/O completions, call `host.changed` with
  the exact destination and byte count.
- Use standard built-ins and unmodified native views. Each generated module
  accepts one observer at a time. Detach it before reuse. Reacquire views
  after memory growth. A worker in a different JS realm needs its own
  instrumentation and reporting channel.
