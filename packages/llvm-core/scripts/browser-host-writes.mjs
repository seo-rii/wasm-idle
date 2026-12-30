// Shared by the optional browser and Node loaders. No Node imports.
const mutators = new Set(['set', 'fill', 'copyWithin', 'reverse', 'sort']);
const setters = new Map([
	['setInt8', 1],
	['setUint8', 1],
	['setInt16', 2],
	['setUint16', 2],
	['setFloat16', 2],
	['setInt32', 4],
	['setUint32', 4],
	['setFloat32', 4],
	['setFloat64', 8],
	['setBigInt64', 8],
	['setBigUint64', 8]
]);

// Keep the original assignment/update expression. Its result can differ
// from both the operand converted to the element type and the new value.
// TypeScript gives each activation its own temporaries, even for async
// functions, generator bodies and concise arrows.
function transformer(ts, indexed, invoke, base) {
	return (context) => {
		const f = context.factory;
		const temp = () => f.createTempVariable(context.hoistVariableDeclaration);
		const call = (name, args) =>
			f.createCallExpression(f.createIdentifier(name), undefined, args);

		function visit(node) {
			// Hoisted locals aren't reliably visible inside default parameter
			// expressions and class initializers can share an outer activation.
			if (
				ts.isParameter(node) ||
				ts.isPropertyDeclaration(node) ||
				ts.isComputedPropertyName(node)
			)
				return node;
			if (base) {
				// A blob URL has no relative path. Keep the original module's
				// resolution for static reexports, imports and literal import().
				const parent = node.parent;
				if (
					ts.isStringLiteralLike(node) &&
					parent &&
					(((ts.isImportDeclaration(parent) || ts.isExportDeclaration(parent)) &&
						parent.moduleSpecifier === node) ||
						(ts.isCallExpression(parent) &&
							parent.expression.kind === ts.SyntaxKind.ImportKeyword &&
							parent.arguments[0] === node)) &&
					/^(?:\.{1,2}\/|\/)/u.test(node.text)
				)
					return f.createStringLiteral(new URL(node.text, base).href);
				if (
					ts.isPropertyAccessExpression(node) &&
					ts.isMetaProperty(node.expression) &&
					node.expression.keywordToken === ts.SyntaxKind.ImportKeyword &&
					node.name.text === 'url'
				)
					return f.createStringLiteral(base);
			}
			const e = ts.visitEachChild(node, visit, context);
			if (
				ts.isCallExpression(e) &&
				!ts.isOptionalChain(e) &&
				ts.isPropertyAccessExpression(e.expression)
			) {
				const method = e.expression;
				const name = method.name.text;
				const width = setters.get(name);
				if (
					(width || name === 'store' || mutators.has(name)) &&
					method.expression.kind !== ts.SyntaxKind.SuperKeyword &&
					!ts.isPrivateIdentifier(method.name) &&
					!ts.isOptionalChain(method)
				) {
					// Evaluate the receiver and the method lookup before evaluating arguments.
					const v = temp();
					return call(invoke, [
						f.createAssignment(v, method.expression),
						f.createPropertyAccessExpression(v, method.name),
						f.createStringLiteral(name),
						f.createNumericLiteral(width ?? 0),
						...e.arguments
					]);
				}
			}
			const assignment =
				ts.isBinaryExpression(e) && ts.isAssignmentOperator(e.operatorToken.kind);
			const update =
				ts.isPostfixUnaryExpression(e) ||
				(ts.isPrefixUnaryExpression(e) &&
					(e.operator === ts.SyntaxKind.PlusPlusToken ||
						e.operator === ts.SyntaxKind.MinusMinusToken));
			if (!assignment && !update) return e;
			const left = ts.skipOuterExpressions(assignment ? e.left : e.operand);
			if (
				!ts.isElementAccessExpression(left) ||
				left.expression.kind === ts.SyntaxKind.SuperKeyword
			)
				return e;
			const v = temp(),
				k = temp();
			const dest = f.createElementAccessExpression(v, k);
			if (assignment && ts.isLogicalOrCoalescingAssignmentOperator(e.operatorToken.kind)) {
				const op =
					e.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandEqualsToken
						? ts.SyntaxKind.AmpersandAmpersandToken
						: e.operatorToken.kind === ts.SyntaxKind.BarBarEqualsToken
							? ts.SyntaxKind.BarBarToken
							: ts.SyntaxKind.QuestionQuestionToken;
				// Read exactly once. Report the write only on the branch
				// which actually performs the assignment.
				const read = f.createElementAccessExpression(
					f.createAssignment(v, left.expression),
					f.createAssignment(k, left.argumentExpression)
				);
				return f.createBinaryExpression(
					read,
					op,
					call(indexed, [v, k, f.createAssignment(dest, e.right)])
				);
			}
			const operation = assignment
				? f.updateBinaryExpression(e, dest, e.operatorToken, e.right)
				: ts.isPostfixUnaryExpression(e)
					? f.updatePostfixUnaryExpression(e, dest)
					: f.updatePrefixUnaryExpression(e, dest);
			return call(indexed, [
				f.createAssignment(v, left.expression),
				f.createAssignment(k, left.argumentExpression),
				operation
			]);
		}
		return (source) => ts.visitNode(source, visit);
	};
}

