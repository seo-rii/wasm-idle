import { it, expect } from 'vitest';
import { createTypeScriptCompiler, executeBrowserTypeScriptArtifact } from '../dist/javascript.js';

async function run(code, fileName, options, language = 'javascript') {
	const runtime = language === 'typescript' ? await import('../dist/index.js') :
		language === 'coffeescript' ? await import('../dist/coffeescript.js') :
		{ createTypeScriptCompiler, executeBrowserTypeScriptArtifact };
	const compiler = await runtime.createTypeScriptCompiler();
	const compiled = await compiler.compile({ code, fileName, language });
	if (!compiled.success) return { diagnostics: compiled.diagnostics };
	const { input, ...executionOptions } = options;
	let next = input;
	return runtime.executeBrowserTypeScriptArtifact(compiled.artifact, {
		...executionOptions, activePath: fileName,
		stdin() { const value = next; next = null; return value ?? null; }
	});
}

it("preserve special numbers and collection contents in console output", async () => {
	const result = await run("console.log(NaN,Infinity,-Infinity,-0,Symbol('id'));console.log(new Map([['x',4]]),new Set([2]));", "lesson.cjs", {}, "javascript");
	expect(result).toMatchObject({ stdout: "NaN Infinity -Infinity -0 Symbol(id)\nMap(1) { 'x' => 4 } Set(1) { 2 }\n", exitCode: 0 });
});

it("preserve literal backslashes in POSIX virtual paths", async () => {
	const result = await run("const f=require('fs'); f.writeFileSync('book\\\\notes','A');f.writeFileSync('book/notes','B');console.log(f.readFileSync('book\\\\notes','utf8'),f.readFileSync('book/notes','utf8'));", "lesson.cjs", {"files": [{"path": "book/example", "content": ""}]}, "javascript");
	expect(result).toMatchObject({ stdout: "A B\n", exitCode: 0 });
});

it("preserve byte path identities and reject invalid filesystem paths", async () => {
	const result = await run("const f=require('fs');for(const b of [254,255])f.writeFileSync(Buffer.from([b]),String(b));console.log(f.readFileSync(Buffer.from([254]),'utf8'),f.readFileSync(Buffer.from([255]),'utf8'));try{f.writeFileSync(null,'bad')}catch(e){console.log(e.code)}console.log(f.existsSync('null'));", "lesson.cjs", {}, "javascript");
	expect(result).toMatchObject({ stdout: "254 255\nERR_INVALID_ARG_TYPE\nfalse\n", exitCode: 0 });
});

it("reject non-string arguments in POSIX path utilities", async () => {
	const result = await run("const p=require('path');for(const fn of [p.normalize,p.join,p.resolve,p.dirname,p.basename,p.extname]){try{fn(null)}catch(e){console.log(e.code)}}", "lesson.cjs", {}, "javascript");
	expect(result).toMatchObject({ stdout: "ERR_INVALID_ARG_TYPE\nERR_INVALID_ARG_TYPE\nERR_INVALID_ARG_TYPE\nERR_INVALID_ARG_TYPE\nERR_INVALID_ARG_TYPE\nERR_INVALID_ARG_TYPE\n", exitCode: 0 });
});

it("honor bigint and missing-entry options in virtual stat", async () => {
	const result = await run("const f=require('fs');console.log(f.statSync('missing',{throwIfNoEntry:false}));f.writeFileSync('note','a');console.log(f.statSync('note',{bigint:true}).size+1n);", "lesson.cjs", {}, "javascript");
	expect(result).toMatchObject({ stdout: "undefined\n2n\n", exitCode: 0 });
});

it("honor recursive and encoding options in directory listings", async () => {
	const result = await run("const f=require('fs');console.log(f.readdirSync('d',{recursive:true}).sort().join(','));console.log(f.readdirSync('d',{encoding:'buffer'})[0].toString('hex'));", "lesson.cjs", {"files": [{"path": "d/a", "content": ""}, {"path": "d/sub/b", "content": ""}]}, "javascript");
	expect(result).toMatchObject({ stdout: "a,sub,sub/b\n61\n", exitCode: 0 });
});

it("apply file opening modes when reading virtual files", async () => {
	const result = await run("const f=require('fs');console.log(JSON.stringify(f.readFileSync('new',{encoding:'utf8',flag:'a+'})),f.existsSync('new'));f.writeFileSync('new','old');console.log(JSON.stringify(f.readFileSync('new',{encoding:'utf8',flag:'w+'})));", "lesson.cjs", {}, "javascript");
	expect(result).toMatchObject({ stdout: "\"\" true\n\"\"\n", exitCode: 0 });
});

it("validate read encodings before consuming input or opening files", async () => {
	const result = await run("const f=require('fs');try{f.readFileSync(0,'invalid-codec')}catch(e){console.log(e.code)}console.log(f.readFileSync(0,'utf8'));", "lesson.cjs", {"input": "alpha"}, "javascript");
	expect(result).toMatchObject({ stdout: "ERR_INVALID_ARG_VALUE\nalpha\n", exitCode: 0 });
});

