import {
	normalizeWorkspacePath,
	validateWorkspaceFiles,
	type WorkspaceFile
} from '@wasm-idle/core';
import type { PyodideInterface } from 'pyodide';
import type {
	PythonSessionDisplayEvent,
	PythonSessionExecuteReply,
	PythonSessionFileEntry,
	PythonSessionFileList,
	PythonSessionStreamName
} from '../pythonSessionOptions';
import { createPythonStdio } from './pythonStdio';

/**
 * The persistent side of a Python session: one `__main__` namespace that outlives every
 * execute, Jupyter-style MIME bundles, and matplotlib/IPython hooks that are applied when
 * those modules are imported, in whichever execute that happens.
 */
export const PYTHON_SESSION_FACTORY = String.raw`
def __wasm_idle_make_session(emit, start):
    import ast
    import asyncio
    import base64
    import builtins
    import inspect
    import io
    import json
    import linecache
    import os
    import sys
    import traceback
    import types
    import warnings
    from collections import deque
    from pyodide.code import should_quiet

    compile_source, evaluate = builtins.compile, builtins.eval
    dump_json = json.dumps
    flags = ast.PyCF_ALLOW_TOP_LEVEL_AWAIT
    main_module = types.ModuleType("__main__")
    scope = main_module.__dict__
    missing = object()
    marker = object()
    cell_names = deque()
    state = types.SimpleNamespace(active=False, task=None, cancelled=False, limit=0, shown={})
    repr_methods = (
        ("_repr_html_", "text/html"),
        ("_repr_markdown_", "text/markdown"),
        ("_repr_svg_", "image/svg+xml"),
        ("_repr_png_", "image/png"),
        ("_repr_jpeg_", "image/jpeg"),
        ("_repr_latex_", "text/latex"),
        ("_repr_json_", "application/json"),
    )

    # Figures are rendered to PNG; the default browser backends need a DOM.
    os.environ.setdefault("MPLBACKEND", "Agg")

    def flush_streams():
        # Stream text written before a display must reach the host first.
        for stream in (sys.stdout, sys.stderr):
            try:
                stream.flush()
            except Exception:
                pass

    def encode(value):
        if isinstance(value, str):
            return value
        if isinstance(value, (bytes, bytearray, memoryview)):
            return base64.b64encode(value).decode("ascii")
        # Structured values such as application/json travel as JSON text.
        return json.dumps(value, default=str)

    def display_json(value):
        return dump_json(value, default=str, separators=(",", ":"))

    def bound(kind, data, metadata):
        # JSON escapes non-ASCII, so the serialized length is its wire byte length.
        limit = state.limit
        prefix = '{"type":' + display_json(kind) + ',"data":{'
        separator = '},"metadata":'
        available = limit - len(prefix) - len(separator) - 1
        if available < len("{}"):
            return None

        def entry(mime, value):
            return display_json({mime: value})[1:-1]

        values = {mime: encode(value) for mime, value in data.items()
                  if isinstance(mime, str) and value is not None}
        entries = {mime: entry(mime, value) for mime, value in values.items()}
        # Count one comma per entry, with no comma after the last one.
        used = sum(len(value) + 1 for value in entries.values())
        details = display_json(metadata)

        def fits(metadata_json):
            return max(0, used - 1) + len(metadata_json) <= available

        if not fits(details):
            omitted = {}
            marker = {"truncated": True, "limit": limit, "omitted": omitted}
            details = display_json({"wasm_idle": marker})
            if len(details) > available:
                details = "{}"
            # Drop caller metadata, then the largest rich representations in wire bytes.
            rich = (mime for mime in entries if mime != "text/plain")
            for mime in sorted(rich, key=lambda mime: len(entries[mime]), reverse=True):
                if fits(details):
                    break
                used -= len(entries.pop(mime)) + 1
                omitted[mime] = len(values[mime].encode("utf-8", "surrogatepass"))
            expanded = display_json({"wasm_idle": marker})
            if fits(expanded) or (not fits(details) and len(expanded) <= available):
                details = expanded

            if "text/plain" in entries and not fits(details):
                used -= len(entries.pop("text/plain")) + 1
                remaining = available - len(details) - used
                plain = values["text/plain"]
                size = len(plain.encode("utf-8", "surrogatepass"))
                note = f"\n... [truncated: {size} bytes exceed the {limit} byte display limit]"
                if len(entry("text/plain", note)) > remaining:
                    note = ""
                if len(entry("text/plain", note)) <= remaining:
                    low, high = 0, min(len(plain), remaining)
                    while low < high:
                        mid = (low + high + 1) // 2
                        if len(entry("text/plain", plain[:mid] + note)) <= remaining:
                            low = mid
                        else:
                            high = mid - 1
                    entries["text/plain"] = entry("text/plain", plain[:low] + note)
            elif "text/plain" not in entries and omitted:
                remaining = available - len(details) - used
                names = ", ".join(f"{mime} ({count} bytes)" for mime, count in omitted.items())
                note = entry("text/plain", f"[output omitted: {names} exceeds the {limit} byte display limit]")
                if len(note) > remaining:
                    note = entry("text/plain", "[output omitted]")
                if len(note) <= remaining:
                    entries["text/plain"] = note

        return prefix + ",".join(entries.values()) + separator + details + "}"

    def send(kind, data, metadata=None):
        if not isinstance(data, dict):
            raise TypeError("a MIME bundle must be a dict that maps MIME types to values")
        if metadata is not None and not isinstance(metadata, dict):
            raise TypeError("display metadata must be a dict or None")
        if not state.active:
            # Output published outside an execute has no cell to belong to.
            return
        payload = bound(kind, data, metadata or {})
        if payload is None:
            return
        flush_streams()
        emit(payload)

    def repr_method(value, name):
        if isinstance(value, type):
            return None
        try:
            # Objects that answer every attribute (mocks, proxies) have no real repr methods.
            if getattr(value, "_ipython_canary_method_should_not_exist_", None) is not None:
                return None
            method = getattr(value, name, None)
        except Exception:
            return None
        return method if callable(method) else None

    def call_repr(method, *args, **kwargs):
        try:
            return method(*args, **kwargs)
        except Exception:
            # Like IPython: a failing representation is reported and skipped.
            traceback.print_exc()
            return None

    def figure_png(figure):
        # Like IPython's inline backend: an empty figure has no image.
        if not figure.axes and not figure.lines:
            return None
        buffer = io.BytesIO()
        with warnings.catch_warnings():
            # Deprecations inside matplotlib's own renderer are not the cell's output.
            warnings.simplefilter("ignore", DeprecationWarning)
            figure.savefig(buffer, format="png", bbox_inches="tight")
        return buffer.getvalue()

    def format_object(value, include=None, exclude=None):
        data, metadata, detailed = {}, {}, set()
        try:
            data["text/plain"] = repr(value)
        except Exception as error:
            data["text/plain"] = f"<{type(value).__name__} object (repr raised {type(error).__name__})>"
        method = repr_method(value, "_repr_mimebundle_")
        if method is not None:
            result = call_repr(method, include=include, exclude=exclude)
            if isinstance(result, tuple) and len(result) == 2:
                result, details = result
                if isinstance(details, dict):
                    metadata.update(details)
            if isinstance(result, dict):
                data.update({mime: item for mime, item in result.items() if item is not None})
        for name, mime in repr_methods:
            method = None if mime in data else repr_method(value, name)
            if method is None:
                continue
            result = call_repr(method)
            if isinstance(result, tuple) and len(result) == 2:
                result, details = result
                if isinstance(details, dict) and result is not None:
                    metadata[mime] = details
                    detailed.add(mime)
            if result is not None:
                data[mime] = result
        figure_type = getattr(sys.modules.get("matplotlib.figure"), "Figure", None)
        if isinstance(figure_type, type) and isinstance(value, figure_type):
            if "image/png" not in data:
                image = call_repr(figure_png, value)
                if image:
                    data["image/png"] = image
            # The end of the execute must not publish this figure a second time.
            state.shown[id(value)] = value
        if include:
            data = {mime: item for mime, item in data.items() if mime in include}
        if exclude:
            data = {mime: item for mime, item in data.items() if mime not in exclude}
        for mime in detailed - data.keys():
            del metadata[mime]
        return data, metadata

    def display(*values, include=None, exclude=None, metadata=None, raw=False, **_ignored):
        """Publish each object as a MIME bundle built from its _repr_*_ methods."""
        for value in values:
            if raw:
                send("display_data", value, metadata)
                continue
            data, details = format_object(value, include, exclude)
            if metadata:
                details.update(metadata)
            send("display_data", data, details)

    def publish(bundle, metadata=None):
        """Publish a MIME bundle: a dict that maps MIME types to str, bytes or JSON values."""
        send("display_data", bundle, metadata)

    display.__wasm_idle_session__ = marker

    def show_figure(figure):
        if id(figure) in state.shown:
            return
        data, metadata = format_object(figure)
        if "image/png" in data:
            send("display_data", data, metadata)

    def flush_figures():
        pyplot = sys.modules.get("matplotlib.pyplot")
        if pyplot is None:
            return
        patch_pyplot(pyplot)
        numbers = list(pyplot.get_fignums())
        for number in numbers:
            show_figure(pyplot.figure(number))
        if numbers:
            pyplot.close("all")

    def patch_pyplot(pyplot):
        if getattr(getattr(pyplot, "show", None), "__wasm_idle_session__", None) is not marker:
            def show(*args, **kwargs):
                flush_figures()
            show.__wasm_idle_session__ = marker
            pyplot.show = show
        figure_type = getattr(sys.modules.get("matplotlib.figure"), "Figure", None)
        if isinstance(figure_type, type) and (
            getattr(getattr(figure_type, "show", None), "__wasm_idle_session__", None) is not marker
        ):
            def show_one(self, *args, **kwargs):
                show_figure(self)
            show_one.__wasm_idle_session__ = marker
            figure_type.show = show_one

    def patch_ipython(functions):
        original = getattr(functions, "display", None)
        if getattr(original, "__wasm_idle_session__", None) is marker:
            return

        def publish_display_data(data, metadata=None, *args, **kwargs):
            send("display_data", data, metadata)

        functions.display = display
        functions.publish_display_data = publish_display_data
        # Rebind re-exports made before the session saw this module.
        for name in ("IPython.display", "IPython.core.display", "IPython"):
            module = sys.modules.get(name)
            if module is not None and original is not None and getattr(module, "display", None) is original:
                module.display = display

    import_hooks = {
        "matplotlib.pyplot": patch_pyplot,
        "IPython.core.display_functions": patch_ipython,
    }

    class PostImportLoader:
        def __init__(self, loader, hook):
            self.loader = loader
            self.hook = hook

        def create_module(self, spec):
            return self.loader.create_module(spec)

        def exec_module(self, module):
            self.loader.exec_module(module)
            try:
                self.hook(module)
            except Exception:
                pass

        def __getattr__(self, name):
            return getattr(self.loader, name)

    class PostImportFinder:
        # Patch a hooked module as soon as its import completes, so the code that
        # imports it for the first time already sees the session's functions.
        def __init__(self):
            self.finding = set()

        def find_spec(self, fullname, path=None, target=None):
            hook = import_hooks.get(fullname)
            if hook is None or fullname in self.finding:
                return None
            self.finding.add(fullname)
            try:
                spec = None
                for finder in list(sys.meta_path):
                    find = None if finder is self else getattr(finder, "find_spec", None)
                    if find is None:
                        continue
                    spec = find(fullname, path, target)
                    if spec is not None:
                        break
            finally:
                self.finding.discard(fullname)
            if spec is not None and hasattr(spec.loader, "exec_module"):
                spec.loader = PostImportLoader(spec.loader, hook)
            return spec

    finder = PostImportFinder()
    sys.meta_path.insert(0, finder)

    def ensure_patched():
        # Covers modules imported before the session existed or without the finder.
        for name, hook in import_hooks.items():
            module = sys.modules.get(name)
            if module is not None:
                try:
                    hook(module)
                except Exception:
                    pass

    display_module = types.ModuleType("wasm_idle_display", "Rich output for wasm-idle Python sessions.")
    display_module.display = display
    display_module.publish = publish
    display_module.__all__ = ["display", "publish"]
    sys.modules["wasm_idle_display"] = display_module
    # Notebook code calls display() without importing it.
    scope["display"] = display

    def remember_source(filename, source):
        # Tracebacks and inspect read cell sources from linecache; keep a bounded history.
        linecache.cache[filename] = (len(source), None, source.splitlines(True), filename)
        cell_names.append(filename)
        while len(cell_names) > 256:
            linecache.cache.pop(cell_names.popleft(), None)

    def compile_cell(source, filename):
        try:
            tree = ast.parse(source, filename, "exec")
            result = None
            # A trailing semicolon suppresses the result, as in IPython.
            if tree.body and isinstance(tree.body[-1], ast.Expr) and not should_quiet(source):
                result = ast.Expression(tree.body.pop().value)
            return (
                compile_source(tree, filename, "exec", flags=flags, dont_inherit=True) if tree.body else None,
                None if result is None
                else compile_source(result, filename, "eval", flags=flags, dont_inherit=True),
            )
        except SyntaxError as error:
            # The cell never ran: the compiler's own frames say nothing about it.
            raise error.with_traceback(None)

    async def run_cell(source, filename):
        body, result = compile_cell(source, filename)
        if body is not None:
            pending = evaluate(body, scope)
            if body.co_flags & inspect.CO_COROUTINE:
                await pending
        if result is not None:
            value = evaluate(result, scope)
            if result.co_flags & inspect.CO_COROUTINE:
                value = await value
            if value is not None:
                data, metadata = format_object(value)
                send("execute_result", data, metadata)

    async def execute(source, count, limit):
        filename = f"<cell-{count}>"
        state.active, state.cancelled, state.limit = True, False, limit
        state.task = asyncio.current_task()
        previous_main = sys.modules.get("__main__", missing)
        sys.modules["__main__"] = main_module
        status, error = "ok", None
        try:
            # A host may signal immediately after receiving this notification.
            # Enter the cell's interrupt handler before exposing its start.
            if not start():
                return json.dumps({"status": "interrupted"})
            try:
                remember_source(filename, source)
                ensure_patched()
                await run_cell(source, filename)
            finally:
                # Inline-backend behaviour: figures left open are published and closed.
                try:
                    flush_figures()
                except Exception:
                    traceback.print_exc()
        except KeyboardInterrupt as stop:
            status, error = "interrupted", describe(stop)
        except asyncio.CancelledError as stop:
            status, error = "interrupted" if state.cancelled else "error", describe(stop)
        except BaseException as failure:
            status, error = "error", describe(failure)
        finally:
            state.active, state.task = False, None
            state.shown.clear()
            if previous_main is missing:
                sys.modules.pop("__main__", None)
            else:
                sys.modules["__main__"] = previous_main
        return json.dumps({"status": status, "error": error})

    session_code = {compile_cell.__code__, run_cell.__code__, execute.__code__}

    def describe(error):
        frames = error.__traceback__
        while frames is not None and frames.tb_frame.f_code in session_code:
            frames = frames.tb_next
        try:
            lines = "".join(traceback.format_exception(type(error), error, frames)).splitlines()
        except Exception:
            lines = [type(error).__name__]
        try:
            message = str(error)
        except Exception:
            message = ""
        return {"ename": type(error).__name__, "evalue": message, "traceback": lines}

    def cancel():
        # Only code suspended in an await can be reached this way; running code is
        # stopped by the interrupt buffer instead.
        task = state.task
        if task is None or task.done():
            return False
        state.cancelled = True
        task.cancel()
        return True

    def dispose():
        if finder in sys.meta_path:
            sys.meta_path.remove(finder)
        if sys.modules.get("wasm_idle_display") is display_module:
            del sys.modules["wasm_idle_display"]
        scope.clear()

    return {"execute": execute, "cancel": cancel, "dispose": dispose}

__wasm_idle_make_session
`;