// The activated observer belongs to this module. No prototype changes,
// wrappers around the original views, or reconstruction of JS closures.
function helpers(prefix) {
	return `
var ${prefix}host, ${prefix}stop;
export function observeHostWrites(host) {
	if (!host || typeof host.wrote!=='function') throw new TypeError('Expected a write journal host');
	if (${prefix}host) throw new Error('Host module already has a write observer');
	${prefix}host=host;
	const detach=()=>{ if(${prefix}stop===detach) ${prefix}host=${prefix}stop=undefined; };
	return ${prefix}stop=detach;
}
function ${prefix}indexed(view,key,result) {
	if (!${prefix}host || !globalThis.ArrayBuffer.isView(view)) return result;
	// Do not coerce object-valued keys again. An arbitrary valueOf or
	// toString could change program state.
	const i=typeof key==='string' && globalThis.String(globalThis.Number(key))===key ? globalThis.Number(key) : key;
	if (globalThis.Number.isSafeInteger(i) && i>=0 && i<view.length) {
		const width=view.BYTES_PER_ELEMENT;
		if(width) ${prefix}host.wrote(view,i*width,width);
	}
	return result;
}
function ${prefix}invoke(receiver,fn,name,width,...args) {
	const result=globalThis.Reflect.apply(fn,receiver,args);
	if(!${prefix}host)return result;
	if(width && fn===globalThis.DataView.prototype[name]) {
		const at=args[0]===undefined ? 0 : args[0];
		if(globalThis.Number.isSafeInteger(at)) ${prefix}host.wrote(receiver,at,width);
	} else if(!width && fn===globalThis.Atomics?.store) {
		${prefix}indexed(args[0],args[1],result);
	} else if (!width && globalThis.ArrayBuffer.isView(receiver) &&
		fn===globalThis.Object.getPrototypeOf(globalThis.Uint8Array.prototype)[name]) {
		// Work in element units. Skip exotic arguments rather than running
		// user-defined conversions twice or trying to reconstruct their effects.
		const n=receiver.length, w=receiver.BYTES_PER_ELEMENT;
		const number=x=>x===undefined || typeof x==='number';
		const bound=(x,fallback)=>{
			if(x===undefined)return fallback;
			const i=globalThis.Math.trunc(x)||0;
			return i<0?globalThis.Math.max(0,n+i):globalThis.Math.min(n,i);
		};
		let start=0,count=n;
		if(name==='set'){
			if(!number(args[1]) || !(globalThis.ArrayBuffer.isView(args[0]) ||
				globalThis.Array.isArray(args[0]))) return result;
			start=bound(args[1],0);
			count=args[0].length;
		} else if(name==='fill'){
			if(!number(args[1]) || !number(args[2]))return result;
			start=bound(args[1],0);
			count=bound(args[2],n)-start;
		} else if(name==='copyWithin'){
			if(!number(args[0]) || !number(args[1]) || !number(args[2]))return result;
			start=bound(args[0],0);
			count=globalThis.Math.min(n-start,bound(args[2],n)-bound(args[1],0));
		}
		if(count>0) ${prefix}host.wrote(receiver,start*w,count*w);
	}
	return result;
}
`;
}

/** Compile one writer module. Relative imports remain relative to the output file. */
export function compileHostWrites(ts, source, fileName = 'writer.ts', base) {
	const parsed = ts.createSourceFile(fileName, source, ts.ScriptTarget.ESNext);
	if (parsed.identifiers.has('observeHostWrites'))
		throw new Error('The export observeHostWrites is reserved');
	let prefix = '__wi_';
	const names = [...parsed.identifiers.keys()];
	while (names.some((n) => n.startsWith(prefix))) prefix += '_';
	const result = ts.transpileModule(source, {
		fileName,
		reportDiagnostics: true,
		compilerOptions: { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext },
		transformers: { before: [transformer(ts, prefix + 'indexed', prefix + 'invoke', base)] }
	});
	const errors = result.diagnostics?.filter((d) => d.category === ts.DiagnosticCategory.Error);
	if (errors?.length)
		throw new SyntaxError(
			errors.map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n')).join('\n')
		);
	return result.outputText + '\n' + helpers(prefix);
}

/**
 * Load trusted JS/TS in a browser window or worker. Pass JS/TS source, a
 * File, or a same-origin URL. Write instrumentation is local to this module.
 * The TypeScript compiler comes from the caller's development environment.
 * No global hooks or changes to existing typed arrays are needed.
 */
export async function loadBrowserWriter(input, options = {}) {
	const { typescript = globalThis.ts, signal } = options;
	if (!typescript?.transpileModule) throw new TypeError('Supply the TypeScript compiler');
	signal?.throwIfAborted();
	let file = options.fileName;
	let base = options.baseURL && new URL(options.baseURL, globalThis.location?.href).href;
	let source;
	if (input instanceof URL) {
		if (!/^https?:$/u.test(input.protocol) || input.origin !== globalThis.location?.origin)
			throw new TypeError('Expected a same-origin module URL');
		const response = await fetch(input, { signal, mode: 'same-origin', redirect: 'error' });
		if (!response.ok) throw new Error('Writer module returned HTTP ' + response.status);
		file ??= input.pathname;
		base = input.href;
		source = await response.text();
	} else if (input instanceof Blob) {
		file ??= input.name;
		source = await input.text();
	} else if (typeof input === 'string') source = input;
	else throw new TypeError('Expected source text, a file or a module URL');
	signal?.throwIfAborted();
	const code = compileHostWrites(typescript, source, file, base);
	const url = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
	try {
		return await import(/* @vite-ignore */ url);
	} finally {
		URL.revokeObjectURL(url);
	}
}
