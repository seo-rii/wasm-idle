# Operator stepping in the playground

Select C, C++ or Python, choose **Operator** beside **Debug**, enter any input in
**Preloaded stdin**, then click **Debug**. **Line** is the default. **Run** continues to
use the normal execution backend.

The debugger records one execution of the active file in a disposable browser worker.
The terminal shows its final stdout and stderr. The debugger starts at the first recorded
event. The editor highlights the source expression and the debugger shows its result,
changed locals and call stack. Selecting a caller shows that invocation's variables.
Editing the source hides the expression highlight until the source matches the recording.

| Control | Behavior during replay |
| --- | --- |
| Previous Operator / Next Operator | Move one event, including calls and returns |
| Step Over | Move to the next event at the same or shallower call depth |
| Step Out | Move to the event after the current invocation returns |
| Slider | Seek to a recorded event in either direction |
| Continue / Run to Cursor | Jump to the next matching line or the last event. Continue again at the end to finish |
| Stop Debug / Restart Debug | Discard the recording or run the current source again |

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
body entry, including for temporaries. Implicit or defaulted special members without
a source body have no separate step.

A class result never goes through a by-value logging helper. The recorder links a
function's return to an observed destination, such as a local, receiver or argument.
This preserves C++17 copy elision in the example. A result with no observed destination
may show only its type. Previews include known scalar member initializers, observed
stores and simple aggregate initializers. They omit unobserved fields and nested
objects. A reference used as an assignment target shows its type until the store.

## Implementation and limits

- The operator binding uses the existing terminal and debug controller. It forwards
  pause events, scopes and breakpoints and disposes the recording worker before
  interactive replay. Ordinary trace and LLDB sessions skip recording.
- `recordClangOperators` in `@wasm-idle/llvm-core/clang` uses the configured Clang
  distribution. It can precompile leading includes to exclude system declarations
  from the JSON AST. It then instruments a copy of the active file and compiles at
  `-O0`. A Wasm import records values independently of stdout. A scope cleanup hook
  pops each invocation on return, including early returns. The unmodified compiler
  handles short-circuiting. UTF-8 byte offsets are converted to editor UTF-16 offsets.
- C and C++ support ordinary function definitions in the active file, recursion,
  common scalar parameters and locals, integer input via `scanf` and `std::cin`,
  built-in operators and ordinary user-defined C++ classes. No project linking or
  cross-file stepping is performed. Templates, macros, constant evaluation, implicit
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