it("validate binary write encodings before changing virtual files", async () => {
	const result = await run("const f=require('fs');f.writeFileSync('note','A');try{f.writeFileSync('note',Uint8Array.of(66),{encoding:'utf77'})}catch(e){console.log(e.code)}console.log(f.readFileSync('note','utf8'));", "lesson.cjs", {}, "javascript");
	expect(result).toMatchObject({ stdout: "ERR_INVALID_ARG_VALUE\nA\n", exitCode: 0 });
});

it("expose path syscall and errno on virtual filesystem errors", async () => {
	const result = await run("try{require('fs').readFileSync('missing-file')}catch(e){console.log(e.code,e.path,e.syscall,e.errno)}", "lesson.cjs", {}, "javascript");
	expect(result).toMatchObject({ stdout: "ENOENT missing-file open -2\n", exitCode: 0 });
});

it("coerce environment variables defined with property descriptors", async () => {
	const result = await run("Object.defineProperty(process.env,'X',{value:12,writable:true,enumerable:true,configurable:true});console.log(typeof process.env.X,process.env.X);", "lesson.cjs", {}, "javascript");
	expect(result).toMatchObject({ stdout: "string 12\n", exitCode: 0 });
});

it("normalize guest process exit status to the POSIX byte range", async () => {
	const result = await run("process.exitCode=256;console.log(process.exitCode);", "lesson.cjs", {}, "javascript");
	expect(result).toMatchObject({ stdout: "256\n", exitCode: 0 });
});

it("uses the low byte for a negative explicit exit", async () => {
	const result = await run("process.exit(-1);", "lesson.cjs", {}, "javascript");
	expect(result).toMatchObject({ exitCode: 255 });
});

it("use JavaScript module strict semantics for builtin imports", async () => {
	const result = await run("import path from 'node:path';console.log(path.sep,(function(){return this===undefined})());", "lesson.mjs", {}, "javascript");
	expect(result).toMatchObject({ stdout: "/ true\n", exitCode: 0 });
});

it("provide stable namespace objects for builtin imports", async () => {
	const result = await run("import * as fs from 'node:fs';import * as also from 'fs';console.log(typeof fs.default.readFileSync,Object.isExtensible(fs),fs===also);", "lesson.mjs", {}, "javascript");
	expect(result).toMatchObject({ stdout: "function false true\n", exitCode: 0 });
});

it("reject missing named imports from browser builtin modules", async () => {
	const result = await run("console.log('never');import {readFielSync} from 'node:fs';", "lesson.mjs", {}, "javascript");
	expect(result).toMatchObject({stdout: '', exitCode: 1, stderr: expect.stringContaining('readFielSync')});
});

it("links a renamed default binding", async () => {
	const result = await run("import {default as fs} from 'node:fs';console.log(typeof fs.readFileSync)", "lesson.mjs", {}, "javascript");
	expect(result).toMatchObject({ stdout: "function\n", exitCode: 0 });
});

it("bind CommonJS top-level this to the module exports", async () => {
	const result = await run("this.answer=42;console.log(this===module.exports,exports.answer);", "lesson.cjs", {}, "javascript");
	expect(result).toMatchObject({ stdout: "true 42\n", exitCode: 0 });
});

it("uses undefined for module top-level this", async () => {
	const result = await run("import path from 'path';console.log(this===undefined);", "lesson.mjs", {}, "javascript");
	expect(result).toMatchObject({ stdout: "true\n", exitCode: 0 });
});

it("preserve private receivers and optional chains in exit guards", async () => {
	const result = await run("class Step{#then(){return 7}read(){return this.#then()}}const model=null;console.log(new Step().read(),model?.task.then(x=>x));if(false)process.exit(0);", "lesson.cjs", {}, "javascript");
	expect(result).toMatchObject({ stdout: "7 undefined\n", exitCode: 0 });
});

it("support base64url in the browser Buffer implementation", async () => {
	const result = await run("console.log(Buffer.from('a2V5','base64url').toString(),Buffer.byteLength('a2V5','base64url'),Buffer.from([251,255]).toString('base64url'));", "lesson.cjs", {}, "javascript");
	expect(result).toMatchObject({ stdout: "key 3 -_8\n", exitCode: 0 });
});

it("return byte offsets for reverse UTF-16 Buffer searches", async () => {
	const result = await run("const b=Buffer.from('abcb','utf16le');console.log(b.indexOf('b',0,'utf16le'),b.lastIndexOf('b',undefined,'utf16le'));", "lesson.cjs", {}, "javascript");
	expect(result).toMatchObject({ stdout: "2 6\n", exitCode: 0 });
});

