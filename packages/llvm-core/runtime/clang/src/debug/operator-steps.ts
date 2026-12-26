import Runtime from '../artifact-runtime.js';
import { executeBrowserClangArtifact } from '../browser-execution.js';
import type { BrowserClangRuntimeOptions } from '../types.js';

export interface OperatorFrame {
	id: number;
	functionName: string;
	start: number;
	locals: Record<string, number>;
}

export interface OperatorStep {
	/** Offsets are UTF-16, with an exclusive end. */
	start: number;
	end: number;
	operator: string;
	value: number;
	/** Innermost first. Each invocation has its own id, including recursive calls. */
	frames: OperatorFrame[];
	locals: Record<string, number>;
}

export interface OperatorStepRequest {
	language: 'C' | 'CPP';
	code: string;
	stdin?: string;
	maxSteps?: number;
	cppVersion?: string;
	cVersion?: string;
	programArgs?: string[];
	compileArgs?: string[];
}

interface Ast {
	kind?: string;
	name?: string;
	id?: string;
	loc?: { file?: string; offset?: number; tokLen?: number; includedFrom?: unknown };
	storageClass?: string;
	constexpr?: boolean;
	inner?: Ast[];
	range?: { begin: { offset?: number }; end: { offset?: number; tokLen?: number } };
	opcode?: string;
	type?: { qualType: string };
	isPostfix?: boolean;
	valueCategory?: string;
	referencedDecl?: { id?: string; name?: string };
}

const scalar = /^(?:bool|_Bool|(?:(?:unsigned|signed) )?(?:char|short|int|long)|float|double)$/;
const assignments = new Set(['=', '+=', '-=', '*=', '/=', '%=', '<<=', '>>=', '&=', '|=', '^=']);
const scopes = new Set(['CompoundStmt', 'IfStmt', 'WhileStmt', 'ForStmt', 'DoStmt', 'SwitchStmt']);
const skipped = new Set([
	'LambdaExpr',
	'UnaryExprOrTypeTraitExpr',
	'CXXNoexceptExpr',
	'ConstantExpr',
	'StaticAssertDecl',
	'CXXTypeidExpr',
	'GenericSelectionExpr',
	'RequiresExpr',
	'CXXDefaultArgExpr',
	'CXXForRangeStmt'
]);

