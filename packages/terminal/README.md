# @wasm-idle/terminal

Optional Svelte/xterm terminal UI for a wasm-idle playground binding. Install it only in browser
applications that render the terminal:

```bash
pnpm add wasm-idle @wasm-idle/terminal svelte
```

```svelte
<script lang="ts">
	import Terminal from '@wasm-idle/terminal';
	import { createPlaygroundBinding } from 'wasm-idle';

	const playground = createPlaygroundBinding({
		rootUrl: 'https://cdn.example.com/wasm-idle'
	});
</script>

<Terminal {playground} />
```

Compiler and language-runtime payloads are not included in this package. Configure their external
URLs through the injected playground binding.

## Stop lifecycle

`TerminalControl.stop()` does not resolve until the active sandbox's `kill()` or `terminate()`
operation resolves. Sandbox implementations may return either `void` or `Promise<void>` from those
methods; an asynchronous implementation must keep its promise pending until runtime resources are
released.

The C/C++ and Rust LLDB sandboxes use this contract to wait for both LLDB and WAMR worker teardown.
Callers can therefore await `stop()` before launching another debug session without overlapping the
previous session's workers or receiving its late events.

## Interactive runs

Set `interactive: true` only for a run that remains under explicit user control and has a working
stop/dispose path. The shared execution boundary then omits the wall-clock deadline only for the
final `run(..., prepare = false)` call. Runtime loading and `prepare()` keep their configured
deadlines, and AbortSignal cancellation, output/diagnostic limits, exclusive sandbox ownership, and
teardown remain enforced. wasm-idle uses this contract for Debug runs, which may stay paused at a
breakpoint indefinitely; ordinary Run requests remain time-bounded.

## Input generations

The demo defaults to **Per key**. Each xterm input event goes directly to the running program,
including arrow keys and committed text from an IME. Enter sends a newline. Choose **Line editing**
before Run to edit a draft locally and submit it with Enter. Embedded terminals default to line
editing and can opt into per-key delivery with `<Terminal {playground} programInputMode="key" />`.

Input submitted while `prepare()` is still running remains queued for the matching `run()` when the
same language and runtime assets reuse that sandbox. Clearing the screen discards the current draft and pending input while keeping a foreground program connected.
`stop()`, `destroy()`, runtime
restart, component teardown, and a language or asset change discard queued input and EOF state
before retiring the sandbox. A later debug session therefore cannot consume stdin entered for an
older generation. Keyboard paste uses the browser's native paste event. Its input follows the same queue and cancellation rules as typed text.

The component prepares Fit, Unicode 11, and Web Links addons in parallel. Search and serialization
addons are loaded only when a host calls `loadSearchPlugin(terminal)` or
`loadSerializePlugin(terminal)` with its xterm instance. Existing `registerAllPlugins(terminal)`
callers still receive all six addons.

The component uses xterm's default renderer. Pass `<Terminal {playground} webgl />` to load the
optional WebGL renderer after the terminal is ready; it falls back to the default renderer if a
GPU context is unavailable. The standalone `loadWebglPlugin(terminal)` helper is also exported.

## Debug transcript

The hidden `[data-testid="terminal-debug-output"]` element exposes the latest terminal output for
browser diagnostics and tests. It retains at most 65,536 UTF-16 code units, dropping the oldest
output without splitting a surrogate pair at the cutoff. This includes both program and shell
output; it is a recent transcript, not a complete execution log. `TerminalControl.clear()` resets
the transcript. The limit does not truncate output sent to xterm or change its scrollback settings.
