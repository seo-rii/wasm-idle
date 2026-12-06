# Persistent Python sessions

`createPythonSession` starts one Pyodide interpreter in a dedicated worker and keeps it alive
between calls. Every `execute` runs in the same namespace, the way cells of a Jupyter notebook
share one kernel: variables, imports, functions and files of an earlier execute are visible to a
later one. A playground run (`sandbox.run`) starts from a clean namespace instead; that behaviour
is unchanged, and a session never shares a worker with a playground binding.

A session is an SDK entry point only. It adds no language ID and no playground UI.

```ts
import { createPythonSession } from 'wasm-idle';

const session = await createPythonSession({
	runtimeAssets: { rootUrl: 'https://cdn.example.com/repl' },
	onStream: ({ name, text, cellId }) => appendText(cellId, name, text),
	onDisplay: ({ type, data, metadata, cellId }) => appendOutput(cellId, type, data, metadata)
});

await session.execute('import numpy as np\nx = np.arange(6)', { cellId: 'a' });
const result = await session.execute('x.reshape(2, 3) * 2', { cellId: 'b' });
// result: { status: 'ok', executionCount: 2, cellId: 'b', stateLost: false }
// onDisplay received { type: 'execute_result', data: { 'text/plain': 'array([[ 0, ...' }, ... }

await session.dispose();
```

`runtimeAssets`, `persistentCache`, `progress` and `limits` (`assetTimeoutMs`,
`startupTimeoutMs`, `maxAssetBytes`) have the meaning they have for `compilePython` and playground
runs. `signal` aborts the initial startup only.

## Executing code

```ts
execute(code: string, options?: PythonSessionExecuteOptions): Promise<PythonSessionExecuteResult>
```

