import type { BrowserClangArtifact } from '../types.js';

// WABT decodes the linked module, including library objects. In its flat
// instruction listing a store consumes the destination and value on the
// stack. A typed helper consumes exactly those same operands once, reports
// the effective byte range while armed, and executes the original instruction.
export async function observeLinkedWrites(artifact: BrowserClangArtifact) {
	const bytes = Uint8Array.from(
		artifact.bytes instanceof Uint8Array ? artifact.bytes : new Uint8Array(artifact.bytes)
	);
	const module = artifact.wasm ?? (await WebAssembly.compile(bytes));
	const hook = WebAssembly.Module.imports(module)
		.filter((i) => i.kind === 'function')
		.findIndex((i) => i.module === 'wasm_idle_step' && i.name === 'writes');
	if (hook < 0) return artifact;
	const wabt = await (await import('wabt')).default();
	const binary = wabt.readWasm(bytes, { readDebugNames: false });
	let listing: string;
	try {
		listing = binary.toText({ inlineExport: false, foldExprs: false }).trimEnd();
	} finally {
		binary.destroy();
	}
	const helpers = new Map<string, string>();
	let extra = '(global $__wi_watching (export "__wi_watching") (mut i32) (i32.const 0))\n';
	// Only match complete instructions emitted by WABT. The original offset
	// stays on the store so that out-of-bounds accesses still trap normally.
	const instructions =
		/^( +)((?:(i32|i64|f32|f64|v128)\.store(8|16|32)?(?: offset=(\d+))?(?: align=\d+)?|memory\.(?:copy|fill|init \d+)))(?=\)*$)/gmu;
	const body = listing.replace(
		instructions,
		(_all, indent: string, op: string, type: string, bits: string, offset: string) => {
			let name = helpers.get(op);
			if (!name) {
				name = '$__wi_write_' + helpers.size;
				helpers.set(op, name);
				const params = type ? 'i32 ' + type : 'i32 i32 i32';
				const length = type
					? 'i32.const ' + Number(bits ?? type.slice(1)) / 8
					: 'local.get 2';
				extra +=
					'(func ' +
					name +
					' (param ' +
					params +
					')\n' +
					'global.get $__wi_watching if i32.const 0 local.get 0 i32.const ' +
					(offset ?? 0) +
					' i32.add ' +
					length +
					' call ' +
					hook +
					' drop end\n' +
					'local.get 0 local.get 1 ' +
					(type ? '' : 'local.get 2 ') +
					op +
					')\n';
			}
			return indent + 'call ' + name;
		}
	);
	const instrumented = wabt.parseWat('operator.wat', body.slice(0, -1) + '\n' + extra + ')');
	try {
		instrumented.resolveNames();
		instrumented.validate();
		const patched = Uint8Array.from(instrumented.toBinary({}).buffer);
		return { ...artifact, bytes: patched, wasm: undefined };
	} finally {
		instrumented.destroy();
	}
}

type Window = { ranges: [number, number][]; writes: Map<number, number> };
// The guest registers escaped ranges in address order. Store callbacks never
// access guest memory. At return the guest reads back only intersecting spans.
export function writeJournal(instance: { current: WebAssembly.Instance | null }) {
	const stack: Window[] = [];
	let spans: [number, number][] = [];
	return (op: number, a: number, b: number) => {
		const p = a >>> 0,
			n = b >>> 0;
		if (op === 0) {
			const window = stack.at(-1);
			if (!window || !n) return 0;
			const { ranges, writes } = window;
			let lo = 0,
				hi = ranges.length;
			while (lo < hi) {
				const mid = (lo + hi) >>> 1;
				if (ranges[mid][1] <= p) lo = mid + 1;
				else hi = mid;
			}
			for (let i = lo; i < ranges.length && ranges[i][0] < p + n; i++) {
				const first = Math.max(p, ranges[i][0]),
					end = Math.min(p + n, ranges[i][1]);
				writes.set(first, Math.max(writes.get(first) ?? 0, end));
			}
			return 0;
		}
		const gate = instance.current!.exports.__wi_watching as WebAssembly.Global;
		if (op === 1) {
			stack.push({ ranges: [], writes: new Map() });
			gate.value = 1;
		} else if (op === 2) {
			stack.at(-1)!.ranges.push([p, p + n]);
		} else if (op === 3) {
			const { writes } = stack.pop()!;
			gate.value = Number(stack.length > 0);
			spans = [];
			for (const [start, end] of [...writes].sort((x, y) => x[0] - y[0])) {
				const last = spans.at(-1);
				if (last && start < last[1]) last[1] = Math.max(last[1], end);
				else spans.push([start, end]);
			}
		} else if (op === 4) return spans.at(-1)?.[0] ?? 0;
		else if (op === 5) {
			const [start, end] = spans.pop()!;
			return end - start;
		}
		return 0;
	};
}
