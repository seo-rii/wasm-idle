import { collectionHelpers, collectionType } from './operator-stl.js';
import {
	type Field,
	fieldAddress,
	leaveFrame,
	writeAddress,
	type Scope,
	type Site
} from './operator-trace.js';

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
	hasInClassInitializer?: boolean;
	access?: string;
	explicitlyDefaulted?: string;
	ctorType?: { qualType: string };
	zeroing?: boolean;
	value?: string | number;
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
	referencedDecl?: { id?: string; name?: string; type?: { qualType?: string } };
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
export function splitPreamble(code: string) {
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
	guard?: string;
	display?: string;
}
const callable = new Set([
	'FunctionDecl',
	'CXXMethodDecl',
	'CXXConstructorDecl',
	'CXXDestructorDecl',
	'CXXConversionDecl'
]);
export function definitions(unit: Ast, path: string) {
	const found: Definition[] = [];
	const previous = new Map<string, string>();
	const staticMethods = new Set<string>();
	const owners = new Map<string, string>();
	const records = new Map<string, Ast>();
	function scan(node: Ast, owner?: string, guard = '', display?: string) {
		if (node.isImplicit || node.loc?.includedFrom || (node.loc?.file && node.loc.file !== path))
			return;
		// Only instantiated bodies carry resolved types, overloads and member layouts.
		if (node.kind === 'FunctionTemplateDecl' || node.kind === 'ClassTemplateDecl') {
			const params = (node.inner ?? []).filter(
				(c) => c.kind?.endsWith('TemplateParmDecl') || c.kind === 'TemplateTypeParmDecl'
			);
			for (const instance of node.inner ?? []) {
				const args = (instance.inner ?? []).filter((c) => c.kind === 'TemplateArgument');
				if (!args.length || !instance.name) continue;
				const types = args.map((a) => a.type?.qualType ?? String(a.value ?? '?'));
				const specialization = instance.name + '<' + types.join(', ') + '>';
				const tests = args.map((a, i) => {
					const name = params[i]?.name;
					if (!name) return '';
					const visibleRecord = records.get(types[i]);
					const declaredBeforeTemplate =
						visibleRecord?.loc?.offset != null &&
						node.loc?.offset != null &&
						visibleRecord.loc.offset < node.loc.offset &&
						/^\w+$/u.test(types[i]);
					if (a.type && (scalar.test(types[i]) || declaredBeforeTemplate))
						return '__is_same(' + name + ',' + types[i] + ')';
					if (a.value != null && /^-?\d+$/u.test(types[i])) return name + '==' + types[i];
					return '';
				});
				const condition = tests.every(Boolean)
					? [guard, ...tests].filter(Boolean).join(' && ')
					: '';
				scan(instance, owner, condition, specialization);
			}
			return;
		}
		if (
			[
				'TranslationUnitDecl',
				'ClassTemplateSpecializationDecl',
				'NamespaceDecl',
				'LinkageSpecDecl',
				'CXXRecordDecl',
				'FriendDecl'
			].includes(node.kind ?? '')
		) {
			if (
				(node.kind === 'CXXRecordDecl' ||
					node.kind === 'ClassTemplateSpecializationDecl') &&
				node.name &&
				node.completeDefinition
			) {
				owner = display ?? node.name;
				if (node.id) owners.set(node.id, owner);
				records.set(owner, node);
			}
			for (const child of node.inner ?? []) scan(child, owner, guard);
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
		found.push({ name: node.name, node, body, owner: receiver, guard, display });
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
		.replace(/^(?:\w+::)+/u, '');
	return records.has(name) ? name : collectionType(raw);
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
	let obj = stripWrappers(n);
	const path: string[] = [];
	while (obj?.kind === 'MemberExpr' && obj.name) {
		path.unshift(obj.name);
		obj = stripWrappers(obj.inner?.[0]);
	}
	if (!path.length) return;
	const base =
		obj?.kind === 'CXXThisExpr'
			? thisKey
			: obj?.kind === 'DeclRefExpr'
				? obj.referencedDecl?.id
				: undefined;
	if (base) return { base, field: path.join('.') };
}

function variableId(n: Ast): string | undefined {
	if (n.kind === 'DeclRefExpr') return n.referencedDecl?.id;
	if (['ImplicitCastExpr', 'ParenExpr'].includes(n.kind ?? '') && n.inner?.length === 1)
		return variableId(n.inner[0]);
}

/** Only rewrite Clang-provided expressions. No re-parsing, no evaluation of source text in JS. */
export function prepare(
	code: string,
	functions: ReturnType<typeof definitions>,
	cpp: boolean,
	emitDeclaration?: string
) {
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
	type Edits = Map<number, { open: string; close: string; skip?: number }>;
	let changes: Edits = new Map();
	function at(index: number) {
		if (!changes.has(index)) changes.set(index, { open: '', close: '' });
		return changes.get(index)!;
	}
	let header =
		emitDeclaration ??
		(cpp ? 'extern "C" ' : '') +
			'void __wi_emit(int, double) ' +
			'__attribute__((import_module("wasm_idle_step"), import_name("value")));\n';
	header += 'static inline void __wi_leave(int *frame){__wi_emit(' + leaveFrame + ',0);}\n';
	const { found, byId, records } = functions;
	let aliasBinders = '';
	const helperOffset = header.length;
	let traceStores = false;
	let usesCollections = false,
		external = false;
	function capture(type: string, expression: string, borrow = false) {
		if (!type.startsWith('std::')) return '';
		usesCollections = true;
		return (borrow ? '__wi_capture<__wi_query>(' : '__wi_capture(') + expression + ');';
	}
	const resultSites = new Map<Ast, Site>();
	function bindResult(site: Site, key: string, expression: Ast | undefined) {
		const init = stripWrappers(expression);
		const result = init && resultSites.get(init);
		if (!result || !objectType(init, records)) return;
		(site.bindings ??= new Map()).set(key, result);
	}
	const aggregateCalls = new Set<Ast>();
	const aggregateFunctions = new Set(found.filter((f) => cpp && returnsAggregate(f.body)));
	function implicitConstructor(type: string, init: Ast | undefined) {
		if (init?.kind !== 'CXXConstructExpr' && init?.kind !== 'CXXTemporaryObjectExpr') return;
		const signature = init.ctorType?.qualType;
		const ctor = records
			.get(type)
			?.inner?.find(
				(c) =>
					c.kind === 'CXXConstructorDecl' &&
					(c.isImplicit || c.explicitlyDefaulted === 'default') &&
					c.type?.qualType === signature
			);
		if (!ctor) return;
		const param = ctor.inner?.find((c) => c.kind === 'ParmVarDecl');
		if (!param) return 'default';
		if (objectType(param, records) !== type) return;
		return param.type?.qualType.endsWith('&&') ? 'move' : 'copy';
	}

	function copyOrigin(init: Ast | undefined) {
		let arg = stripWrappers(init?.inner?.[0]);
		if (arg?.kind === 'CXXStaticCastExpr') arg = arg.inner?.[0];
		else if (
			arg?.kind === 'CallExpr' &&
			stripWrappers(arg.inner?.[0])?.referencedDecl?.name === 'move'
		)
			arg = arg.inner?.[1];
		return arg && variableId(arg);
	}

	// Record addresses even for an uninitialized scalar so later stores through
	// references are visible. Only read it if initialization is known to have run.
	function fieldPlan(type: string, init: Ast | undefined, prefix: string, offset = 0) {
		let emitted = '',
			slot = 0;
		function collect(
			type: string,
			expr: Ast | undefined,
			base: string,
			depth: number
		): Field[] {
			const record = records.get(type);
			if (!record || record.tagUsed === 'union' || depth >= 8) return [];
			const ctor = expr?.kind === 'CXXConstructorDecl';
			const aggregate =
				record.definitionData?.isAggregate &&
				!!expr &&
				(expr.kind === 'InitListExpr' || aggregateCalls.has(expr));
			const defaulted = implicitConstructor(type, expr) === 'default';
			const defaultCtor = defaulted
				? record.inner?.find(
						(n) =>
							n.kind === 'CXXConstructorDecl' &&
							n.type?.qualType === expr?.ctorType?.qualType
					)
				: undefined;
			let accessible = record.tagUsed !== 'class';
			let index = 0;
			const fields: Field[] = [];
			for (const decl of record.inner ?? []) {
				if (decl.kind === 'AccessSpecDecl') accessible = decl.access === 'public';
				if (decl.kind !== 'FieldDecl') continue;
				const i = index++;
				if ((!ctor && !accessible) || !decl.name || decl.isBitfield || slot >= 128)
					continue;
				const t = decl.type?.qualType ?? '';
				if (t.includes('&') || t.includes('volatile')) continue;
				const nested = objectType(decl, records);
				if (!nested && !scalar.test(t.replace(/^const /u, ''))) continue;
				const name = decl.name;
				const path = base + name;
				const sample = slot++;
				const initializer = ctor
					? expr.inner?.find((c) => c.anyInit?.id === decl.id)
					: undefined;
				emitted +=
					'__wi_emit(' +
					fieldAddress(sample) +
					',(__UINTPTR_TYPE__)__builtin_addressof(' +
					path +
					'));';
				if (nested) {
					emitted += capture(nested, path);
					let child = stripWrappers(
						initializer?.inner?.[0] ?? (aggregate ? expr?.inner?.[i] : undefined)
					);
					if (
						child?.kind === 'CXXDefaultInitExpr' ||
						(!child && defaulted && decl.hasInClassInitializer)
					)
						child = stripWrappers(decl.inner?.at(-1));
					if (!child && defaulted)
						child = defaultCtor?.inner?.find((n) => n.anyInit?.id === decl.id)
							?.inner?.[0];
					fields.push({
						name,
						slot: sample,
						type: nested,
						children: collect(nested, child, path + '.', depth + 1)
					});
				} else {
					const initialized =
						!!initializer ||
						!!aggregate ||
						(defaulted && (decl.hasInClassInitializer || expr?.zeroing));
					if (initialized)
						emitted +=
							'__wi_emit(-' + (offset + sample + 1) + ',(double)' + path + ');';
					fields.push({ name, slot: sample });
				}
			}
			return fields;
		}
		const fields = collect(type, init, prefix, 0);
		if (slot + offset > 1024) throw new Error('Too many operator samples');
		return { fields, emitted };
	}
	// __builtin_addressof bypasses a user-defined operator&.
	if (cpp)
		header +=
			'template<class T> static inline T& __wi_ref(int id,T& v){__wi_emit(id,(__UINTPTR_TYPE__)__builtin_addressof(v));return v;}\n';
	const postBindings = new Map<Ast, string>();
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
		sites.push({
			...site,
			operator,
			scope: new Map(scope),
			target,
			inputs,
			write: write?.field.includes('.') ? undefined : write
		});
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
				'__wi_emit(' + writeAddress + ',(__UINTPTR_TYPE__)' + (ref ? '&v' : 'after') + ');';
		}
		const dest = stripWrappers(n.inner?.[0]);
		const indirect =
			dest &&
			(dest.kind !== 'DeclRefExpr' || dest.referencedDecl?.type?.qualType?.includes('&'));
		const post =
			cpp && indirect && operator.startsWith('post') && !postName && dest && span(dest);
		if (post) {
			const name = '__wi_target_' + id;
			aliasBinders +=
				'static ' +
				type +
				'* ' +
				name +
				'; static inline ' +
				type +
				'& ' +
				name +
				'_bind(' +
				type +
				'& x){' +
				name +
				'=&x;return x;}\n';
			postBindings.set(dest!, name + '_bind');
			header += '__wi_store(*' + name + ');';
		} else if (cpp && indirect && (ref || postName))
			header += '__wi_store(' + (ref ? 'v' : '*after') + ');';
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
	// Capture the owning container, not the result of an indexing expression.
	// Repeating a subscript could insert a key or evaluate i++ twice.
	function collectionRoot(input: Ast | undefined, scope: Scope): string | undefined {
		const n = stripWrappers(input);
		if (!n) return;
		const args = n.inner ?? [];
		if (n.kind === 'CXXOperatorCallExpr') return collectionRoot(args[1], scope);
		if (
			n.kind === 'CallExpr' &&
			['begin', 'end'].includes(stripWrappers(args[0])?.referencedDecl?.name ?? '')
		)
			return collectionRoot(args[1], scope);
		if (n.kind === 'CXXMemberCallExpr') return collectionRoot(args[0]?.inner?.[0], scope);
		if (n.kind === 'UnaryOperator' && n.opcode === '*') return collectionRoot(args[0], scope);
		if (!objectType(n, records)?.startsWith('std::')) return;
		if (
			n.kind === 'DeclRefExpr' &&
			n.referencedDecl?.name &&
			scope.get(n.referencedDecl.name) === n.referencedDecl.id
		)
			return n.referencedDecl.name;
		const member = fieldTarget(n);
		if (!member) return;
		const receiver = [...scope].find(([, key]) => key === member.base)?.[0];
		if (receiver) return receiver + (member.base === thisKey ? '->' : '.') + member.field;
	}
	const methods = new Set([
		'push_back',
		'pop_back',
		'push_front',
		'pop_front',
		'emplace_front',
		'insert_after',
		'emplace_after',
		'erase_after',
		'reverse',
		'sort',
		'remove',
		'remove_if',
		'splice',
		'splice_after',
		'unique',
		'fill',
		'emplace_back',
		'assign',
		'insert',
		'insert_or_assign',
		'try_emplace',
		'emplace',
		'emplace_hint',
		'erase',
		'clear',
		'resize',
		'swap',
		'append',
		'replace',
		'merge',
		'at',
		'front',
		'back',
		'size',
		'empty',
		'count',
		'contains',
		'reserve',
		'rehash',
		'shrink_to_fit'
	]);
	const operators = new Set([
		'operator[]',
		'operator=',
		'operator+=',
		'operator++',
		'operator--'
	]);
	const algorithms = new Set([
		'sort',
		'stable_sort',
		'reverse',
		'fill',
		'iota',
		'swap',
		'getline',
		'erase',
		'erase_if'
	]);
	// Clang has already applied conversions at the call site. A mutable
	// scalar lvalue is a reference argument, unlike an lvalue-to-rvalue
	// conversion for a by-value parameter. Preserve each evaluation once.
	function outputs(n: Ast, later = false) {
		const functor =
			n.kind === 'CXXOperatorCallExpr' &&
			stripWrappers(n.inner?.[0])?.referencedDecl?.name === 'operator()';
		if (!functor && n.kind !== 'CallExpr' && n.kind !== 'CXXMemberCallExpr') return;
		const args = n.inner ?? [];
		const callee = stripWrappers(args[0]);
		const fn = callee?.referencedDecl;
		if (byId.has(fn?.id ?? callee?.referencedMemberDecl ?? '')) return;
		if (
			n.kind === 'CXXMemberCallExpr' &&
			(methods.has(callee?.name ?? '') ||
				!callee?.name ||
				collectionType(
					stripWrappers(callee.inner?.[0])?.type?.desugaredQualType ??
						stripWrappers(callee.inner?.[0])?.type?.qualType ??
						''
				))
		)
			return;
		const name = fn?.name ?? '';
		const bytes = ['memset', 'memmove', 'memcpy', 'wmemset'].includes(name);
		const counted = bytes || name === 'fill_n' || name === 'copy_n';
		if (algorithms.has(name) && name !== 'swap') return;
		const destinations: Ast[] = [];
		const count = counted ? args[bytes ? 3 : 2] : undefined;
		if (counted && (!count || !span(count))) return;
		for (const [i, arg] of args.entries()) {
			if (!i || !span(arg) || arg.kind === 'CXXDefaultArgExpr' || arg === count) continue;
			if (counted && i !== (name === 'copy_n' ? 3 : 1)) continue;
			const type = arg.type?.desugaredQualType ?? arg.type?.qualType ?? '';
			if (type.includes('const') || type.includes('volatile')) continue;
			const pointee = type.replace(/\s*\*$/u, '');
			const pointer =
				pointee !== type &&
				(counted ||
					scalar.test(pointee) ||
					pointee === 'void' ||
					pointee === 'value_type' ||
					pointee === 'mapped_type' ||
					/^(?:unsigned )?long long$/u.test(pointee));
			const reference =
				arg.valueCategory === 'lvalue' &&
				(scalar.test(type) || /^(?:unsigned )?long long$/u.test(type));
			if (pointer || reference) destinations.push(arg);
		}
		const opaque =
			!counted &&
			![
				'swap',
				'exchange',
				'scanf',
				'sscanf',
				'fscanf',
				'frexp',
				'modf',
				'begin',
				'end',
				'move',
				'forward',
				'addressof'
			].includes(name);
		if (destinations.length || (later && opaque))
			return { destinations, count, bytes: bytes && name !== 'wmemset', opaque };
	}
	// A later call without any pointer arguments can still use an escaped
	// pointer. Decide once across the translation unit, including helpers
	// preceding the declaration of the watched container.
	function hasNode(n: Ast, predicate: (x: Ast) => boolean): boolean {
		return (
			predicate(n) ||
			(!skipped.has(n.kind ?? '') && !!n.inner?.some((c) => hasNode(c, predicate)))
		);
	}
	// A thread constructor can copy a pointer into a closure without
	// passing it through a separate opaque call site.
	const threaded =
		cpp &&
		found.some((f) =>
			hasNode(f.node, (n) =>
				/^(?:class )?std::(?:__\w+::)?(?:j?thread|(?:shared_)?future<.*>)$/u.test(
					n.type?.desugaredQualType ?? n.type?.qualType ?? ''
				)
			)
		);
	// Address erasure and captured data() pointers can bypass the argument
	// hooks entirely. Register flat owners before those pointers escape.
	const indirect =
		cpp &&
		found.some((f) =>
			hasNode(
				f.node,
				(n) =>
					(n.kind === 'MemberExpr' && n.name === 'data') ||
					// A native custom allocator may hand a lesson a shared
					// mapping even if its data pointer never escapes.
					(Boolean(emitDeclaration) &&
						n.kind === 'VarDecl' &&
						/\b(?:vector|basic_string)<[^<>,]+,\s*(?!\s*(?:std::)?allocator<)/u.test(
							n.type?.desugaredQualType ?? n.type?.qualType ?? ''
						)) ||
					n.kind === 'CXXReinterpretCastExpr'
			)
		);
	const watchWrites =
		cpp &&
		(threaded || indirect || found.some((f) => hasNode(f.node, (n) => !!outputs(n)?.opaque))) &&
		found.some((f) => hasNode(f.node, (n) => !!objectType(n, records)?.startsWith('std::')));
	function observeOutputs(n: Ast, scope: Scope, readValue: boolean) {
		if (!usesCollections && !watchWrites) return false;
		const output = outputs(n, watchWrites);
		const pos = span(n);
		if (!output || !pos) return false;
		const { destinations, count, bytes, opaque } = output;
		const type = n.type?.qualType ?? '';
		const hasResult = scalar.test(type) && readValue;
		const id = hasResult
			? -1
			: sites.push({
					...pos,
					operator: 'call',
					scope: new Map(scope),
					collectionResult: type === 'void' ? 'void' : 'preview'
				}) - 1;
		if (hasResult) {
			const args = n.inner ?? [];
			const inputs: string[] = [];
			if (stripWrappers(args[0])?.referencedDecl?.name === 'scanf') {
				for (const arg of args.slice(2)) {
					const key = arg.opcode === '&' && arg.inner?.[0] && variableId(arg.inner[0]);
					if (key && [...scope.values()].includes(key)) inputs.push(key);
				}
			}
			wrap(n, n, 'call', scope, type, undefined, undefined, inputs);
		}
		const local = '__wi_args_' + sites.length;
		for (const arg of destinations) argumentHooks.set(arg, local + '.arg((');
		if (count) argumentHooks.set(count, local + '.count((');
		at(pos.start).open +=
			'([&]()->decltype(auto){__wi_external ' +
			local +
			'(' +
			id +
			',' +
			(destinations.length + Number(!!count)) +
			',' +
			bytes +
			',' +
			(watchWrites && opaque) +
			');return (';
		at(pos.end).close = ');}())' + at(pos.end).close;
		external = usesCollections = true;
		return true;
	}
	// Retain conservative observation for opaque container and iterator arguments.
	const escaped = new Set<string>();
	function escape(input: Ast | undefined) {
		if (input?.kind === 'DeclRefExpr' && input.referencedDecl?.id)
			escaped.add(input.referencedDecl.id);
		for (const child of input?.inner ?? []) escape(child);
	}
	function scanEscapes(n: Ast) {
		const args = n.inner ?? [];
		if (n.kind === 'LambdaExpr') {
			escape(n);
			return;
		}
		if (n.kind === 'CXXForRangeStmt') {
			if (args.length) scanEscapes(args.at(-1)!);
			return;
		}
		if (n.kind === 'CallExpr') {
			const fn = stripWrappers(args[0])?.referencedDecl;
			if (!byId.has(fn?.id ?? '') && !algorithms.has(fn?.name ?? '')) {
				const tracked = outputs(n);
				for (const arg of args.slice(1))
					if (
						!tracked?.destinations.includes(arg) &&
						!arg.type?.qualType.startsWith('const ') &&
						(arg.valueCategory === 'lvalue' ||
							/iterator|[*]/u.test(arg.type?.qualType ?? ''))
					)
						escape(arg);
			}
		}
		for (const arg of args) scanEscapes(arg);
	}
	// Only follow a chain of Clang-resolved accessors. The argument wrapper
	// takes the same size_type conversion as operator[]/at and returns that
	// value to the original expression. Never copy the index source into a log.
	const selectors = new Map<Ast, number>();
	const indexArguments = new Map<Ast, number>();
	const argumentHooks = new Map<Ast, string>();
	function route(input: Ast | undefined, scope: Scope, local?: string): number[] | undefined {
		const n = stripWrappers(input);
		if (!n) return;
		if (n.kind === 'DeclRefExpr' || n.kind === 'MemberExpr') {
			const key = n.referencedDecl?.id ?? fieldTarget(n)?.base;
			return key && !escaped.has(key) && collectionRoot(n, scope) ? [] : undefined;
		}
		const args = n.inner ?? [];
		const callee = stripWrappers(args[0]);
		const member = n.kind === 'CXXMemberCallExpr';
		const name = member ? callee?.name : callee?.referencedDecl?.name;
		if (!member && n.kind !== 'CXXOperatorCallExpr') return;
		const owner = member ? callee?.inner?.[0] : args[1];
		const receiver = stripWrappers(owner);
		const type = receiver && objectType(receiver, records);
		const path = local ? [] : route(owner, scope);
		if (!path || !type?.startsWith('std::')) return;
		if (name === 'front' || name === 'back') return [...path, name === 'front' ? -1 : -2];
		if (name !== 'operator[]' && name !== 'at') return;
		const arg = args[member ? 1 : 2];
		if (!arg || !span(arg)) return;
		const keyed = type === 'std::map' || type === 'std::unordered_map';
		if (keyed && (path.length || n.valueCategory !== 'lvalue')) return;
		if (!keyed && !['std::array', 'std::vector', 'std::string', 'std::deque'].includes(type))
			return;
		let slot = selectors.get(n);
		if (slot === undefined) {
			slot = selectors.size;
			selectors.set(n, slot);
			if (!keyed) indexArguments.set(arg, slot);
			else if (name === 'operator[]')
				argumentHooks.set(
					arg,
					'__wi_key<' + slot + '>(' + (local ?? collectionRoot(owner, scope)) + ',('
				);
		}
		return [...path, slot];
	}
	const actions = new Map<string, string>();
	for (const [action, names] of Object.entries({
		read: ['operator[]', 'at', 'front', 'back'],
		query: ['size', 'empty', 'count', 'contains', 'reserve', 'shrink_to_fit'],
		push: ['push_back', 'emplace_back'],
		pop: ['pop_back'],
		tail: ['resize', 'append', 'operator+='],
		insert: [
			'insert',
			'emplace',
			'emplace_hint',
			'try_emplace',
			'insert_or_assign',
			'insert_after',
			'emplace_after'
		],
		clear: ['clear'],
		erase: ['erase', 'erase_after'],
		front_add: ['push_front', 'emplace_front'],
		front_remove: ['pop_front'],
		sort: ['sort', 'stable_sort', 'reverse'],
		rehash: ['rehash'],
		put: [...assignments, 'pre++', 'pre--', 'post++', 'post--', 'operator=', 'operator>>']
	}))
		for (const name of names) actions.set(name, action);

	function editHint(n: Ast, op: string, operand: Ast | undefined, scope: Scope, local?: string) {
		let mode = actions.get(op);
		const owner = stripWrappers(operand);
		if (op === 'reserve' && owner && objectType(owner, records)?.startsWith('std::unordered_'))
			mode = 'rehash';
		if (mode === 'sort' && n.kind === 'CallExpr') return '<__wi_sort>';
		if (!mode) return '';
		const path =
			local && mode !== 'read' ? [] : route(mode === 'read' ? n : operand, scope, local);
		if (
			!path ||
			(mode === 'put' && !path.length) ||
			(['sort', 'insert', 'erase', 'front_add', 'front_remove', 'rehash'].includes(mode) &&
				path.length)
		)
			return '';
		return '<' + ['__wi_' + mode, ...path].join(',') + '>';
	}
	function observeCollection(n: Ast, scope: Scope, callee?: Ast) {
		const args = n.inner ?? [];
		let operation = n.opcode;
		let operands: (Ast | undefined)[];
		if (n.kind === 'CXXMemberCallExpr' && callee?.name && methods.has(callee.name)) {
			operation = callee.name;
			operands = [callee.inner?.[0]];
			if (operation === 'swap' || operation === 'merge') operands.push(args[1]);
			if (operation === 'splice' || operation === 'splice_after') operands.push(args[2]);
		} else if (n.kind === 'CXXOperatorCallExpr') {
			operation = callee?.referencedDecl?.name;
			if (!operation) return false;
			if (operation === 'operator>>') operands = [args[2]];
			else if (operators.has(operation)) operands = [args[1]];
			else return false;
		} else if (
			n.kind === 'CallExpr' &&
			callee?.referencedDecl?.name &&
			algorithms.has(callee.referencedDecl.name)
		) {
			operation = callee.referencedDecl.name;
			operands =
				operation === 'getline'
					? [args[2]]
					: operation === 'swap'
						? [args[1], args[2]]
						: [args[1]];
		} else if (operation && assignments.has(operation)) operands = [args[0]];
		else if (operation === '++' || operation === '--') {
			operation = (n.isPostfix ? 'post' : 'pre') + operation;
			operands = [args[0]];
		} else return false;
		if (n.opcode && (assignments.has(n.opcode) || n.opcode === '++' || n.opcode === '--')) {
			const lhs = stripWrappers(operands[0]);
			if (lhs?.kind === 'UnaryOperator' && lhs.opcode === '*') return false;
			if (
				lhs?.kind === 'CXXOperatorCallExpr' &&
				stripWrappers(lhs.inner?.[0])?.referencedDecl?.name === 'operator*'
			)
				return false;
		}
		// A scalar element below an indexed parent is most directly identified
		// by the scalar lvalue returned from operator[] or at().
		if (n.opcode) {
			const target = stripWrappers(operands[0]);
			const base = stripWrappers(
				target?.kind === 'CXXOperatorCallExpr'
					? target.inner?.[1]
					: target?.inner?.[0]?.inner?.[0]
			);
			if (
				base &&
				objectType(base, records)?.startsWith('std::') &&
				(base.kind === 'CXXOperatorCallExpr' || base.kind === 'CXXMemberCallExpr') &&
				scalar.test(n.type?.desugaredQualType ?? n.type?.qualType ?? '')
			)
				return false;
		}
		const roots = [
			...new Set(
				operands.map((arg) => collectionRoot(arg, scope)).filter((x): x is string => !!x)
			)
		];
		const pos = span(n);
		if (!roots.length || !pos) return false;
		const type = (n.type?.desugaredQualType ?? n.type?.qualType ?? '').replace(/^const /u, '');
		const ref = n.valueCategory === 'lvalue';
		const numeric = scalar.test(type) || /^(?:unsigned )?long long$/u.test(type);
		const isVoid = type === 'void';
		if (n.valueCategory === 'xvalue') return false;
		// Only use the by-value observer for arithmetic results or standard iterators.
		if (
			!ref &&
			!isVoid &&
			!numeric &&
			![
				'erase',
				'erase_after',
				'insert_after',
				'emplace_after',
				'insert',
				'emplace',
				'emplace_hint',
				'try_emplace',
				'insert_or_assign'
			].includes(operation)
		)
			return false;
		usesCollections = true;
		const id =
			sites.push({
				...pos,
				operator: operation,
				scope: new Map(scope),
				collectionResult: isVoid
					? 'void'
					: type === 'char'
						? 'char'
						: numeric
							? undefined
							: 'preview'
			}) - 1;
		// Bind the evaluated child once. Its read event associates its address
		// with the parent's current row before a mutator can invalidate iterators.
		const freeSort = n.kind === 'CallExpr' && actions.get(operation) === 'sort';
		const first = stripWrappers(operands[0]);
		const receiver =
			freeSort && first?.kind === 'CXXMemberCallExpr'
				? stripWrappers(first.inner?.[0]?.inner?.[0])
				: first;
		const receiverPos = receiver && span(receiver);
		const nested =
			receiver &&
			receiverPos &&
			receiver.valueCategory === 'lvalue' &&
			collectionType(receiver.type?.desugaredQualType ?? receiver.type?.qualType ?? '') &&
			((receiver.kind === 'CXXOperatorCallExpr' &&
				stripWrappers(receiver.inner?.[0])?.referencedDecl?.name === 'operator[]') ||
				(receiver.kind === 'CXXMemberCallExpr' &&
					['at', 'front', 'back'].includes(receiver.inner?.[0]?.name ?? ''))) &&
			roots.length === 1 &&
			((freeSort && args[1] && span(args[1])?.start === receiverPos.start) ||
				(!freeSort &&
					!n.opcode &&
					receiverPos.start === pos.start &&
					(n.kind === 'CXXMemberCallExpr' || operation === 'operator[]')));
		const local = nested ? '__wi_self_' + id : undefined;
		const list = local ?? roots.join(',');
		let hint = roots.length === 1 ? editHint(n, operation, operands[0], scope, local) : '';
		const rootType = receiver && objectType(receiver, records);
		if (
			operation === 'insert_after' &&
			(args.length !== 3 || args[2]?.type?.qualType?.includes('initializer_list'))
		)
			hint = '';
		if (hint === '<__wi_erase>' || (hint === '<__wi_insert>' && rootType === 'std::string')) {
			if (
				n.kind !== 'CXXMemberCallExpr' ||
				!args[1] ||
				!span(args[1]) ||
				((rootType?.startsWith('std::unordered_') ||
					rootType === 'std::list' ||
					rootType === 'std::forward_list') &&
					args.length > 2)
			)
				hint = '';
			else argumentHooks.set(args[1], '__wi_erase_at(' + list + ',(');
		}
		const watch =
			hint === '<__wi_sort>' ||
			hint === '<__wi_rehash>' ||
			(rootType?.startsWith('std::unordered_') &&
				(hint === '<__wi_insert>' || (operation === 'operator[]' && hint)));
		if (watch) traceStores = true;
		if (
			hint === '<__wi_sort>' &&
			n.kind === 'CallExpr' &&
			args[1] &&
			args[2] &&
			span(args[1]) &&
			span(args[2])
		) {
			for (const it of args.slice(local ? 2 : 1, 3))
				argumentHooks.set(it, '__wi_iter(' + list + ',(');
		}
		const start = at(pos.start),
			end = at(pos.end);
		const saved = start.open,
			savedClose = end.close;
		if (local) start.open = '';
		if (
			(operation === 'pop_front' || operation === 'pop_back') &&
			(rootType === 'std::list' || rootType === 'std::forward_list')
		) {
			start.open += '(__wi_unlink_end(' + list + ',' + (operation === 'pop_front') + '),';
			end.close = ')' + end.close;
		}
		if (watch) {
			start.open += '(__wi_watch(' + list + '),';
			end.close = ')' + end.close;
		}
		if (isVoid) {
			start.open += '((void)(';
			end.close = '),__wi_changed' + hint + '(' + id + ',' + list + '))' + end.close;
		} else {
			start.open +=
				(ref ? '__wi_changed_ref' : '__wi_changed_value') + hint + '(' + id + ',(';
			end.close = '),' + list + ')' + end.close;
		}
		if (local && receiverPos) {
			// Move only the free algorithm's callee before the iterator adapter.
			// Nested selector expressions stay in their original Clang spans.
			let head = start.open;
			if (freeSort) {
				start.skip = receiverPos.start - pos.start;
				head += code.slice(pos.start, receiverPos.start) + '__wi_iter(' + local + ',(';
				const endIt = at(span(args[1])!.end);
				endIt.close = '))' + endIt.close;
			}
			start.open = saved + '([&]()->decltype(auto){auto& ' + local + '=(';
			const after = at(receiverPos.end);
			after.close = ');return ' + head + local + after.close;
			const outer = end.close.slice(0, end.close.length - savedClose.length);
			end.close = outer + ';}())' + savedClose;
		}
		return true;
	}
	function visit(n: Ast, scope: Scope, parent?: Ast) {
		const children = n.inner ?? [],
			k = n.kind ?? '';
		const binder = postBindings.get(n),
			hook = argumentHooks.get(n);
		if (binder || hook) {
			const pos = span(n)!;
			at(pos.start).open += hook ?? binder + '((';
			at(pos.end).close = '))' + at(pos.end).close;
		}
		const slot = indexArguments.get(n);
		if (slot !== undefined) {
			const pos = span(n)!;
			at(pos.start).open += '__wi_index<' + slot + '>((';
			at(pos.end).close = '))' + at(pos.end).close;
		}
		if (cpp && k === 'CXXForRangeStmt' && children.length) {
			visit(children.at(-1)!, new Map(scope), n);
			return;
		}
		if (skipped.has(k)) return;
		if (scopes.has(k)) scope = new Map(scope);
		const t =
			n.opcode && scalar.test(n.type?.desugaredQualType ?? '')
				? n.type!.desugaredQualType!
				: (n.type?.qualType ?? '');
		const op = n.opcode;
		// An implicit construction has no independent expression to wrap. Observe the
		// destination only after the declaration, including for auto and deleted moves.
		if (cpp && k === 'DeclStmt' && parent?.kind === 'CompoundStmt') {
			const statement = span(n);
			for (const decl of children) {
				visit(decl, scope, n);
				const name = decl.name,
					key = decl.id,
					type =
						objectType(decl, records) ??
						(decl.type?.qualType.includes('&') && decl.inner?.length
							? objectType(stripWrappers(decl.inner.at(-1))!, records)
							: undefined);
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
				const construction = implicitConstructor(type, init);
				const copyFrom =
					construction && construction !== 'default' ? copyOrigin(init) : undefined;
				const { fields, emitted } = fieldPlan(type, init, name + '.');
				scope.set(name, key);
				pos.start = utf16.get(decl.loc.offset) ?? pos.start;
				const id =
					sites.push({
						...pos,
						operator: 'init',
						scope: new Map(scope),
						target: key,
						objectType: type,
						construction,
						copyFrom,
						fields
					}) - 1;
				bindResult(sites[id], key, init);
				at(statement.end).open +=
					emitted +
					capture(type, name, decl.type?.qualType.includes('&')) +
					(watchWrites && type.startsWith('std::') && !decl.type?.qualType.includes('&')
						? '__wi_lifetime __wi_owner_' + id + '{__wi_state(' + name + ')};'
						: '') +
					'__wi_emit(' +
					id +
					',(__UINTPTR_TYPE__)__builtin_addressof(' +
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
		if (
			cpp &&
			!fn &&
			((call &&
				observeOutputs(
					n,
					scope,
					n.valueCategory === 'prvalue' || parent?.castKind === 'LValueToRValue'
				)) ||
				observeCollection(n, scope, callee))
		) {
			for (const child of children) visit(child, scope, n);
			return;
		}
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
		// Native kernel or shared-memory writes can bypass CPU store callbacks.
		// Validate only an actual scalar read, never an address computation.
		if (
			cpp &&
			emitDeclaration &&
			watchWrites &&
			usesCollections &&
			parent?.castKind === 'LValueToRValue' &&
			(k === 'ArraySubscriptExpr' || (k === 'UnaryOperator' && op === '*')) &&
			scalar.test(t)
		) {
			const access = span(n);
			if (access) {
				at(access.start).open += '__wi_checked((';
				at(access.end).close = '))' + at(access.end).close;
			}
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
	function instrument({ node, body, name, owner, display }: Definition) {
		const start = span(body)?.start,
			offset = node.loc?.offset;
		if (start == null || code[start] !== '{' || offset == null || !utf16.has(offset)) return;
		if (cpp) scanEscapes(body);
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
			if (type) {
				objectInputs.set(param.id, type);
				entry += capture(type, param.name, param.type?.qualType.includes('&'));
			}
			const value = type
				? '(__UINTPTR_TYPE__)__builtin_addressof(' + param.name + ')'
				: param.name;
			entry += '__wi_emit(-' + scope.size + ',(double)' + value + ');';
		}
		const inputs = [...scope.values()];
		// Only sample scalar members known to have been initialized at body entry.
		const { fields, emitted } =
			ctor && owner
				? fieldPlan(owner, node, 'this->', inputs.length)
				: { fields: [], emitted: '' };
		entry += emitted;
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
				fn: display ?? name,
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
			(owner ? '(__UINTPTR_TYPE__)this' : inputs.length) +
			');';
		visit(body, scope);
	}
	function render(start: number, end: number) {
		let result = '',
			last = start;
		for (const [i, { open, close, skip = 0 }] of [...changes].sort(([a], [b]) => a - b)) {
			if (i < start || i > end) continue;
			result += code.slice(last, i) + close + open;
			last = i + skip;
		}
		return result + code.slice(last, end);
	}
	// Several instantiated ASTs share one source body. Instrument each exactly
	// once and let the C++ compiler select its own branch at compile time.
	const groups = new Map<number, Definition[]>();
	for (const fn of found) {
		const pos = span(fn.body);
		if (!pos) continue;
		const group = groups.get(pos.start) ?? [];
		if (!group.some((other) => other.node.id === fn.node.id)) group.push(fn);
		groups.set(pos.start, group);
	}
	for (const [start, group] of groups) {
		if (group.length === 1) {
			instrument(group[0]);
			continue;
		}
		group.sort((a, b) => Number(!!b.guard) - Number(!!a.guard));
		// Leave unresolved specializations alone rather than applying another
		// specialization's typed helpers to them.
		if (group.filter((fn) => !fn.guard).length > 1) continue;
		const original = changes;
		const end = span(group[0].body)!.end;
		const conditions = new Set<string>();
		let prefix = '';
		for (const fn of group.slice(0, -1)) {
			// Never guess a type spelling in a different lexical context.
			if (!fn.guard || conditions.has(fn.guard)) continue;
			conditions.add(fn.guard);
			changes = new Map();
			instrument(fn);
			prefix += 'if constexpr (' + fn.guard + ') ' + render(start, end) + ' else ';
		}
		changes = original;
		if (!prefix) continue;
		at(start + 1).open += prefix + '{';
		instrument(group[group.length - 1]);
		if (end - 1 === start + 1) at(end - 1).open += '}';
		else at(end - 1).close += '}';
	}
	if (sites.length > 1024) throw new Error('Too many operator sites');
	if (usesCollections && watchWrites) {
		// Poll at operator boundaries, including ordinary arithmetic between
		// calls. Never interleave new deltas with a partial collection record.
		const raw = header.slice(0, helperOffset).replaceAll('__wi_emit', '__wi_raw');
		header =
			raw +
			'static void __wi_poll();\n' +
			'static inline void __wi_emit(int id,double value){if(id>=0)__wi_poll();__wi_raw(id,value);}\n' +
			collectionHelpers(true, true, threaded || indirect) +
			header.slice(helperOffset);
	} else if (usesCollections)
		header =
			header.slice(0, helperOffset) +
			collectionHelpers(external) +
			header.slice(helperOffset);
	else if (cpp) header = 'template<class T> static void __wi_store(const T&){}\n' + header;
	return {
		sites,
		watchWrites: usesCollections && watchWrites,
		customNew: found.some((f) => !f.owner && /^operator (?:new|delete)/u.test(f.name)),
		traceStores,
		code: aliasBinders + header + '#line 1\n' + render(0, code.length)
	};
}