| Option           | Meaning                                                                                   |
| ---------------- | ----------------------------------------------------------------------------------------- |
| `cellId`         | Opaque string echoed on every stream and display event and on the result.                 |
| `stdin`          | Complete standard input for this execute. Reads past its end see EOF.                     |
| `workspaceFiles` | Files synchronized into the working directory before the code runs (see [Files](#files)). |
| `signal`         | Requests an interrupt when aborted.                                                       |
| `timeoutMs`      | Requests an interrupt after this long, counting package loading and execution.            |
| `onStream`       | Replaces the session-level handler for this execute.                                      |
| `onDisplay`      | Replaces the session-level handler for this execute.                                      |

- Top-level `await` is allowed. The cell runs on Pyodide's event loop, so an `asyncio` task
  created by one execute keeps running after it.
- When the last statement is an expression whose value is not `None`, the value is reported as
  an `execute_result` display event. A trailing `;` suppresses it, as in IPython.
- Imports are resolved before the code runs: packages of the Pyodide distribution that the code
  (and any `.py` file in `workspaceFiles`) imports are loaded automatically, exactly as for
  playground runs. Depending on how a download fails, an unavailable package surfaces either as
  a Python import error (`status: 'error'`) or as a rejected promise; the session stays usable in
  both cases.
- The result is `{ status, executionCount, cellId?, error?, interruptReason?, stateLost }`.
  `executionCount` starts at 1 in every interpreter and is also the `<cell-N>` file name that
  tracebacks show. An execute that never reached the interpreter (for example an already aborted
  `signal`) does not consume a number.

Python exceptions do not reject the promise and do not end the session:

```ts
const result = await session.execute('1 / 0');
// result.status === 'error'
// result.error: { ename: 'ZeroDivisionError', evalue: 'division by zero',
//                 traceback: ['Traceback (most recent call last):', '  File "<cell-3>", line 1, ...', ...] }
```

`traceback` is the formatted traceback split into lines, without the session's own frames. A
`SyntaxError` has no `Traceback` header because the cell never ran. `SystemExit` is reported as
`status: 'error'` with `ename: 'SystemExit'`; the interpreter keeps running.

The promise rejects only when the request itself could not be carried out: invalid arguments, a
concurrent operation, a runtime failure such as a crashed worker, or an `onStream` / `onDisplay`
handler that threw. A throwing handler does not stop the execute: it runs to the end,
the interpreter keeps its state, and the promise then rejects with the first handler error.

### One operation at a time

A session runs one `execute`, file request or `restart` at a time. Calling `execute`, `readFile`,
`listFiles` or `writeFiles` while another operation is active rejects immediately with
`BusyError` from `@wasm-idle/core` (`error.name === 'BusyError'`, `error.code === 'busy'`);
nothing is queued. A notebook that wants "run all" semantics awaits each execute before starting
the next. `interrupt()`, `restart()` and `dispose()` are always allowed.

### What persists between executes

| Persists                                                   | Fresh for every execute                                        |
| ---------------------------------------------------------- | -------------------------------------------------------------- |
| The `__main__` namespace (variables, functions, classes)   | `sys.stdin`, `sys.stdout`, `sys.stderr` and their buffers      |
| Imported modules and loaded packages                       | `builtins.print` / `builtins.input`, if the code replaced them |
| The working directory (`os.chdir`) and every file written  | Standard input: unread input of one execute is discarded       |
| `os.environ`, `sys.path`, warning filters, `asyncio` tasks |                                                                |

`atexit` callbacks never run, because the interpreter does not exit; a restart discards it.

## Streams

`onStream` receives `{ name: 'stdout' | 'stderr', text, cellId? }`. Text is delivered while the
code runs, in batches, and each event holds text of one stream only.

Relative order of stdout and stderr is preserved at the granularity at which Python hands text
to the process. Both streams are line buffered, so interleaved complete lines arrive in program
order; an unfinished line can arrive after text that the other stream wrote later. Call
`flush()` where exact interleaving of partial lines matters. Stream text written before a
`display()` always arrives before that display.

Output produced after an execute has settled — for instance by an `asyncio` task that prints
later — has no cell to belong to and is discarded.

## Displays

`onDisplay` receives Jupyter-style MIME bundles:

```ts
interface PythonSessionDisplayEvent {
	type: 'display_data' | 'execute_result';
	data: Record<string, string>;
	metadata: Record<string, unknown>;
	cellId?: string;
	executionCount?: number; // execute_result only
}
```

Every value of `data` is a string: text formats (`text/plain`, `text/html`, `text/markdown`,
`text/latex`, `image/svg+xml`) verbatim, binary formats (`image/png`, `image/jpeg`, any `bytes`
value) as base64 like in nbformat, and structured values (`application/json`) as JSON text.

Bundles come from four sources:

1. **The last expression** of an execute (`execute_result`).
2. **`display(obj, ...)`**, available as a global in the session namespace, from the
   always-importable module `wasm_idle_display`, and — once IPython is imported, in whichever
   execute that happens — as `IPython.display.display`. `IPython.display.publish_display_data`
   is routed the same way, so `HTML(...)`, `Markdown(...)`, `Image(...)` and libraries that call
   IPython's display functions work without an IPython kernel.
3. **`wasm_idle_display.publish(bundle, metadata=None)`** for a hand-built bundle, a `dict` that
   maps MIME types to `str`, `bytes` or JSON-serializable values.
4. **matplotlib figures.** `plt.show()` and `Figure.show()` publish the figure as `image/png`
   (rendered with `savefig(format='png', bbox_inches='tight')`). Figures still open when an
   execute ends are published and closed, like Jupyter's inline backend. A figure that was the
   last expression or was passed to `display()` is not published a second time. The hooks are
   installed when `matplotlib.pyplot` is imported, including a first import in a later execute.
   `MPLBACKEND` defaults to `Agg`; set it before importing matplotlib to choose another backend.

An object is formatted from `_repr_mimebundle_(include=None, exclude=None)` and then
`_repr_html_`, `_repr_markdown_`, `_repr_svg_`, `_repr_png_`, `_repr_jpeg_`, `_repr_latex_` and
`_repr_json_`; `text/plain` (`repr(obj)`) is always present. A method may return
`(data, metadata)`. A representation method that raises is reported on stderr and skipped.
IPython's formatter registry (`for_type` registrations on a shell's `display_formatter`) is not
used, because no IPython shell exists.

```python
from wasm_idle_display import display, publish

class Badge:
    def _repr_html_(self):
        return '<b>ok</b>'

display(Badge())                       # text/plain and text/html
publish({'image/png': png_bytes})      # bytes are sent as base64
```

### Size limit

`maxDisplayBytes` limits one display payload to 8 MiB by default. The worker measures the compact
ASCII JSON for `type`, `data` and `metadata`, including MIME keys and escaped characters. To fit the
limit, the worker can drop metadata and rich representations, shorten `text/plain`, or provide a
short fallback when the original bundle had no `text/plain`. When the budget allows, the event
carries a truncation marker:

```ts
metadata.wasm_idle = { truncated: true, limit: 8388608, omitted: { 'image/png': 12345678 } };
```

When present, `omitted` lists each dropped MIME value's UTF-8 size before JSON escaping. A budget
too small for the minimal display payload suppresses the event. Stream events fall outside the
display budget.

## Interrupting

```ts
session.interrupt(); // false when no execute is running
```

`interrupt()`, an aborted `signal` and an elapsed `timeoutMs` all request the same thing; the
result's `interruptReason` (`'interrupt' | 'abort' | 'timeout'`) says which. The execute resolves
with `status: 'interrupted'` — it does not reject.

What happens next depends on the page and on the code:

- **Cross-origin isolated page (`SharedArrayBuffer` available).** Running Python bytecode
  receives `KeyboardInterrupt` through Pyodide's interrupt buffer, and a cell suspended in an
  `await` is cancelled. The interpreter survives: `stateLost` is `false`, variables are kept,
  and `result.error` holds the traceback of where the code stopped. Code that catches
  `KeyboardInterrupt` and keeps running is subject to the grace period below.
- **No `SharedArrayBuffer`.** Only a cell that is suspended in an `await`, or still loading
  packages, can be stopped cooperatively. Running code cannot be signalled.
- **Grace period.** If the execute has not settled `interruptGraceMs` (default 2000 ms) after
  the request, the worker is terminated. The execute resolves with `status: 'interrupted'` and
  `stateLost: true`, `onStateLost({ reason })` is called, and the namespace, loaded modules and
  files are gone. The next `execute` (or file request) transparently starts a fresh interpreter
  with `executionCount` back at 1. This is the only way to stop code that never reaches an
  interrupt check — notably `time.sleep()`, which blocks the worker in Pyodide, and long calls
  into native extension code.

An interrupt requested while packages are still loading cancels the execute before the code runs,
without raising inside the package installer.

`onStateLost` is also called with `reason: 'crash'` when the worker failed by itself; the
operation that observed the failure rejects, and the next call starts a fresh interpreter.

## Restart and dispose

- `restart()` discards the interpreter and resolves when a fresh one is ready. A running execute
  settles as `interrupted` with `stateLost: true`; `onStateLost` is not called, because the loss
  was requested. Concurrent `restart()` calls share one restart.
- `dispose()` terminates the worker and releases its resources. A running execute settles as
  `interrupted`. Every later call fails; `dispose()` itself may be repeated.

## Files

The interpreter's filesystem is in memory and lives as long as the interpreter. All paths are
relative to the interpreter's current working directory and are validated with the workspace
path rules used by playground runs: no absolute paths, URL schemes or control characters, and no
empty, `.` or `..` segments.

```ts
await session.writeFiles([{ path: 'data/input.csv', content: 'a,b\n1,2\n' }]);
await session.execute('import pandas as pd\npd.read_csv("data/input.csv").to_json("out.json")');
const { entries, truncated } = await session.listFiles(undefined, { recursive: true });
const bytes = await session.readFile('out.json'); // Uint8Array
```

- `writeFiles(files)` creates or overwrites files (parent directories are created) and removes
  nothing. Files are bounded by `workspaceLimits`.
- `readFile(path, { maxBytes })` returns the bytes of a regular file and rejects when it is
  missing, is not a regular file, or is larger than `maxBytes` (default 64 MiB).
- `listFiles(directory?, { recursive, maxEntries })` returns
  `{ entries: { path, type, size }[], truncated }`, sorted by path, with at most `maxEntries`
  entries (default 1000). `type` is `'file' | 'directory' | 'symlink' | 'other'`. The listing
  reports symbolic links as entries and rejects a supplied directory path containing a symbolic
  link in any segment.
- `execute(code, { workspaceFiles })` synchronizes a project the way a playground run does: the
  listed files are written, a file from the previous `workspaceFiles` list that is absent now is
  removed, and modules imported from changed files are forgotten so the next `import` sees the
  new source. Files created by `writeFiles` or by Python code are not owned by that list and are
  left alone. Omit the option to leave the filesystem untouched.

Because paths follow the working directory, code that calls `os.chdir()` changes what later file
requests refer to.

## Limits and differences from a Jupyter kernel

- Standard input is prebuffered. `input()` past the end of `stdin` raises `EOFError`; a session
  never prompts.
- There is no IPython shell: magics (`%timeit`, `!ls`), the `In` / `Out` / `_` history variables
  and a `get_ipython` builtin are not available.
- Widgets, comms, `update_display` and `clear_output` are not supported; `display_id` is ignored.
- Packages outside the Pyodide distribution are not installed automatically.
- A session holds one Pyodide interpreter (roughly the memory of one playground Python run) until
  it is disposed.
