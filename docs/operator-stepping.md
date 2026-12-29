# Operator stepping in the playground

Select C, C++ or Python, choose **Operator** beside **Debug**, enter any input in
**Preloaded stdin**, then click **Debug**. **Line** is the default. **Run** continues to
use the normal execution backend.

The debugger records one execution of the active file in a browser worker for that session.
The terminal shows its final stdout and stderr. The debugger starts at the first recorded
event. The editor highlights the source expression and the debugger shows its result,
changed locals and call stack. Selecting a caller shows that invocation's variables.
Editing the source hides the expression highlight until the source matches the recording.

| Control                           | Behavior during replay                                                                |
| --------------------------------- | ------------------------------------------------------------------------------------- |
| Previous Operator / Next Operator | Move one event, including calls and returns                                           |
| Step Over                         | Move to the next event at the same or shallower call depth                            |
| Step Out                          | Move to the event after the current invocation returns                                |
| Slider                            | Seek to a recorded event in either direction                                          |
| Continue / Run to Cursor          | Jump to the next matching line or the last event. Continue again at the end to finish |
| Stop Debug / Restart Debug        | Discard the recording or run the current source again                                 |

For example, run the following C program with input `4`.

```c
#include <stdio.h>

int fact(int n) {
    if (n <= 1) return 1;
    return n * fact(n - 1);
}

int main(void) {
    int n;
    scanf("%d", &n);
    int x = fact(n);
    int old = x++;
    printf("%d %d\n", x, old);
    return 0;
}
```

Inspect the stack inside the deepest call to see four different values of `n`.
The result of `x++` is 24 and the variable changes from 24 to 25. Stepping back
restores the recorded 24 without calling the program again.

## External write files

