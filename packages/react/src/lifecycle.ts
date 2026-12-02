import type { TerminalControl } from '@wasm-idle/core';

export interface ReactTerminalRef {
	current: TerminalControl | undefined;
}

const pending = new WeakMap<ReactTerminalRef, Promise<void>>();

export function disposeReactTerminalRef(
	terminalRef: ReactTerminalRef,
	clearTerminal?: () => void
): Promise<void> {
	const currentTerminal = terminalRef.current;
	const previous = pending.get(terminalRef);
	if (!currentTerminal) {
		clearTerminal?.();
		return previous ?? Promise.resolve();
	}
	const destruction = (previous ?? Promise.resolve()).catch(() => {}).then(() =>
		currentTerminal.destroy()
	).finally(() => {
		if (pending.get(terminalRef) === destruction) pending.delete(terminalRef);
	});
	pending.set(terminalRef, destruction);
	terminalRef.current = undefined;
	clearTerminal?.();
	return destruction;
}