type FlushHookInstaller = (drain: () => void) => (() => void) & { destroy(): void };

export interface PythonSessionKernelOptions {
	/** The worker's flush-hook installer (see PYTHON_FLUSH_HOOK_FACTORY). */
	installFlushHooks?: FlushHookInstaller;
}

export interface PythonSessionKernelExecute {
	code: string;
	executionCount: number;
	stdin?: string;
	maxDisplayBytes: number;
	/** Workspace synchronization and package loading that precede the user's code. */
	prepare?: () => void | Promise<void>;
	/** Called once preparation is over, immediately before the code runs. */
	onStart?(): void;
	onStream(name: PythonSessionStreamName, text: string): void;
	onDisplay(output: Pick<PythonSessionDisplayEvent, 'type' | 'data' | 'metadata'>): void;
}

type ActiveExecute = { cancelled: boolean; running: boolean; request: PythonSessionKernelExecute };

// Pyodide exposes these helpers; older Emscripten FS declarations omit them.
type SessionFilesystem = PyodideInterface['FS'] & {
	analyzePath(path: string): { exists: boolean };
	isFile(mode: number): boolean;
	isLink(mode: number): boolean;
	mkdirTree(path: string): void;
};

const isRoot = (directory: string | undefined) =>
	directory === undefined || directory === '' || directory === '.';

