import {
	createOperatorTrace,
	fieldAddress,
	leaveFrame,
	writeAddress,
	type Scope,
	type Site
} from './operator-trace.js';
import Runtime from '../artifact-runtime.js';
import { executeBrowserClangArtifact } from '../browser-execution.js';
import type { BrowserClangRuntimeOptions } from '../types.js';

export interface OperatorFrame {
	id: number;
	functionName: string;
	start: number;
	locals: Record<string, number | string>;
}

export interface OperatorStep {
	/** Offsets are UTF-16, with an exclusive end. */
	start: number;
	end: number;
	operator: string;
	value: number | string;
	/** Innermost first. Each invocation has its own id, including recursive calls. */
	frames: OperatorFrame[];
	locals: Record<string, number | string>;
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
	previousDecl?: string;
	parentDeclContextId?: string;
	referencedMemberDecl?: string;
	isImplicit?: boolean;
	completeDefinition?: boolean;
	definitionData?: { isAggregate?: boolean };
	isBitfield?: boolean;
	tagUsed?: string;
	anyInit?: { id?: string; name?: string; type?: { qualType: string } };
	storageClass?: string;
	constexpr?: boolean;
	inner?: Ast[];
	range?: { begin: { offset?: number }; end: { offset?: number; tokLen?: number } };
	opcode?: string;
	type?: { qualType: string; desugaredQualType?: string };
	isPostfix?: boolean;
	valueCategory?: string;
	castKind?: string;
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

interface Definition {
	name: string;
	node: Ast;
	body: Ast;
	owner?: string;
}
const callable = new Set([
	'FunctionDecl',
	'CXXMethodDecl',
	'CXXConstructorDecl',
	'CXXDestructorDecl',
	'CXXConversionDecl'
]);
function definitions(unit: Ast, path: string) {
	const found: Definition[] = [];
	const previous = new Map<string, string>();
	const staticMethods = new Set<string>();
	const owners = new Map<string, string>();
	const records = new Map<string, Ast>();
	function scan(node: Ast, owner?: string) {
		if (node.isImplicit || node.loc?.includedFrom || (node.loc?.file && node.loc.file !== path))
			return;
		if (
			[
				'TranslationUnitDecl',
				'NamespaceDecl',
				'LinkageSpecDecl',
				'CXXRecordDecl',
				'FriendDecl'
			].includes(node.kind ?? '')
		) {
			if (node.kind === 'CXXRecordDecl' && node.name && node.completeDefinition) {
				owner = node.name;
				if (node.id) owners.set(node.id, owner);
				records.set(owner, node);
			}
			for (const child of node.inner ?? []) scan(child, owner);
			return;
		}
		if (!callable.has(node.kind ?? '') || !node.id || !node.name || node.constexpr) return;
		if (node.previousDecl) previous.set(node.id, node.previousDecl);
		if (node.storageClass === 'static' || staticMethods.has(node.previousDecl ?? ''))
			staticMethods.add(node.id);
		const body = node.inner?.find((c) => c.kind === 'CompoundStmt');
		if (!body) return;
		const receiver =
			node.kind === 'FunctionDecl' || staticMethods.has(node.id)
				? undefined
				: (owners.get(node.parentDeclContextId ?? '') ?? owner);
		found.push({ name: node.name, node, body, owner: receiver });
	}
	scan(unit);
	if (!found.some((f) => f.name === 'main'))
		throw new Error('No definition of main in the input file');
	const byId = new Map<string, Definition>();
	for (const fn of found) {
		for (let id = fn.node.id; id && !byId.has(id); id = previous.get(id)) byId.set(id, fn);
	}
	return { found, byId, records };
}

function objectType(n: Ast, records: Map<string, Ast>) {
	const raw = n.type?.desugaredQualType ?? n.type?.qualType ?? '';
	const name = raw
		.replace(/^(?:const |struct |class )+/u, '')
		.replace(/\s*&&?$/u, '')
		.split('::')
		.at(-1)!;
	return records.has(name) ? name : undefined;
}

function stripWrappers(n: Ast | undefined): Ast | undefined {
	while (
		n &&
		[
			'ExprWithCleanups',
			'CXXBindTemporaryExpr',
			'MaterializeTemporaryExpr',
			'ParenExpr',
			'ImplicitCastExpr',
			'CXXFunctionalCastExpr'
		].includes(n.kind ?? '') &&
		n.inner?.length === 1
	)
		n = n.inner[0];
	return n;
}

// Aggregate initialization initializes the omitted scalar members too. A bare
// declaration or a return of unknown origin gives no such guarantee.
function returnsAggregate(body: Ast) {
	let found = false;
	function check(node: Ast): boolean {
		if (node.kind === 'ReturnStmt') {
			found = true;
			return stripWrappers(node.inner?.[0])?.kind === 'InitListExpr';
		}
		if (node.kind === 'LambdaExpr' || node.kind === 'CXXRecordDecl') return true;
		return (node.inner ?? []).every(check);
	}
	return check(body) && found;
}

const thisKey = '@this';

function fieldTarget(n: Ast | undefined) {
	const field = stripWrappers(n);
	if (field?.kind !== 'MemberExpr' || !field.name) return;
	const obj = stripWrappers(field.inner?.[0]);
	const base =
		obj?.kind === 'CXXThisExpr'
			? thisKey
			: obj?.kind === 'DeclRefExpr'
				? obj.referencedDecl?.id
				: undefined;
	if (base) return { base, field: field.name };
}

function variableId(n: Ast): string | undefined {
	if (n.kind === 'DeclRefExpr') return n.referencedDecl?.id;
	if (['ImplicitCastExpr', 'ParenExpr'].includes(n.kind ?? '') && n.inner?.length === 1)
		return variableId(n.inner[0]);
}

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
	header += 'static inline void __wi_leave(int *frame){__wi_emit(' + leaveFrame + ',0);}\n';
	const { found, byId, records } = functions;
	const resultSites = new Map<Ast, Site>();
	function bindResult(site: Site, key: string, expression: Ast | undefined) {
		const init = stripWrappers(expression);
		const result = init && resultSites.get(init);
		if (!result || !objectType(init, records)) return;
		(site.bindings ??= new Map()).set(key, result);
	}
	const aggregateCalls = new Set<Ast>();
	const aggregateFunctions = new Set(found.filter((f) => cpp && returnsAggregate(f.body)));
	function fieldNames(type: string, constructor?: Ast) {
		const record = records.get(type);
		if (!record || record.tagUsed === 'union') return [];
		if (!constructor && !record.definitionData?.isAggregate) return [];
		const initialized = new Set(constructor?.inner?.map((n) => n.anyInit?.id));
		return (record.inner ?? []).flatMap((field) =>
			field.kind === 'FieldDecl' &&
			field.name &&
			!field.isBitfield &&
			scalar.test(field.type?.qualType ?? '') &&
			(!constructor || initialized.has(field.id))
				? [field.name]
				: []
		);
	}
	function sampleFields(fields: string[], prefix: string, offset = 0) {
		if (fields.length + offset > 1024) throw new Error('Too many operator samples');
		return fields
			.map((name, i) => {
				const field = prefix + name;
				return (
					'__wi_emit(' +
					fieldAddress(i) +
					',(unsigned long)__builtin_addressof(' +
					field +
					'));' +
					'__wi_emit(-' +
					(offset + i + 1) +
					',(double)' +
					field +
					');'
				);
			})
			.join('');
	}
	// __builtin_addressof bypasses a user-defined operator&.
	if (cpp)
		header +=
			'template<class T> static inline T& __wi_ref(int id,T& v){__wi_emit(id,(unsigned long)__builtin_addressof(v));return v;}\n';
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
		const write =
			assignments.has(operator) || ['pre++', 'post++', 'pre--', 'post--'].includes(operator)
				? fieldTarget(n.inner?.[0])
				: undefined;
		if (cpp && write && operator.startsWith('post')) {
			const receiver = [...scope].find(([, id]) => id === write.base)?.[0];
			if (receiver) postName = receiver + (write.base === thisKey ? '->' : '.') + write.field;
		}
		sites.push({ ...site, operator, scope: new Map(scope), target, inputs, write });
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
		if (cpp && records.size && (ref || postName)) {
			header +=
				'__wi_emit(' + writeAddress + ',(unsigned long)' + (ref ? '&v' : 'after') + ');';
		}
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
		// An implicit construction has no independent expression to wrap. Observe the
		// destination only after the declaration, including for auto and deleted moves.
		if (cpp && k === 'DeclStmt' && parent?.kind === 'CompoundStmt') {
			const statement = span(n);
			for (const decl of children) {
				visit(decl, scope, n);
				const name = decl.name,
					key = decl.id,
					type = objectType(decl, records);
				const pos = span(decl);
				if (
					!type ||
					!statement ||
					code[statement.end - 1] !== ';' ||
					!pos ||
					!name ||
					!key ||
					decl.kind !== 'VarDecl' ||
					decl.storageClass ||
					decl.constexpr ||
					decl.loc?.offset == null
				)
					continue;
				const init = stripWrappers(decl.inner?.at(-1));
				const fields =
					init && (init.kind === 'InitListExpr' || aggregateCalls.has(init))
						? fieldNames(type)
						: [];
				scope.set(name, key);
				pos.start = utf16.get(decl.loc.offset) ?? pos.start;
				const id =
					sites.push({
						...pos,
						operator: 'init',
						scope: new Map(scope),
						target: key,
						objectType: type,
						fields
					}) - 1;
				bindResult(sites[id], key, init);
				at(statement.end).open +=
					sampleFields(fields, name + '.') +
					'__wi_emit(' +
					id +
					',(unsigned long)__builtin_addressof(' +
					name +
					'));';
			}
			return;
		}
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

