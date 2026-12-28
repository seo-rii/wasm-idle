#!/usr/bin/env node
// Node development tool. The generated ES module has no runtime library imports.
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readFileSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import ts from 'typescript';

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
function transformer(indexed, invoke) {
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
				ts.isBinaryExpression(e) &&
				ts.isAssignmentOperator(e.operatorToken.kind) &&
				!ts.isLogicalOrCoalescingAssignmentOperator(e.operatorToken.kind);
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
var ${prefix}host;
export function observeHostWrites(host) {
	if (!host || typeof host.wrote!=='function') throw new TypeError('Expected a write journal host');
	if (${prefix}host) throw new Error('Host module already has a write observer');
	${prefix}host=host;
	return ()=>{ if(${prefix}host===host) ${prefix}host=undefined; };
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
export function instrumentHostWrites(source, fileName = 'writer.ts') {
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
		transformers: { before: [transformer(prefix + 'indexed', prefix + 'invoke')] }
	});
	const errors = result.diagnostics?.filter((d) => d.category === ts.DiagnosticCategory.Error);
	if (errors?.length)
		throw new SyntaxError(
			errors.map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n')).join('\n')
		);
	return result.outputText + '\n' + helpers(prefix);
}

/**
 * Import a fresh writer directly from its original local source, without
 * generating an intermediate module. The hook only matches the private URL
 * for this invocation. Ordinary imports and relative dependencies pass through.
 * @param {string | URL} input
 */
export async function loadHostWriter(input) {
	const { registerHooks } = await import('node:module');
	const file = input instanceof URL ? fileURLToPath(input) : resolve(input);
	const target = pathToFileURL(file);
	target.searchParams.set('operatorRecording', randomUUID());
	const registration = registerHooks({
		load(url, context, next) {
			if (url !== target.href) return next(url, context);
			return {
				shortCircuit: true,
				format: 'module',
				source: instrumentHostWrites(readFileSync(file, 'utf8'), file)
			};
		}
	});
	try {
		return await import(/* @vite-ignore */ target.href);
	} finally {
		registration.deregister();
	}
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const [input, output] = process.argv.slice(2);
	if (!input || !output || resolve(input) === resolve(output))
		throw new Error(
			'Usage: node scripts/instrument-host-writes.mjs writer.ts writer.debug.mjs'
		);
	const js = instrumentHostWrites(readFileSync(input, 'utf8'), input);
	writeFileSync(output, js);
}