// A PCH keeps standard library declarations out of Clang's JSON output. Only split
// complete, unconditional leading directives. Preserve UTF-8 byte offsets in the unit.
function splitPreamble(code: string) {
	const prefix =
		code.match(
			/^(?:(?:[ \t\r]*(?:\/\/[^\n]*|#[ \t]*(?:include|define|undef|pragma)\b[^\n]*|\/\*[\s\S]*?\*\/[ \t\r]*)?)\n)*/u
		)?.[0] ?? '';
	if (!prefix.includes('#') || /\\\r?\n/u.test(prefix)) return { prefix: '', unit: code };
	const masked = new TextEncoder().encode(prefix);
	for (let i = 0; i < masked.length; i++) if (masked[i] !== 10) masked[i] = 32;
	return { prefix, unit: new TextDecoder().decode(masked) + code.slice(prefix.length) };
}

function definitions(unit: Ast, path: string) {
	const found: { name: string; node: Ast; body: Ast }[] = [];
	// File names are elided by Clang when the file has not changed since the last location.
	function scan(node: Ast) {
		if (
			['TranslationUnitDecl', 'NamespaceDecl', 'LinkageSpecDecl', 'CXXRecordDecl'].includes(
				node.kind ?? ''
			)
		) {
			for (const child of node.inner ?? []) scan(child);
			return;
		}
		if (
			(node.kind !== 'FunctionDecl' && node.kind !== 'CXXMethodDecl') ||
			!node.name ||
			node.name.startsWith('operator') ||
			node.constexpr ||
			node.loc?.includedFrom ||
			(node.loc?.file && node.loc.file !== path)
		)
			return;
		const body = node.inner?.find((c) => c.kind === 'CompoundStmt');
		if (body) found.push({ name: node.name, node, body });
	}
	scan(unit);
	if (!found.some((f) => f.name === 'main'))
		throw new Error('No definition of main in the input file');
	return found;
}

function variableId(n: Ast): string | undefined {
	if (n.kind === 'DeclRefExpr') return n.referencedDecl?.id;
	if (['ImplicitCastExpr', 'ParenExpr'].includes(n.kind ?? '') && n.inner?.length === 1)
		return variableId(n.inner[0]);
}

type Scope = Map<string, string>;
type Site = Pick<OperatorStep, 'start' | 'end' | 'operator'> & {
	scope: Scope;
	target?: string;
	inputs?: string[];
	fn?: string;
};

/** Only rewrite Clang-provided expressions. No re-parsing, no evaluation of source text in JS. */
function prepare(code: string, functions: ReturnType<typeof definitions>, cpp: boolean) {
	const src = new TextEncoder().encode(code);
	const utf16 = new Map<number, number>();
	let byte = 0,
		unit = 0;
	for (const ch of code) {
		utf16.set(byte, unit);
		const c = ch.codePointAt(0)!;
		byte += c < 128 ? 1 : c < 2048 ? 2 : c < 65536 ? 3 : 4;
		unit += ch.length;
	}
	utf16.set(byte, unit);
	function span(n: Ast) {
		const a = n.range?.begin.offset;
		const b = n.range?.end.offset;
		if (a == null || b == null) return;
		const end = b + (n.range?.end.tokLen ?? 0);
		if (a >= end || end > src.length || !utf16.has(a) || !utf16.has(end)) return;
		return { start: utf16.get(a)!, end: utf16.get(end)! };
	}
	const sites: Site[] = [];
	const changes = new Map<number, { open: string; close: string }>();
	function at(index: number) {
		if (!changes.has(index)) changes.set(index, { open: '', close: '' });
		return changes.get(index)!;
	}
	let header =
		(cpp ? 'extern "C" ' : '') +
		'void __wi_emit(int, double) ' +
		'__attribute__((import_module("wasm_idle_step"), import_name("value")));\n';
	header += 'static inline void __wi_leave(int *frame){__wi_emit(-2048,0);}\n';
	const names = new Set(functions.map((f) => f.name));
	function wrap(
		n: Ast,
		value: Ast,
		operator: string,
		scope: Scope,
		type: string,
		target?: string,
		postName?: string,
		inputs: string[] = [],
		stream = false
	) {
		const site = span(n),
			arg = span(value);
		if (!site || !arg) return;
		if (sites.length >= 1024) throw new Error('Too many operator sites');
		const id = sites.length;
		if (operator === 'init' && n.loc?.offset != null)
			site.start = utf16.get(n.loc.offset) ?? site.start;
		sites.push({ ...site, operator, scope: new Map(scope), target, inputs });
		const f = '__wi_step_' + id;
		const ref =
			cpp && (assignments.has(operator) || operator === 'pre++' || operator === 'pre--');
		const ret = stream ? 'T&' : type + (ref ? '&' : '');
		const names = [...scope].filter(([, key]) => inputs.includes(key));
		const params = inputs.map((key) => names.find(([, id]) => id === key)![0]);
		if (stream) header += 'template<class T> ';
		header += 'static inline ' + ret + ' ' + f + '(' + ret + ' v';
		if (postName) header += ',const ' + type + '*after';
		for (let i = 0; i < params.length; i++) header += ',const int*p' + i;
		header += '){';
		// Auxiliary negative ids carry the actual value after a post-increment or input.
		if (postName) header += '__wi_emit(-1,(double)*after);';
		for (let i = 0; i < params.length; i++)
			header +=
				'if(' +
				(stream ? 'v' : 'v>' + i) +
				')__wi_emit(-' +
				(i + 1) +
				',(double)*p' +
				i +
				');';
		header += '__wi_emit(' + id + ',' + (stream ? '!!v' : '(double)v') + ');return v;}\n';
		at(arg.start).open += f + '((';
		at(arg.end).close =
			')' +
			(postName ? ',&' + postName : '') +
			params.map((x) => ',&' + x).join('') +
			')' +
			at(arg.end).close;
	}
	function visit(n: Ast, scope: Scope, parent?: Ast) {
		const children = n.inner ?? [],
			k = n.kind ?? '';
		if (skipped.has(k)) return;
		if (scopes.has(k)) scope = new Map(scope);
		const t = n.type?.qualType ?? '';
		const op = n.opcode;
		if (k === 'VarDecl' && n.name && n.id) {
			const init = children.at(-1);
			scope.delete(n.name);
			if (n.constexpr || n.storageClass === 'static' || n.storageClass === 'extern') return;
			const inner = new Map(scope);
			if (scalar.test(t)) {
				scope.set(n.name, n.id);
				if (init && init.kind !== 'InitListExpr' && !init.kind?.endsWith('Attr'))
					wrap(n, init, 'init', scope, t, n.id);
			}
			if (init) visit(init, inner, n);
			return;
		}
		// Save the caller's scope at the call expression, before entering a child.
		const member = k === 'CXXMemberCallExpr' && names.has(children[0]?.name ?? '');
		if (
			member ||
			(k === 'CallExpr' && names.has(children[0]?.inner?.[0]?.referencedDecl?.name ?? ''))
		) {
			const pos = span(n);
			if (pos) {
				const id = sites.push({ ...pos, operator: 'invoke', scope: new Map(scope) }) - 1;
				at(pos.start).open += '(__wi_emit(' + id + ',0),(';
				// A void expression cannot be passed to a typed tap. Record the return in
				// the caller using a sequenced comma expression that still has type void.
				let after = '';
				if (t === 'void') {
					const done =
						sites.push({ ...pos, operator: 'void call', scope: new Map(scope) }) - 1;
					after = ',__wi_emit(' + done + ',0)';
				}
				at(pos.end).close = ')' + after + ')' + at(pos.end).close;
			}
		}
		if ((k === 'CallExpr' || member) && scalar.test(t) && n.valueCategory === 'prvalue') {
			const callee = children[0]?.inner?.[0]?.referencedDecl?.name;
			const inputs: string[] = [];
			if (callee === 'scanf') {
				for (const arg of children.slice(2)) {
					if (arg.opcode !== '&' || arg.type?.qualType !== 'int *') break;
					const id = variableId(arg.inner![0]);
					if (!id || ![...scope.values()].includes(id)) break;
					inputs.push(id);
				}
			}
			wrap(n, n, 'call', scope, t, undefined, undefined, inputs);
		} else if (
			k === 'CXXOperatorCallExpr' &&
			children.length === 3 &&
			children[0]?.inner?.[0]?.referencedDecl?.name === 'operator>>' &&
			t.includes('istream') &&
			children[2].type?.qualType === 'int'
		) {
			const id = variableId(children[2]);
			if (id && [...scope.values()].includes(id))
				wrap(n, n, '>>', scope, t, undefined, undefined, [id], true);
		} else if (
			scalar.test(t) &&
			op &&
			(k === 'BinaryOperator' || k === 'CompoundAssignOperator')
		) {
			if (n.valueCategory === 'prvalue' || assignments.has(op))
				wrap(n, n, op, scope, t, assignments.has(op) ? variableId(children[0]) : undefined);
		} else if (k === 'UnaryOperator' && scalar.test(t) && op) {
			if (op === '++' || op === '--') {
				const key = variableId(children[0]);
				const name = [...scope].find(([, id]) => id === key)?.[0];
				wrap(
					n,
					n,
					(n.isPostfix ? 'post' : 'pre') + op,
					scope,
					t,
					key,
					n.isPostfix ? name : undefined
				);
			} else if (n.valueCategory === 'prvalue') wrap(n, n, op, scope, t);
		} else if (k === 'ConditionalOperator' && scalar.test(t) && n.valueCategory === 'prvalue') {
			wrap(n, n, '?:', scope, t);
		} else if (
			k === 'ArraySubscriptExpr' &&
			scalar.test(t) &&
			parent?.kind === 'ImplicitCastExpr' &&
			parent.valueCategory === 'prvalue'
		) {
			wrap(n, n, '[]', scope, t);
		}
		for (const child of children) visit(child, scope, n);
	}
	for (const { node, body, name } of functions) {
		const start = span(body)?.start,
			offset = node.loc?.offset;
		if (start == null || code[start] !== '{' || offset == null || !utf16.has(offset)) continue;
		const scope: Scope = new Map();
		let entry = 'int __wi_frame __attribute__((cleanup(__wi_leave)))=0;';
		for (const param of node.inner ?? []) {
			if (
				param.kind !== 'ParmVarDecl' ||
				!param.name ||
				!param.id ||
				!scalar.test(param.type?.qualType ?? '')
			)
				continue;
			scope.set(param.name, param.id);
			entry += '__wi_emit(-' + scope.size + ',(double)' + param.name + ');';
		}
		const id =
			sites.push({
				start: utf16.get(offset)!,
				end: utf16.get(offset + (node.loc?.tokLen ?? 0)) ?? start,
				operator: 'enter',
				fn: name,
				scope,
				inputs: [...scope.values()]
			}) - 1;
		at(start + 1).open += entry + '__wi_emit(' + id + ',' + scope.size + ');';
		visit(body, scope);
	}
	if (sites.length > 1024) throw new Error('Too many operator sites');
	let modified = header + '#line 1\n',
		last = 0;
	for (const [i, { open, close }] of [...changes].sort(([a], [b]) => a - b)) {
		modified += code.slice(last, i) + close + open;
		last = i;
	}
	return { sites, code: modified + code.slice(last) };
}

/**
 * Opt-in, single-translation-unit teaching trace. Run in a disposable worker.
 * Existing trace and LLDB modes do not pay for an AST pass or record/replay state.
 */
export async function recordClangOperators(
	options: BrowserClangRuntimeOptions,
	request: OperatorStepRequest
) {
	const { code, language, stdin = '', maxSteps = 4000 } = request;
	if (language !== 'C' && language !== 'CPP') throw new TypeError('Expected C or CPP');
	if (new TextEncoder().encode(code).byteLength > 48000)
		throw new RangeError('Source exceeds 48000 bytes');
	if (!Number.isSafeInteger(maxSteps) || maxSteps < 1 || maxSteps > 10000)
		throw new RangeError('maxSteps must be in [1, 10000]');
	const path = language === 'C' ? 'main.c' : 'main.cpp';
	const version = { cVersion: request.cVersion ?? '17', cppVersion: request.cppVersion ?? '17' };
	const args = request.compileArgs ?? [];
	let output = '';
	const runtime = new Runtime({
		...options,
		stdout: (s) => {
			if (output.length + s.length > 4 * 1024 * 1024)
				throw new Error('Clang output exceeds 4 MiB');
			output += s;
		}
	});
	await runtime.ready;
	let compiled;
	try {
		const { prefix, unit } = splitPreamble(code);
		const precompiled = prefix ? ['-include-pch', 'operator.pch'] : [];
		if (prefix) {
			await runtime.compile({
				code: prefix,
				input: 'operator.h',
				obj: 'operator.pch',
				language,
				...version,
				emitOperatorPreamble: true,
				compileArgs: [...args, '-w']
			});
			output = '';
		}
		await runtime.compile({
			code: unit,
			input: path,
			obj: 'operator-ast.o',
			language,
			...version,
			compileArgs: [...args, ...precompiled, '-ast-dump=json', '-w']
		});
		const functions = definitions(JSON.parse(output) as Ast, path);
		output = '';
		const plan = prepare(code, functions, language === 'CPP');
		const artifact = await runtime.compileArtifact(plan.code, {
			language,
			...version,
			fileName: path,
			compileArgs: [...args, '-O0', '-Wno-unused-value']
		});
		compiled = { artifact, sites: plan.sites };
	} catch (cause) {
		throw new Error(output.slice(-2000) || String(cause), { cause });
	}
	const { sites, artifact } = compiled;
	const events: OperatorStep[] = [];
	const pending = new Map<number, number>();
	const stack: { values: Map<string, number>; frame: OperatorFrame }[] = [];
	let nextId = 0;
	let truncated = false,
		input: string | null = stdin;
	const result = await executeBrowserClangArtifact(artifact, {
		signal: options.signal,
		maxOutputBytes: 65536,
		args: request.programArgs,
		stdin: () => {
			const chunk = input;
			input = null;
			return chunk || null;
		},
		extraImports: {
			wasm_idle_step: {
				value(id: number, value: number) {
					if (events.length >= maxSteps) {
						truncated = true;
						return;
					}
					if (id === -2048) {
						stack.pop();
						return;
					}
					if (id < 0) {
						if (id >= -1024) pending.set(-id - 1, value);
						return;
					}
					const site = sites[id];
					if (!site) throw new Error('Unknown operator id');
					const { start, end, operator, scope, target, inputs } = site;
					if (site.fn) {
						if (stack.length >= 128)
							throw new Error('Operator recording exceeded 128 nested calls');
						stack.push({
							values: new Map(),
							frame: { id: ++nextId, functionName: site.fn, start, locals: {} }
						});
					}
					const active = stack.at(-1);
					if (!active) throw new Error('Missing operator frame');
					const { values } = active;
					if (target) values.set(target, pending.get(0) ?? value);
					inputs?.forEach((key, i) => {
						if (pending.has(i)) values.set(key, pending.get(i)!);
					});
					pending.clear();
					const locals = Object.fromEntries(
						[...scope]
							.filter(([, key]) => values.has(key))
							.map(([k, key]) => [k, values.get(key)!])
					);
					active.frame = { ...active.frame, start, locals };
					if (operator !== 'invoke')
						events.push({
							start,
							end,
							operator,
							value,
							locals,
							frames: stack.map((s) => s.frame).reverse()
						});
				}
			}
		}
	});
	return { ...result, events, truncated };
}
