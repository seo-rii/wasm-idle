# Recording native JS and TypeScript writes to Wasm memory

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