		if (k === 'CXXRewrittenBinaryOperator') {
			// C++20 can synthesize !(a == b) for a != b. The implicit ! starts
			// at the token between the operands and cannot be wrapped as source.
			const semantic = children[0];
			const negated = semantic?.kind === 'UnaryOperator' && semantic.opcode === '!';
			if (scalar.test(t) && n.valueCategory === 'prvalue')
				wrap(n, n, negated ? '!=' : 'comparison', scope, t);
			const comparison = negated ? semantic.inner?.[0] : semantic;
			if (comparison?.kind === 'CXXOperatorCallExpr')
				for (const operand of comparison.inner?.slice(1) ?? [])
					visit(operand, scope, comparison);
			return;
		}
		const member = k === 'CXXMemberCallExpr';
		const call = k === 'CallExpr' || k === 'CXXOperatorCallExpr' || member;
		const callee = call ? stripWrappers(children[0]) : undefined;
		const fn = byId.get(callee?.referencedMemberDecl ?? callee?.referencedDecl?.id ?? '');
		const overloaded = fn?.name.startsWith('operator') ? fn.name : undefined;
		const resultOp = overloaded ?? 'call';
		// Match compiler-selected declarations, not spelling. No by-value helper may
		// materialize a class prvalue or read through a scalar lvalue used as a target.
		const pos = span(n);
		const implicitConversion =
			fn?.node.kind === 'CXXConversionDecl' && parent?.castKind === 'UserDefinedConversion';
		const readValue = n.valueCategory === 'prvalue' || parent?.castKind === 'LValueToRValue';
		let invocation: Site | undefined;
		if (fn && pos && !implicitConversion && overloaded !== 'operator->') {
			const site: Site = {
				...pos,
				operator: 'invoke',
				definition: fn.node.id,
				scope: new Map(scope)
			};
			invocation = site;
			const id = sites.push(site) - 1;
			at(pos.start).open += '(__wi_emit(' + id + ',0),(';
			let after = '';
			if (t === 'void') {
				const done =
					sites.push({ ...pos, operator: 'void call', scope: new Map(scope) }) - 1;
				after = ',__wi_emit(' + done + ',0)';
			} else if (n.valueCategory === 'lvalue' && objectType(n, records)) {
				const done =
					sites.push({
						...pos,
						operator: resultOp,
						scope: new Map(scope),
						objectType: objectType(n, records)
					}) - 1;
				at(pos.start).open += '__wi_ref(' + done + ',(';
				after = '))';
			} else if (!scalar.test(t) || !readValue) {
				const suffix =
					n.valueCategory === 'lvalue' ? '&' : n.valueCategory === 'xvalue' ? '&&' : '';
				site.returns = { type: t + suffix, operator: resultOp };
				resultSites.set(n, site);
				if (aggregateFunctions.has(fn)) aggregateCalls.add(n);
			}
			at(pos.end).close = ')' + after + ')' + at(pos.end).close;
		}
		if ((k === 'CallExpr' || fn) && !implicitConversion && scalar.test(t) && readValue) {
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
			wrap(n, n, resultOp, scope, t, undefined, undefined, inputs);
		} else if (
			k === 'CXXOperatorCallExpr' &&
			!fn &&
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
		if (invocation && fn) {
			// For a member operator the implicit receiver is the first operand.
			// For an explicit method call Clang puts it inside the MemberExpr.
			let arg = 1;
			if (fn.owner)
				bindResult(invocation, thisKey, member ? callee?.inner?.[0] : children[arg++]);
			for (const param of fn.node.inner ?? []) {
				if (param.kind !== 'ParmVarDecl') continue;
				const value = children[arg++];
				if (param.id && param.name && objectType(param, records))
					bindResult(invocation, param.id, value);
			}
		}
	}
	for (const { node, body, name, owner } of found) {
		const start = span(body)?.start,
			offset = node.loc?.offset;
		if (start == null || code[start] !== '{' || offset == null || !utf16.has(offset)) continue;
		const scope: Scope = new Map();
		const objectInputs = new Map<string, string>();
		const ctor = node.kind === 'CXXConstructorDecl';
		const dtor = node.kind === 'CXXDestructorDecl';
		let entry = 'int __wi_frame __attribute__((cleanup(__wi_leave)))=0;';
		for (const param of node.inner ?? []) {
			if (param.kind !== 'ParmVarDecl' || !param.name || !param.id) continue;
			const type = objectType(param, records);
			if (!type && !scalar.test(param.type?.qualType ?? '')) continue;
			scope.set(param.name, param.id);
			if (type) objectInputs.set(param.id, type);
			const value = type
				? '(unsigned long)__builtin_addressof(' + param.name + ')'
				: param.name;
			entry += '__wi_emit(-' + scope.size + ',(double)' + value + ');';
		}
		const inputs = [...scope.values()];
		// Only sample scalar members known to have been initialized at body entry.
		const fields = ctor && owner ? fieldNames(owner, node) : [];
		entry += sampleFields(fields, 'this->', inputs.length);
		if (owner) scope.set('this', thisKey);
		const begin = utf16.get(offset)!;
		const end = code.startsWith(name, begin)
			? begin + name.length
			: (utf16.get(offset + (node.loc?.tokLen ?? 0)) ?? start);
		const id =
			sites.push({
				start: begin,
				end,
				operator: ctor ? 'construct' : dtor ? 'destroy' : 'enter',
				fn: name,
				definition: node.id,
				scope,
				inputs,
				objectInputs,
				fields,
				objectType: owner,
				target: owner ? thisKey : undefined
			}) - 1;
		at(start + 1).open +=
			entry +
			'__wi_emit(' +
			id +
			',' +
			(owner ? '(unsigned long)this' : inputs.length) +
			');';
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
	const trace = createOperatorTrace(sites, maxSteps);
	let input: string | null = stdin;
	const result = await executeBrowserClangArtifact(artifact, {
		signal: options.signal,
		maxOutputBytes: 65536,
		args: request.programArgs,
		stdin: () => {
			const chunk = input;
			input = null;
			return chunk || null;
		},
		extraImports: { wasm_idle_step: { value: trace.value } }
	});
	return { ...result, events: trace.events, truncated: trace.truncated };
}
