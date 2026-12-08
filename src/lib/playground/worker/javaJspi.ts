import { getJspi } from '@wasm-idle/llvm-core/clang/jspi';

// The pinned javac SDK omits this compile-time annotation. TeaVM's Wasm backend
// consumes its fully qualified class name and fields when lowering native methods.
export const teaVmImportAnnotation = `package org.teavm.interop;
import java.lang.annotation.*;
@Retention(RetentionPolicy.RUNTIME) @Target(ElementType.METHOD)
public @interface Import { String module(); String name(); }
`;

type Callable = (...args: any[]) => any;
type JavaImports = { teavmJso: { defineFunction(fn: Callable, spread: boolean): Callable } };

/** TeaVM exports main through a JS wrapper stored in an externref global. */
export function createJavaPromiseEntry() {
	const jspi = getJspi()!;
	const entries = new WeakMap<Callable, Callable>();
	let rethrow: (reason: unknown) => void;
	return {
		install(imports: JavaImports) {
			const wrap = imports.teavmJso.defineFunction;
			imports.teavmJso.defineFunction = (fn, spread) => {
				const entry = wrap(fn, spread);
				entries.set(entry, fn);
				return entry;
			};
			// TeaVM's existing wrapper translates guest exceptions to JavaScript Errors.
			// JSPI reports them as promise rejections after returning from the wrapper.
			rethrow = (error: unknown) =>
				wrap(() => {
					throw error;
				}, false)();
		},
		async run(entry: Callable, args: string[]) {
			const wasm = entries.get(entry);
			if (!wasm) throw new Error('TeaVM did not publish its Wasm main function');
			try {
				await (jspi.promising(wasm) as (args: string[]) => Promise<unknown>)(args);
			} catch (error) {
				rethrow(error);
				throw error;
			}
		}
	};
}

export class JavaDebugCommands {
	private readonly commands: string[] = [];
	private wake?: () => void;
	private nextYield = 0;
	constructor(
		readonly runId: number,
		private readonly consumed: () => void
	) {}
	push(command: string) {
		this.commands.push(command);
		this.wake?.();
	}
	read(blocking: boolean) {
		const command = this.commands.shift();
		if (command !== undefined) this.consumed();
		return command ?? (blocking ? undefined : '');
	}
	wait() {
		if (this.commands.length) return;
		return new Promise<void>((resolve) => {
			this.wake = () => {
				this.wake = undefined;
				resolve();
			};
		});
	}
	yieldIfDue() {
		const now = performance.now();
		if (now < this.nextYield) return;
		this.nextYield = now + 20;
		return new Promise<void>((resolve) => setTimeout(resolve, 0));
	}
}