Expand **External write log** in the operator debugger to open one or more
local `.opwrites` files. Each file has its own position. Recorded operands,
page and breakpoint samples, anonymous memory changes, published histories
and [browser event samples](../packages/llvm-core/HOST_WRITES.md#changes-at-existing-browser-events)
have separate labels. An observer ID never identifies the writer.
Enter a write number or use the slider and arrows. Only the selected
block of up to 256 rows is read after checking the file boundaries.
This timeline is independent of the currently selected expression.
See [how to record a Windows file](../packages/llvm-core/HOST_WRITES.md#continuous-windows-recordings).

## C++ objects

Try this program in C++17 or later. It deliberately disallows copying and moving.

```cpp
struct Box {
    int x;
    Box(int n) : x(n) {}
    Box(const Box&) = delete;
    Box(Box&&) = delete;
    ~Box() {}
    Box operator+(const Box& b) const { return Box(x + b.x); }
    Box& operator+=(const Box& b) { x += b.x; return *this; }
    int& operator[](int) { return x; }
};

Box make(int n) { return Box(n); }

int main() {
    Box a(2);
    Box b = make(3);
    Box c = a + b;
    c += b;
    c[0] = 4;
}
```

- Follow `make(3)` into the constructor. Its `this`, the call result and `b` show
  the same object, `Box#2 {x=3}`. The number identifies an object within this recording.
- Inside `operator+`, inspect `this`, `b` and the caller. Step out to see the result
  `Box#3 {x=5}`. The reference returned by `c += b` still names `Box#3`, now with `x=8`.
- Step across `c[0] = 4` and back to see the member change. The explicit destructor
  runs for `c`, `b` and `a` in that order. Stepping back replays snapshots without
  invoking a constructor or destructor again.

Clang selects the overload. The recorder follows its declaration to the definition,
including member functions, out-of-class definitions and non-member friends.
Constructors stop at body entry, after member initialization. Destructor stops mark
body entry, including for temporaries. Implicit constructors use declaration
stops as described below.

A class result never goes through a by-value logging helper. The recorder links a
function's return to an observed destination, such as a local, receiver or argument.
This preserves C++17 copy elision in the example. A result with no observed destination
may show only its type. Previews include known scalar member initializers, observed
stores and simple aggregate initializers. Expand objects in Variables to inspect their recorded members. A reference used as an assignment target shows its type until the store.

## Templates and nested objects

```cpp
template<class T> T twice(T value) { return value * 2; }
template<class T> struct Point { T x = 2, y = 3; };
struct Shape { Point<int> center; };

int main() {
    Shape a;
    Shape b = a;
    b.center.x += twice(2);
    double result = twice(1.25);
}
```

Select C++17 or later. At `b.center.x += twice(2)`, expand **b**, then **center**
in Variables. Compare its `x` with `a.center.x`. Only the copy changes from 2 to 6.
Move back to inspect the earlier snapshot. The two calls have distinct frames
named `twice<int>` and `twice<double>`, with results 4 and 2.5.

The recorder uses Clang's instantiated function and class definitions. Shared
source ranges use compile-time selection when the type or integral arguments
distinguish the instantiations. Parameter packs, dependent contexts, partial
specializations, indistinguishable instantiations and library internals can be
skipped. Code with several instantiations needs C++17 or newer.

Clang-generated default, copy and move constructors for named block locals stop
at the declaration once construction completes. These steps have no invented
callee frame. Aggregate initialization is a separate operation. Compiler-generated
subobject and argument construction may have no separate stop. Reference members,
pointers, bit-fields and unions are omitted. The tree records up to eight levels
and 128 sampled fields per observation. A question mark means no initialized
value was observed. Expansion reads immutable snapshots, including after a seek.

## STL containers

In C++17 or later, expand **numbers**, **scores** and **word** in Variables.
Each tree has a size and rows identified by index or map key. Use Previous
Operator to cross a change in either direction without running the program again.

```cpp
#include <vector>
#include <map>
#include <string>
#include <iostream>

int main() {
    std::vector<int> numbers{2, 4};
    numbers[1] += 3;
    numbers.push_back(9);

    std::map<std::string, int> scores{{"kim", 3}};
    scores["kim"] += 2;
    scores["lee"] = 4;
    scores.erase("kim");

    std::string word = "cat";
    word[0] = 'b';
    word += "!";
    std::vector<int> big(1205, 7);
    big[1103] = 42;
    std::cout << numbers[1] << " " << scores.at("lee") << " " << word << '\n';
}
```

- `numbers[1] += 3` changes index 1 from 4 to 7. `push_back` creates index 2.
- `scores["lee"]` inserts a missing key with value 0 before the assignment sets it
  to 4. `erase` removes **kim**. The inspector uses const iteration, so expanding
  the tree never inserts a key. A missing entry is shown as **∅** in the change list.
- `word[0]` changes from `'c'` to `'b'`. The string preview decodes UTF-8.
  Indexed rows follow C++ byte offsets and escape non-ASCII or control bytes.
- At `big[1103] = 42`, expand **big** and **[1100 … 1149]**. Row **[1103]**
  reads 42. Previous Operator restores 7. The other ranges stay unloaded.

Supported types include `std::vector`, `std::array`, `std::deque`, `std::list`,
`std::forward_list`, `std::string`, `std::map`, `std::unordered_map`, `std::set`,
`std::unordered_set` and `std::multiset`. Maps and unique sets use key labels.
Multisets use positions so repeated values have distinct rows. Unordered containers
follow the implementation's iteration order.

The recorder follows named locals, parameters, accessible fields and nested
containers. It reads the initial state once per declaration or parameter binding
and then uses the operation selected by Clang to identify changes.

- An indexed write records the evaluated index and new value. Nested writes carry
  the path to the changed element. A subscript such as `i++` runs once. Reads and
  size queries can reuse the existing version.
- Common back insertions, removals and string appends record the new length and
  any new elements. Shrinking a sequence needs no payload for removed elements.
- Middle insertions and erasures record a position, a removal count and any
  inserted rows. A returned iterator or the adjacent node identifies the edit.
  The index splits shared blocks at the boundaries, so a shifted suffix keeps
  its original storage. Writes through observed scalar references and pointers
  use a data address and stride or a node's element address to find the row.
- For supported arithmetic ranges, Clang store callbacks remember the original
  bytes at locations written during `std::sort`, `std::stable_sort` and
  `std::reverse`. Only final differences are sent. The iterator adapter keeps
  the algorithm in the instrumented translation unit. Store callbacks add
  overhead when enabled. Sorting can still touch every element.
- For hash table growth, `rehash`, `reserve` and linked list ordering, the
  recorder compares the successor links touched by the operation. Replay joins
  the unchanged runs in their new order. This fast path checks the bundled
  libc++ node layout against actual iteration. A different layout, unsupported
  overload or unrecognized access path may require a full observation.
- A nested subscript, `at`, `front` or `back` returning a container binds the
  evaluated child to its current parent row. Supported inserts, erases, resizes,
  sorts and rehashes update that child and copy only its ancestor paths.
  A named reference can reuse the child's existing snapshot.
- For known output arguments such as `sscanf`, the caller compares individual
  destinations. For `memcpy`, `memmove`, `memset`, `fill_n` and `copy_n` with
  a raw destination pointer, it compares the declared output range.
- For other calls without an instrumented body, the recorder remembers live
  arithmetic buffers exposed by mutable pointers or references. WABT decodes
  and reassembles the linked Wasm program with observers for scalar loads,
  stores, atomic operations, bulk copies and fills. For data pointers and
  erased addresses the recorder registers contiguous owners immediately
  after their initial snapshot. For other mutable arguments it starts at
  escape. Relocation, destruction and shrinkage retire obsolete ranges.
- The step has two views. Variables show the last sampled value per element.
  **Write history** lets you move through individual observations in the
  step, including repeated values and writes that restore the original value.
  Use **Same element** to jump directly to the previous or next write at
  that index. This skips writes to other elements. In an overlap with a
  unique local sequence the slider can move backwards when you click
  **Next write to this element** because it still shows observation order.
  The recording API exposes `previousWrite` and `nextWrite` as zero-based
  indices into the same step's `writes`. Links stop at unresolved writes
  and never cross from one local overlap to another.
  Each observation has a sequence number and writer ID. Whole scalar stores
  carry their input bits. Atomic read-modify-write instructions supply the
  previous value and operands, so a failed compare-exchange adds no write.
  Bulk and partial writes can only report a sampled element value. A competing
  writer can intervene before the sample. The history retains up to 131,072
  observations per recording. Omitted entries are counted separately and
  final snapshots continue. **Verified order** means disjoint execution
  intervals or a unique sequence established by the actual return values
  of overlapping atomic operations on one word. **Order uncertain** keeps
  the stored values in observation order. **Inferred order** uses the values visible after ordinary stores, under the conditions below. **Sampled value** shows what was
  visible at the post hook. Instrumentation affects scheduling.
- The same address tracking works for small buffers, local `std::array`
  objects and contiguous containers with a custom allocator. It requires
  neither a particular allocation function nor a minimum buffer size.
- WASI `fd_read` reports only the bytes actually transferred, including
  reads that suspend via JSPI. In-process embedders can pass
  `hostImports(write, host)` to `recordClangOperators` and call
  `write(address, bytes)` from an asynchronous import. The callback writes
  a Uint8Array into a live registered range and records its span together.
  Complete the operation before the last step, for example during a JSPI
  wait. Late writes after execution and out-of-range writes are rejected.
  The playground uses preloaded stdin and does not accept host functions
  from editor text.
- `host.view(address, length)` returns a tracked byte view over a live span.
  To work with an existing typed array or DataView, use the object returned by
  `host.track(existingView)`. It can span the entire current Wasm memory, even
  when only a few elements are registered. Indexed writes, subarrays, typed
  array mutation methods and DataView setters report the destination bytes
  before returning. They require no initial copy or periodic scan. A bulk
  operation reports its destination range once. For example, this records
  both changes even if the guest never reads the value.

    ```ts
    const words = host.track(new Int32Array(memory.buffer));
    words[42000] = 19;
    words[42000] = 0;
    ```

    These objects are proxies. Use `host.rawView(address, length)` for APIs
    requiring a native Uint8Array, including browser I/O and Atomics. Pass the
    actual completed range to `host.changed(address, bytesWritten)`. Reacquire
    views after growth or relocation. Writes through the original object or
    another alias of `.buffer` bypass the proxy. The host APIs are intended
    for trusted embedders.

- For original indexed writes in an isolated Windows x64 Node process,
  pass the optional `observeHostPages` adapter to `recordClangOperators`.
  The [build and usage guide](../packages/llvm-core/HOST_WRITES.md)
  includes a C++ vector example. The adapter watches the data pages of
  private Wasm memory during host imports. On JSPI engines this includes
  writes after `await` until the returned promise settles. Return the ordinary
  function from `hostImports` and let the recorder install the suspending import.
  The adapter collects post-instruction samples without transforming the host
  code or periodically scanning the buffer. A protected page has one writer.
  Separate scopes in one private memory can cover disjoint page runs with
  a gap of at least one unprotected page. The adapter also waits for a
  native Promise returned by a different JS realm on the same thread.
  Independent Workers can observe their own private memories concurrently.
  Outside those calls, another alias has no notification mechanism.
  A standard browser does not expose the required page protections.
- For a script loaded before recording, use [browser checkpoints](../packages/llvm-core/HOST_WRITES.md#direct-assignments-in-an-already-loaded-script).
  Compare selected words at import boundaries or on existing DOM and Worker
  events without a debugger or changes to the writer. Optionally use executable
  locations in the existing script. A local index can select one computed
  destination at a time. This can miss stores between checkpoints.
- On Windows x64, `observeHostWords` switches to page watches beyond four
  private words. More than four shared words switch to anonymous line
  sampling, including when a live Worker port is used.
  [A native recording build](../packages/llvm-core/HOST_WRITES.md#recording-stores-to-the-same-virtual-addresses)
  can record actual per-thread operands at the same virtual addresses.
  [Existing append-only data](../packages/llvm-core/HOST_WRITES.md#reading-an-existing-external-history)
  can supply a complete retained series from an independent process.
  `observeHostLines` allows up to `lineCapacity` 64-byte lines based on
  the logical processor count. It needs no cooperation from the writer.
  A breakpoint reports the post-instruction observation. A line wake can
  miss a short-lived value. Neither establishes the execution order of
  simultaneous stores. See the [selection example](../packages/llvm-core/HOST_WRITES.md#shared-windows-pages-and-unmodified-workers).
- To keep native typed arrays and DataViews, see the
  [host writer guide](../packages/llvm-core/HOST_WRITES.md). Set
  `observeNativeMethods: true` in a dedicated recording worker for calls
  through built-in methods, including existing aliases. Plain `words[i] = x`
  calls no method. In Node, `loadHostWriter(file)` can instrument a local
  JS or TS file as it loads, with no preliminary build or output file.
  In a browser, `loadBrowserWriter` instruments a trusted JS or TS module
  from source text, a File or a same-origin URL at load time. Already
  executing code and unprocessed dependencies remain outside the loader.
  Indexed assignments, increments, DataView setters and `Atomics.store`
  report touched bytes synchronously through `host.wrote`. Neither a proxy
  nor a baseline copy is required, even for a view created before recording.
  An uninstrumented script, another isolate or native I/O can bypass this
  path. A raw buffer supplies no callback for those writes.
- Raw views can span any part of a live buffer. By default the recorder copies newly
  exposed bytes once, aligned to element boundaries. Overlapping views
  share their baseline. It checks both ends of each disjoint range and
  advances through up to 64 KiB per range per stop. Silent changes can
  take several stops to appear. A full pass takes as many stops as there
  are slices. A store outside those windows, a value restored before
  detection or a last-minute change can be missed. A subsequent guest
  load can also reveal changes. Use the write callback for immediate
  delivery and to avoid copying a large raw view.
- Call `host.writer()` for a distinct in-process writer. For instrumented
  workers over shared Wasm memory, create one `host.worker(address, length)`
  per writer and clone the resulting port into that worker. The entire
  range must be live, with no separate size limit. Use
  `createOperatorWorkerObserver(port, memory)` for its `wasm_idle_step.writes`
  import and set its exported `__wi_watching.value` to 1. Import the
  observer and recorder from `@wasm-idle/llvm-core/clang/operators`.
  Pass that worker's shared WebAssembly.Memory for pre- and post-store samples.
  Omitting it still permits final-value inference for the last pair of stores.
- Writers run the original scalar stores without a recorder lock. Atomic
  counters timestamp the pre- and post-hooks and reserve queue slots.
  The reader only consumes published entries. It does not wait for a worker
  to finish. A failed compare-exchange emits no write.
- For two overlapping, aligned stores with distinct values at one address,
  the surviving value can identify the last writer. For larger groups, the
  recorder compares distinct operands with stable reads immediately before
  and after stores. A pre-read can reveal a value overwritten before its
  post-hook. It cannot by itself establish the immediate predecessor.
  The recorder checks the observations against all execution intervals,
  exchange return values and the surviving word. This assumes indivisible
  writes and complete coverage at that address.
- When a group still has no unique solution, the recorder tries the
  compatible placements between observations. A missing or unstable
  initial read leaves that word unknown. A subsequent read or exchange
  can constrain it. A gap in the store history disables inference.
  The recorder tracks the outstanding instructions and the current value
  of each active address.
  The same operand at two addresses is evidence only for its own address.
  A delayed post-hook can overlap 4,096 stores to one element or to 4,096
  separate elements. A stable final read releases that element's slot.
  Two different store orders that reach the same state remain ambiguous.
  The search stops at 64 in-flight instructions or active word slots,
  8,192 states per observation or its work budget. An exhausted search
  preserves publication order. The initial distinct-value analysis at one
  address has no such window limit.
  In groups of up to eight, a write can expose
  `overlap: { count: 3, positions: [1, 2] }`.
  The positions refer to the overlapping group. For example, if only the
  last of three stores is identifiable, the first two each have positions 1
  and 2 as candidates. The slider still follows observation order.
  Contradictory records have no position or verified-order claim.
- When the overall order is unresolved, the recorder checks each element
  with at least two writes in the same mixed group. If that element has
  a single compatible sequence, the slider shows its local rank as well.
  For example, `elementOrder: { position: 2, count: 2 }` means the second
  of two writes to that element within this group. It may still occupy
  positions 2, 3 or 4 among four writes to two elements. This preserves
  observation order and leaves `ordered` false. The check operates on the
  recorded writes, even when the combined search exceeded its budget.
  All elements share a separate work budget for the additional search.
  A single write or an ambiguous local sequence has no local rank.
  A write marked `inferred` has `ordered: false` in the recording API.
  A mixed group needs a single compatible sequence across all participating
  elements, assuming indivisible writes and complete observations. This
  concerns what the recorder can observe. It cannot identify CPU retirement
  order, establish the order of arbitrary racing stores or diagnose C++
  data races. Overlapping ordinary
  stores, ambiguous value chains, an incomplete batch or a history gap can
  leave the order unresolved. Only participating writers can be compared.
  An unobserved writer can invalidate the evidence. A callback sequence
  alone cannot establish a global order of arbitrary concurrent stores.
  Worker ranges use sparse notifications. Bulk transfers and overflow use
  a dirty bitmap to check affected blocks. The playground itself does not
  start pthreads.

Each version uses a balanced tree of slices into 50-element blocks. An
individual write copies the affected slice and its index path. Previous
Operator can still reach the old version. In the 100,000-element vector test, 100 compound assignments, one plain
assignment, one increment and a push followed by a pop require one initial walk
and 103 additional element values. The test checks counts, independent of CPU speed.

The structural edit test starts with a 2,049-element vector, a three-element
forward list and an empty hash map. It checks three initial walks, ten changed
values after sorting, and the exact hash iteration order against program output
after rehashing and erasing an entry.

The nested test also calls `sscanf`, `exchange`, `swap` and bulk memory
operations. It checks four initial walks, 15 candidate output elements,
unchanged subtrees and values before and after an edit across a page boundary.

A separate test links a sibling C++ file that saves a pointer into a 100,000
element vector. It writes on both sides of that pointer and uses it again in
a later call. Replay checks seven changed values, one initial walk, no change
after a redundant write and shared storage for an untouched page.

The delayed-write test uses a 23-element vector, a 20,000-element local
array and 25,000 integers allocated with a custom allocator. The host
completes a queued write during a wait. A separate short read requests
16 bytes and returns four. Only seven candidate elements are inspected
after the three initial snapshots.

A collapsed value shows a short preview. **…** only shortens that preview.
Top-level collections with up to 16 elements include their rows inline. Other
rows are requested from the recording worker as you expand them. Use **Load more**
for a longer list, or expand ranges for collections over 500 elements. Nested
collections have their own independent pages. There is no STL-specific element
or nesting cutoff. The general Variables tree guards (64 levels and 5,000
visible nodes), compiler limits, memory and recording timeout still apply.

The change list shows up to eight changed paths. Unsupported element types
such as arbitrary user objects show **?**. Offset tracking requires a live
registered contiguous buffer. Node-based containers expose individual values.
The shared-memory tests check two independent cases. An uninstrumented
worker changes 19 to 91 in an exposed window. The frozen sample stays
19, then the following boundary detects 91 before any guest read.
Two instrumented workers each perform 80 atomic exchanges near the end of
an 80,000-byte range. The first worker delays publication until the second
worker has published its exchange. Each returned value must equal the
preceding recorded operand. Tests also cover ambiguous overlaps and a
restoration at a distant index through a tracked view. The raw-view test covers 199,999 bytes, overlapping ranges, delayed
detection, a silent restoration following a notified write and shrinkage.
The mixed-address check enumerates 369,600 schedules for four stores to two
elements. It compares 28,000 distinct sets of visible reads against the
compatible store orders. Exactly 7,776 have one solution. For all others,
the test compares every position displayed by the recorder with the full set
of possible positions. A second test releases four Wasm workers together
and holds back their post-hooks until all four ordinary stores complete.
The two surviving words constrain the writers to six possible sequences.
None of the four stores has a unique global position. All four have a unique
rank on their own element. A separate test holds back 130 callbacks on 65
elements. The first element has two indistinguishable writes. The other 64
have a unique local order opposite to callback order.

## Implementation and limits

- The operator binding uses the existing terminal and debug controller. It forwards
  pause events, scopes and breakpoints. When the recording has container pages,
  the worker serves them until the session ends. Ordinary trace and LLDB sessions
  skip recording.
- `recordClangOperators` in `@wasm-idle/llvm-core/clang/operators` uses the configured Clang
  distribution. The playground supplies WABT. SDK hosts that bundle this entry point
  or trace linked memory accesses should install the optional peer `wabt@^1.0.39`.
  The recorder can precompile leading includes to exclude system declarations
  from the JSON AST. It then instruments a copy of the active file and compiles at
  `-O0`. A Wasm import records values independently of stdout. A scope cleanup hook
  pops each invocation on return, including early returns. The unmodified compiler
  handles short-circuiting. UTF-8 byte offsets are converted to editor UTF-16 offsets.
- C and C++ support ordinary function definitions in the active file, recursion,
  common scalar parameters and locals, integer input via `scanf` and `std::cin`,
  built-in operators and ordinary user-defined C++ classes. C++ operator mode
  links workspace siblings using the normal compilation rules. Only the active
  file receives source-level steps. Complex templates, macros, constant evaluation, implicit
  conversions, indirect calls and writes through aliases can be missed. Instrumentation
  can affect overload resolution, evaluation order or compilation. The C-family recorder
  limits source to 48,000 bytes, compiler output to 4 MiB, sites to 1,024 and
  nested calls to 128.
- Python uses the existing Pyodide loader and Python AST. Simple assignments,
  indexing, arithmetic, comparisons, calls and loop variables are recorded.
  Boolean chains are observed as a single result. Complex values are abbreviated.
  Python snapshots retain up to 64 names per frame and cap total frame previews.
- Recording has a 60-second timeout and a default 4,000-event limit. Check the
  trace limit indicator before interpreting the last event. A completed recording
  can be inspected without a time limit. Replay supports plain line breakpoints.
  Use line mode for live terminal input and backend-specific debugging features.
  Execute trusted code only. Replay cannot undo external effects.

## Verification

With the usual browser compiler assets staged, run the llvm-core operator tests and
the replay unit tests from the project root.

```sh
pnpm --filter @wasm-idle/llvm-core exec vitest run runtime/clang/test/operator-steps.test.ts
pnpm exec vitest run src/routes/operatorReplay.test.ts
```

To check the actual UI, start a playground with its Clang and Pyodide assets and
point the browser test at it. The test uses the repository's Chromium resolver.

```sh
WASM_IDLE_BROWSER_URL=http://localhost:5173/wasm-idle/ \
WASM_IDLE_RUN_REAL_BROWSER_OPERATORS=1 \
pnpm exec vitest run src/lib/playground/operator.playwright.test.ts
```