it("decode incomplete UTF-8 byte sequences consistently in Buffer", async () => {
	const result = await run("for(const b of [[0xe2,0x82],[0xf0,0x9f,0x92],[0xe2,0x82,88],[0xef,0xbb,0xbf,65]])console.log(Buffer.from(b).toString('utf8')===new TextDecoder('utf-8',{ignoreBOM:true}).decode(Uint8Array.from(b)));", "lesson.cjs", {}, "javascript");
	expect(result).toMatchObject({ stdout: "true\ntrue\ntrue\ntrue\n", exitCode: 0 });
});

it("allow Uint8Array operands in Buffer equality comparisons", async () => {
	const result = await run("const b=Buffer.from([1,2]);console.log(b.equals(Uint8Array.of(1,2)),b.equals(Uint8Array.of(2,1)));", "lesson.cjs", {}, "javascript");
	expect(result).toMatchObject({ stdout: "true false\n", exitCode: 0 });
});

it("validate numeric Buffer write offsets before changing bytes", async () => {
	const result = await run("const b=Buffer.alloc(8);for(const fn of ['writeUInt16LE','writeInt32BE','writeFloatLE']){try{b[fn](258,.75)}catch(e){console.log(e.code)}}console.log(b.toString('hex'));", "lesson.cjs", {}, "javascript");
	expect(result).toMatchObject({ stdout: "ERR_OUT_OF_RANGE\nERR_OUT_OF_RANGE\nERR_OUT_OF_RANGE\n0000000000000000\n", exitCode: 0 });
});

it("preserve original stack columns when lowering builtin imports", async () => {
	const result = await run("import {basename} from 'node:path'; throw new Error('position');", "lesson.mjs", {}, "javascript");
	expect(result.stderr).toContain('lesson.mjs:1:43');
});

it("places the diagnostic after Hangul", async () => {
	const result = await run("// overview\r\nconst s='한'; const n: = 2;", "lesson.ts", {}, "typescript");
	expect(result.diagnostics[0]).toMatchObject({ lineNumber: 2, columnNumber: 23, endColumnNumber: 24 });
});

it("places the diagnostic after emoji", async () => {
	const result = await run("// overview\r\nconst s='😀'; const n: = 2;", "lesson.ts", {}, "typescript");
	expect(result.diagnostics[0]).toMatchObject({ lineNumber: 2, columnNumber: 24, endColumnNumber: 25 });
});

it("places the diagnostic after combining mark", async () => {
	const result = await run("// overview\r\nconst s='é'; const n: = 2;", "lesson.ts", {}, "typescript");
	expect(result.diagnostics[0]).toMatchObject({ lineNumber: 2, columnNumber: 24, endColumnNumber: 25 });
});

it("map CoffeeScript runtime stack frames back to source", async () => {
	const result = await run("# source comment\n\nsquare = (x) -> x*x\n\nthrow new Error 'deliberate'", "lesson.coffee", {}, "coffeescript");
	expect(result.stderr).toContain('lesson.coffee:5:7');
});

it("maps CoffeeScript callee and call site frames", async () => {
	const result = await run("# note\n\nfail = ->\n  throw new Error 'inside'\n\nfail()", "lesson.coffee", {}, "coffeescript");
	expect(result.stderr).toContain('lesson.coffee:4:9');
	expect(result.stderr).toContain('lesson.coffee:6:1');
});

it("diagnose nested module declarations before guest execution", async () => {
	const result = await run("if(false) {\n  import fs from 'node:fs';\n}", "lesson.mjs", {}, "javascript");
	expect(result.diagnostics[0]).toMatchObject({ lineNumber: 2, columnNumber: 3 });
});

it("also rejects a nested export", async () => {
	const result = await run("function f(){\n  export default 7;\n}", "lesson.cjs", {}, "javascript");
	expect(result.diagnostics[0]).toMatchObject({ lineNumber: 2, columnNumber: 3 });
});

it("retains dynamic import expressions inside functions", async () => {
	const result = await run("function f(){return import('node:fs')}console.log('compiled');", "lesson.cjs", {}, "javascript");
	expect(result).toMatchObject({ stdout: "compiled\n", exitCode: 0 });
});

it('reads numeric open flags with the same create, exclusivity and truncation side effects as Node', async () => {
	const code = `
		const fs = require('node:fs');
		const c = fs.constants;
		fs.writeFileSync('note', 'ok');
		for (const flag of [0, c.O_RDWR, c.O_APPEND | c.O_RDONLY]) {
			console.log(await fs.promises.readFile('note', { encoding: 'utf8', flag }));
		}
		const create = c.O_CREAT | c.O_RDWR;
		console.log(fs.readFileSync('new', { flag: create }).length, fs.existsSync('new'));
		for (const flag of [create | c.O_EXCL, c.O_WRONLY | c.O_TRUNC, .5]) {
			try { fs.readFileSync('note', { flag }); } catch (error) { console.log(error.code); }
		}
		console.log(fs.readFileSync('note').length);
	`;
	const result = await run(code, 'lesson.cjs', {});
	expect(result).toMatchObject({ stdout: 'ok\nok\nok\n0 true\nEEXIST\nEBADF\nERR_OUT_OF_RANGE\n0\n', exitCode: 0 });
});