/** Run cells in one persistent namespace and expose the interpreter's working directory. */
export function createPythonSessionKernel(
	runtime: PyodideInterface,
	options: PythonSessionKernelOptions = {}
) {
	const fs = runtime.FS as SessionFilesystem;
	let active: ActiveExecute | undefined;
	let disposed = false;
	const emitDisplay = (json: string) => {
		const request = active?.request;
		if (!request) return;
		request.onDisplay(JSON.parse(json));
	};
	const start = () => {
		const current = active;
		if (!current || current.cancelled) return false;
		current.running = true;
		current.request.onStart?.();
		return true;
	};
	const factory = runtime.runPython(PYTHON_SESSION_FACTORY);
	let helpers: any;
	try {
		helpers = factory(emitDisplay, start);
	} finally {
		factory.destroy();
	}
	let executeCell: any;
	let cancelCell: any;
	let disposeSession: any;
	try {
		executeCell = helpers.get('execute');
		cancelCell = helpers.get('cancel');
		disposeSession = helpers.get('dispose');
	} catch (error) {
		executeCell?.destroy();
		cancelCell?.destroy();
		disposeSession?.destroy();
		throw error;
	} finally {
		helpers.destroy();
	}
	const assertOpen = () => {
		if (disposed) throw new Error('Python session kernel is disposed');
	};
	const relativePath = (path: string) => {
		const safePath = normalizeWorkspacePath(path);
		if (!fs.analyzePath(safePath).exists)
			throw new Error(`No such file or directory: ${safePath}`);
		return safePath;
	};

	return {
		async execute(request: PythonSessionKernelExecute): Promise<PythonSessionExecuteReply> {
			assertOpen();
			if (active) throw new Error('Python session is already executing');
			const current: ActiveExecute = { cancelled: false, running: false, request };
			active = current;
			try {
				try {
					await request.prepare?.();
				} catch (error: any) {
					if (current.cancelled || error?.type === 'KeyboardInterrupt') {
						return { status: 'interrupted' };
					}
					throw error;
				}
				if (current.cancelled) return { status: 'interrupted' };
				const stdio = createPythonStdio(runtime, {
					initialInput: request.stdin ?? '',
					readInput: () => null,
					emit: (text, name) => request.onStream(name, text),
					separateStreams: true
				});
				let restoreStdio: ReturnType<FlushHookInstaller> | undefined;
				try {
					try {
						if (!options.installFlushHooks)
							throw new Error('Python flush hooks are unavailable');
						restoreStdio = options.installFlushHooks(stdio.flush);
					} catch {
						// Unusual non-mutable streams remain correct, without batching their writes.
						stdio.disableBatching();
					}
					const pending = executeCell(
						request.code,
						request.executionCount,
						request.maxDisplayBytes
					);
					try {
						return JSON.parse(await pending) as PythonSessionExecuteReply;
					} finally {
						pending.destroy();
					}
				} catch (error: any) {
					// Pyodide can raise on either side of the call into the cell coroutine.
					if (error?.type === 'KeyboardInterrupt') return { status: 'interrupted' };
					throw error;
				} finally {
					current.running = false;
					try {
						restoreStdio?.();
					} finally {
						try {
							restoreStdio?.destroy();
						} finally {
							stdio.close();
						}
					}
				}
			} finally {
				active = undefined;
			}
		},
		/** Stop an execute that is preparing or suspended in an await. */
		cancel() {
			if (!active || disposed) return false;
			active.cancelled = true;
			return active.running ? Boolean(cancelCell()) : true;
		},
		readFile(path: string, maxBytes: number): Uint8Array {
			assertOpen();
			const safePath = relativePath(path);
			const stat = fs.stat(safePath);
			if (!fs.isFile(stat.mode)) throw new Error(`Not a regular file: ${safePath}`);
			if (stat.size > maxBytes) {
				throw new Error(`File ${safePath} is ${stat.size} bytes; limit is ${maxBytes}`);
			}
			return fs.readFile(safePath);
		},
		listFiles(
			directory: string | undefined,
			limits: { recursive: boolean; maxEntries: number }
		): PythonSessionFileList {
			assertOpen();
			const root = isRoot(directory) ? '' : normalizeWorkspacePath(directory!);
			if (root) {
				let prefix = '';
				for (const part of root.split('/')) {
					prefix = prefix ? `${prefix}/${part}` : part;
					// lstat only checks the final component, so check each prefix before traversing it.
					if (!fs.isDir(fs.lstat(prefix).mode)) throw new Error(`Not a directory: ${prefix}`);
				}
			}
			const entries: PythonSessionFileEntry[] = [];
			const pending = [root];
			let truncated = false;
			while (pending.length && !truncated) {
				const parent = pending.shift()!;
				const names = fs
					.readdir(parent || '.')
					.filter((name: string) => name !== '.' && name !== '..')
					.sort();
				for (const name of names) {
					if (entries.length >= limits.maxEntries) {
						truncated = true;
						break;
					}
					const path = parent ? `${parent}/${name}` : name;
					// Links are reported, never followed: a listing cannot leave the directory or loop.
					const stat = fs.lstat(path);
					const type = fs.isLink(stat.mode)
						? 'symlink'
						: fs.isDir(stat.mode)
							? 'directory'
							: fs.isFile(stat.mode)
								? 'file'
								: 'other';
					entries.push({ path, type, size: type === 'file' ? stat.size : 0 });
					if (type === 'directory' && limits.recursive) pending.push(path);
				}
			}
			entries.sort((left, right) =>
				left.path < right.path ? -1 : left.path > right.path ? 1 : 0
			);
			return { entries, truncated };
		},
		writeFiles(
			files: readonly WorkspaceFile[],
			limits?: Parameters<typeof validateWorkspaceFiles>[1]
		) {
			assertOpen();
			for (const file of validateWorkspaceFiles(files, limits)) {
				const directory = file.path.slice(0, Math.max(0, file.path.lastIndexOf('/')));
				if (directory) fs.mkdirTree(directory);
				fs.writeFile(file.path, file.content);
			}
		},
		dispose() {
			if (disposed) return;
			disposed = true;
			try {
				disposeSession();
			} finally {
				executeCell.destroy();
				cancelCell.destroy();
				disposeSession.destroy();
			}
		}
	};
}
