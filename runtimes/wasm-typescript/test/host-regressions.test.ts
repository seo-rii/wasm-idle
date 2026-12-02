import { expect, it } from 'vitest';
import {
	compileTypeScript,
	executeBrowserTypeScriptArtifact,
	type BrowserTypeScriptExecutionOptions
} from '../src/index.js';

async function run(code: string, options: BrowserTypeScriptExecutionOptions = {}) {
	const compiled = await compileTypeScript({ code, language: 'javascript' });
	expect(compiled.diagnostics).toEqual([]);
	const result = await executeBrowserTypeScriptArtifact(compiled.artifact!, options);
	expect(result.stderr).toBe('');
	expect(result.exitCode).toBe(0);
	return result.stdout;
}

it('preserve bytes written with binary string encodings', async () => {
	const output = await run(`const fs = require('node:fs');
fs.writeFileSync('file', 'ff00', 'hex');
console.log(fs.readFileSync('file').toString('hex'));`);
	expect(output).toBe('ff00\n');
});

it('snapshot byte arrays during synchronous writes', async () => {
	const output = await run(`const fs = require('node:fs');
const source = Uint8Array.from([0, 65, 0]).subarray(1, 2);
fs.writeFileSync('file', source);
source[0] = 90;
console.log(fs.readFileSync('file', 'utf8'));`);
	expect(output).toBe('A\n');
});

it('unify absolute and relative virtual file identities', async () => {
	const output = await run(
		`const fs = require('node:fs');
fs.writeFileSync('dir/x', 'new');
console.log(fs.readFileSync('/dir/x', 'utf8'));
fs.writeFileSync('/dir/x', 'again');
console.log(fs.readFileSync('dir/x', 'utf8'));`,
		{ files: [{ path: 'dir/x', content: 'old' }] }
	);
	expect(output).toBe('new\nagain\n');
});

it('report the byte length of virtual binary files', async () => {
	const output = await run(
		`const fs = require('node:fs');
console.log(fs.statSync('b').size, fs.statSync('u').size);`,
		{
			files: [
				{ path: 'b', content: Uint8Array.from([255, 0]) },
				{ path: 'u', content: '한' }
			]
		}
	);
	expect(output).toBe('2 3\n');
});

it('expose virtual directories in metadata and listings', async () => {
	const output = await run(
		`const fs = require('node:fs');
console.log(fs.readdirSync('.').join(','), fs.readdirSync('dir').join(','));
console.log(fs.existsSync('dir/sub'), fs.statSync('dir').isDirectory());`,
		{
			files: [
				{ path: 'a', content: '' },
				{ path: 'dir/sub/x', content: '' }
			]
		}
	);
	expect(output).toBe('a,dir sub\ntrue true\n');
});

it('reject writes below missing virtual directories', async () => {
	const output = await run(
		`const fs = require('node:fs');
for (const name of ['missing/x', 'file/x', 'existing']) {
  try { fs.writeFileSync(name, 'x'); } catch (error) { console.log(error.code); }
}
fs.writeFileSync('existing/new','ok'); console.log(fs.readFileSync('existing/new','utf8'));`,
		{
			files: [
				{ path: 'file', content: '' },
				{ path: 'existing/a', content: '' }
			]
		}
	);
	expect(output).toBe('ENOENT\nENOTDIR\nEISDIR\nok\n');
});

it('distinguish the filename zero from descriptor zero', async () => {
	const output = await run(
		`const fs = require('node:fs');
console.log(fs.readFileSync('0','utf8'), fs.readFileSync(0,'utf8'));`,
		{
			files: [{ path: '0', content: 'file' }],
			stdin: (() => {
				let value: string | null = 'input';
				return () => {
					const text = value;
					value = null;
					return text;
				};
			})()
		}
	);
	expect(output).toBe('file input\n');
});

it('keep consumed stdin at EOF', async () => {
	const output = await run(
		`const fs = require('node:fs');
console.log(JSON.stringify([fs.readLineSync(0),fs.readFileSync(0,'utf8'),fs.readFileSync(0,'utf8'),fs.readLineSync(0)]));`,
		{
			stdin: (() => {
				const chunks = ['one\ntwo'];
				return () => chunks.shift() ?? null;
			})()
		}
	);
	expect(output).toBe('["one","two","",""]\n');
});

it('inspect stdin metadata without reading input', async () => {
	const output = await run(
		`const fs = require('node:fs');
console.log(fs.existsSync('/dev/stdin'), fs.statSync('/dev/stdin').size, fs.statSync(0).isFile());`,
		{
			stdin: () => {
				throw new Error('Unexpected input read');
			}
		}
	);
	expect(output).toBe('true 0 false\n');
});

it('retain unresolved parent components in relative paths', async () => {
	const output = await run(`const path = require('node:path');
console.log(path.normalize('../lib/x'),path.join('a','../../b'),path.normalize('../../..'),path.normalize('/../../a'));`);
	expect(output).toBe('../lib/x ../b ../../.. /a\n');
});

it('resolve relative paths from the runtime working directory', async () => {
	const output = await run(`const path = require('node:path');
console.log(path.resolve('a'),path.resolve(),path.resolve('a','/b','../c'));`);
	expect(output).toBe('/a / /c\n');
});

it('decode file URLs before virtual filesystem lookup', async () => {
	const output = await run(
		`const fs = require('node:fs');
console.log(fs.readFileSync(new URL('file:///a%20b'),'utf8'));
console.log(fs.existsSync(new URL('file:///a%2Fb')),fs.existsSync(new URL('https://example.org/a%20b')));`,
		{
			files: [
				{ path: 'a b', content: 'space' },
				{ path: 'a/b', content: 'nested' }
			]
		}
	);
	expect(output).toBe('space\nfalse false\n');
});

it('initialize builtin imports before executable statements', async () => {
	const output = await run(`'use strict';
console.log(basename('/dir/a'), this === undefined);
import { basename } from 'node:path';`);
	expect(output).toBe('a true\n');
});

it('isolate lowered imports from guest require declarations', async () => {
	const output = await run(`import {basename} from 'node:path';
const require = 'guest';
console.log(basename('/dir/a'), require);`);
	expect(output).toBe('a guest\n');
});

it('accept first-line hashbangs in browser guest scripts', async () => {
	const output = await run(`#!/usr/bin/env node
console.log('ready');`);
	expect(output).toBe('ready\n');
});

it('honor integer and JSON console format specifiers', async () => {
	const output = await run(
		`console.log('%i %f %j', '12x', '0.25f', 'abc'); console.log('%%'); console.log('%i', '0x20');`
	);
	expect(output).toBe('12 0.25 "abc"\n%%\n32\n');
});

it('keeps the empty filename distinct from the current directory', async () => {
	const output = await run(`const fs = require('node:fs');
console.log(fs.existsSync(''), fs.existsSync('.'));
for (const operation of [() => fs.statSync(''), () => fs.readdirSync(''), () => fs.readFileSync('')]) {
  try { operation(); } catch (error) { console.log(error.code); }
}`);
	expect(output).toBe('false true\nENOENT\nENOENT\nENOENT\n');
});

it('checks write path components before reducing dot segments', async () => {
	const output = await run(
		`const fs = require('node:fs');
for (const path of ['missing/../made', 'file/../made', 'file/child/made', 'made/']) {
 try { fs.writeFileSync(path, 'unexpected'); } catch (error) { console.log(error.code); }
}
console.log(fs.existsSync('made'));
fs.writeFileSync('dir/../made', 'ok');
console.log(fs.readFileSync('made', 'utf8'));`,
		{
			files: [
				{ path: 'file', content: '' },
				{ path: 'dir/seed', content: '' }
			]
		}
	);
	expect(output).toBe('ENOENT\nENOTDIR\nENOTDIR\nEISDIR\nfalse\nok\n');
});

it('never writes or lists the filename zero through the stdin descriptor', async () => {
	const output = await run(
		`const fs = require('node:fs');
try { fs.writeFileSync(0, 'bad'); } catch (error) { console.log(error.code); }
console.log(fs.readFileSync('0', 'utf8'));
try { fs.readdirSync(0); } catch (error) { console.log(error.code); }`,
		{ files: [{ path: '0', content: 'unchanged' }] }
	);
	expect(output).toBe('EBADF\nunchanged\nERR_INVALID_ARG_TYPE\n');
});

it('keeps stdin metadata separate from a directory named zero', async () => {
	const output = await run(
		`const fs = require('node:fs');
console.log(fs.statSync(0).isDirectory(), fs.statSync('0').isDirectory(), fs.readdirSync('0'));`,
		{ files: [{ path: '0/file', content: '' }] }
	);
	expect(output).toBe('false true ["file"]\n');
});

it('rejects encoded separators before normalizing virtual file paths', async () => {
	const output = await run(
		`const fs = require('node:fs');
for (const path of ['dir%2fname', 'dir%5Cname']) {
 const url = new URL('file:///' + path);
 console.log(fs.existsSync(url));
 try { fs.writeFileSync(url, 'wrong'); } catch (error) { console.log(error.name); }
}
console.log(fs.readFileSync(new URL('file:///dir/name'), 'utf8'));`,
		{ files: [{ path: 'dir/name', content: 'intact' }] }
	);
	expect(output).toBe('false\nTypeError\nfalse\nTypeError\nintact\n');
});

it('preserves signed zero and propagates guest JSON errors while formatting', async () => {
	const output = await run(`console.log('%d %i %f', -0, '-0', '-0');
const cycle = {}; cycle.self = cycle;
console.log('%j', cycle);
try {
	console.log('%j', {toJSON() { throw new TypeError('cyclic value'); }});
} catch (error) { console.log(error.message); }`);
	expect(output).toBe('-0 -0 -0\n[Circular]\ncyclic value\n');
});

it('honor open flags when writing virtual files', async () => {
	const compiled = await compileTypeScript({
		code: "const fs=require('fs');fs.writeFileSync('note.txt','B',{flag:'a'}); console.log(fs.readFileSync('note.txt','utf8')); try { fs.writeFileSync('note.txt','C',{flag:'wx'});console.log('replaced'); } catch(e){console.log(e.code)} console.log(fs.readFileSync('note.txt','utf8'));",
		language: 'javascript',
		fileName: 'lesson.cjs'
	});
	expect(compiled.diagnostics).toEqual([]);
	const result = await executeBrowserTypeScriptArtifact(compiled.artifact!, {
		files: [{ path: 'note.txt', content: 'A' }]
	});
	expect(result).toEqual({ stdout: 'AB\nEEXIST\nAB\n', stderr: '', exitCode: 0 });
});

it('route standard file descriptors to their output streams', async () => {
	const compiled = await compileTypeScript({
		code: "const fs=require('fs'); fs.writeFileSync(1,'hello'); fs.writeFileSync(2,'warning'); console.log(fs.existsSync('1'),fs.existsSync('2'));",
		language: 'javascript',
		fileName: 'lesson.cjs'
	});
	expect(compiled.diagnostics).toEqual([]);
	const result = await executeBrowserTypeScriptArtifact(compiled.artifact!, {});
	expect(result).toEqual({ stdout: 'hellofalse false\n', stderr: 'warning', exitCode: 0 });
});

it('validate intermediate directories before resolving virtual paths', async () => {
	const compiled = await compileTypeScript({
		code: "const fs=require('fs'); for(const name of ['note.txt/','missing/../note.txt']) {try {console.log(fs.readFileSync(name,'utf8'));} catch(e){console.log(e.code)} console.log(fs.existsSync(name));}",
		language: 'javascript',
		fileName: 'lesson.cjs'
	});
	expect(compiled.diagnostics).toEqual([]);
	const result = await executeBrowserTypeScriptArtifact(compiled.artifact!, {
		files: [{ path: 'note.txt', content: 'A' }]
	});
	expect(result).toEqual({ stdout: 'ENOTDIR\nfalse\nENOENT\nfalse\n', stderr: '', exitCode: 0 });
});

it('return directory entries for withFileTypes requests', async () => {
	const compiled = await compileTypeScript({
		code: "const fs=require('fs');const a=fs.readdirSync('d',{withFileTypes:true});console.log(typeof a[0],a[0].name,typeof a[0].isFile==='function'&&a[0].isFile());",
		language: 'javascript',
		fileName: 'lesson.cjs'
	});
	expect(compiled.diagnostics).toEqual([]);
	const result = await executeBrowserTypeScriptArtifact(compiled.artifact!, {
		files: [{ path: 'd/a.txt', content: '' }]
	});
	expect(result).toEqual({ stdout: 'object a.txt true\n', stderr: '', exitCode: 0 });
});

it('write the exact byte range of DataView and typed array inputs', async () => {
	const compiled = await compileTypeScript({
		code: "const f=require('fs');f.writeFileSync('view.bin', new DataView(Uint8Array.of(65,66,67).buffer,1,1));console.log(f.readFileSync('view.bin').toString('hex'));",
		language: 'javascript',
		fileName: 'lesson.cjs'
	});
	expect(compiled.diagnostics).toEqual([]);
	const result = await executeBrowserTypeScriptArtifact(compiled.artifact!, {});
	expect(result).toEqual({ stdout: '42\n', stderr: '', exitCode: 0 });
});

it('strip matching suffixes in path.basename', async () => {
	const compiled = await compileTypeScript({
		code: "const path=require('path');console.log(path.basename('src/run.test.js','.js'));console.log(path.basename('src/test','.js'));",
		language: 'javascript',
		fileName: 'lesson.cjs'
	});
	expect(compiled.diagnostics).toEqual([]);
	const result = await executeBrowserTypeScriptArtifact(compiled.artifact!, {});
	expect(result).toEqual({ stdout: 'run.test\ntest\n', stderr: '', exitCode: 0 });
});

it('extract POSIX path components without resolving dot segments', async () => {
	const compiled = await compileTypeScript({
		code: "const p=require('path');console.log(p.dirname('a/../b'),p.basename('a/..'),p.extname('..'),JSON.stringify(p.basename('/')));",
		language: 'javascript',
		fileName: 'lesson.cjs'
	});
	expect(compiled.diagnostics).toEqual([]);
	const result = await executeBrowserTypeScriptArtifact(compiled.artifact!, {});
	expect(result).toEqual({ stdout: 'a/.. ..  ""\n', stderr: '', exitCode: 0 });
});

it('preserve trailing separators in path.normalize and path.join', async () => {
	const compiled = await compileTypeScript({
		code: "const p=require('path');console.log(p.normalize('a//b/'),p.join('a','b/'));",
		language: 'javascript',
		fileName: 'lesson.cjs'
	});
	expect(compiled.diagnostics).toEqual([]);
	const result = await executeBrowserTypeScriptArtifact(compiled.artifact!, {});
	expect(result).toEqual({ stdout: 'a/b/ a/b/\n', stderr: '', exitCode: 0 });
});

it('honor process.exitCode on normal completion', async () => {
	const compiled = await compileTypeScript({
		code: "process.exitCode=7;console.log('done');",
		language: 'javascript',
		fileName: 'lesson.cjs'
	});
	expect(compiled.diagnostics).toEqual([]);
	const result = await executeBrowserTypeScriptArtifact(compiled.artifact!, {});
	expect(result).toEqual({ stdout: 'done\n', stderr: '', exitCode: 7 });
});

it('preserve process termination across guest exception handlers', async () => {
	const compiled = await compileTypeScript({
		code: "try {process.exit(3);} catch(e) {console.log('caught');} console.log('after');",
		language: 'javascript',
		fileName: 'lesson.cjs'
	});
	expect(compiled.diagnostics).toEqual([]);
	const result = await executeBrowserTypeScriptArtifact(compiled.artifact!, {});
	expect(result).toEqual({ stdout: '', stderr: '', exitCode: 3 });
});

it('keep object fields when logging circular references', async () => {
	const compiled = await compileTypeScript({
		code: "const o={label:'x'};o.next=o;console.log(o);",
		language: 'javascript',
		fileName: 'lesson.cjs'
	});
	expect(compiled.diagnostics).toEqual([]);
	const result = await executeBrowserTypeScriptArtifact(compiled.artifact!, {});
	expect(result.stdout).toContain('x');
	expect(result.stdout).toContain('Circular');
	expect(result.exitCode).toBe(0);
});

it('consume console style arguments in formatted output', async () => {
	const compiled = await compileTypeScript({
		code: "console.log('%cvalue=%s', 'color:red','ok');",
		language: 'javascript',
		fileName: 'lesson.cjs'
	});
	expect(compiled.diagnostics).toEqual([]);
	const result = await executeBrowserTypeScriptArtifact(compiled.artifact!, {});
	expect(result).toEqual({ stdout: 'value=ok\n', stderr: '', exitCode: 0 });
});

it('report guest source lines in JavaScript runtime stacks', async () => {
	const compiled = await compileTypeScript({
		code: "// source line 1\n\nthrow new Error('at three');",
		language: 'javascript',
		fileName: 'lesson.cjs'
	});
	expect(compiled.diagnostics).toEqual([]);
	const result = await executeBrowserTypeScriptArtifact(compiled.artifact!, {});
	expect(result.stderr).toContain('lesson.cjs:3:7');
	expect(result.exitCode).toBe(1);
});

it('coerce assignments to process.env to strings', async () => {
	const compiled = await compileTypeScript({
		code: 'process.env.NEXT_AUDIT=42;console.log(typeof process.env.NEXT_AUDIT,process.env.NEXT_AUDIT);',
		language: 'javascript',
		fileName: 'lesson.cjs'
	});
	expect(compiled.diagnostics).toEqual([]);
	const result = await executeBrowserTypeScriptArtifact(compiled.artifact!, {});
	expect(result).toEqual({ stdout: 'string 42\n', stderr: '', exitCode: 0 });
});

it('preserve SWC diagnostic messages and source positions', async () => {
	const compiled = await compileTypeScript({
		code: 'const a = 1;\n\nconst b: = 2;',
		fileName: 'lesson.ts',
		language: 'typescript'
	});
	expect(compiled.success).toBe(false);
	expect(compiled.diagnostics[0]).toMatchObject({
		fileName: 'lesson.ts',
		lineNumber: 3,
		columnNumber: 10,
		message: expect.stringContaining('Unexpected token')
	});
});

it('streams descriptor bytes separately and flushes incomplete UTF-8 at exit', async () => {
	const compiled = await compileTypeScript({
		language: 'javascript',
		code: "\nconst fs = require('fs');\nfs.writeFileSync(1, Buffer.from([0xef, 0xbb, 0xbf, 0xc3]));\nfs.writeFileSync(2, '!');\nfs.writeFileSync(1, Buffer.from([0xa9]));\nfs.writeFileSync(2, Buffer.from([0xe2]));"
	});
	expect(compiled.diagnostics).toEqual([]);
	const result = await executeBrowserTypeScriptArtifact(compiled.artifact!);
	expect(result).toEqual({ stdout: '\ufeff\u00e9', stderr: '!\ufffd', exitCode: 0 });
});

it('rejects invalid file data before mutating an existing file', async () => {
	const compiled = await compileTypeScript({
		language: 'javascript',
		code: "\nconst fs = require('fs'); fs.writeFileSync('f', 'original');\ntry { fs.writeFileSync('f', {}); } catch (e) { console.log(e.code); }\nconsole.log(fs.readFileSync('f', 'utf8'));"
	});
	expect(compiled.diagnostics).toEqual([]);
	const result = await executeBrowserTypeScriptArtifact(compiled.artifact!);
	expect(result).toEqual({ stdout: 'ERR_INVALID_ARG_TYPE\noriginal\n', stderr: '', exitCode: 0 });
});

it('matches POSIX basename for slash-only paths and suffixes', async () => {
	const compiled = await compileTypeScript({
		language: 'javascript',
		code: "const p = require('path'); console.log(JSON.stringify([p.basename('/'),p.basename('/', '.js'),p.basename('//', '//')]));"
	});
	expect(compiled.diagnostics).toEqual([]);
	const result = await executeBrowserTypeScriptArtifact(compiled.artifact!);
	expect(result).toEqual({ stdout: '["","/",""]\n', stderr: '', exitCode: 0 });
});

it('preserves an unset exit status and validates explicit values', async () => {
	const compiled = await compileTypeScript({
		language: 'javascript',
		code: "\nconsole.log(process.exitCode === undefined);\nprocess.exitCode = '2'; console.log(typeof process.exitCode); process.exitCode = null;\ntry { process.exitCode = 'text'; } catch (e) { console.log(e.code); }\ntry { process.exitCode = 1.2; } catch (e) { console.log(e.code); }"
	});
	expect(compiled.diagnostics).toEqual([]);
	const result = await executeBrowserTypeScriptArtifact(compiled.artifact!);
	expect(result).toEqual({
		stdout: 'true\nnumber\nERR_INVALID_ARG_TYPE\nERR_OUT_OF_RANGE\n',
		stderr: '',
		exitCode: 0
	});
});

it('stops promise callbacks and completes a pending top-level await on exit', async () => {
	const compiled = await compileTypeScript({
		language: 'javascript',
		code: "\nPromise.resolve().then(() => process.exit(3)).catch(() => console.log('caught')).finally(() => console.log('finally'));\nawait new Promise(() => {}); console.log('later');"
	});
	expect(compiled.diagnostics).toEqual([]);
	const result = await executeBrowserTypeScriptArtifact(compiled.artifact!);
	expect(result).toEqual({ stdout: '', stderr: '', exitCode: 3 });
});

it('preserves environment prototype methods while assigning string values', async () => {
	const compiled = await compileTypeScript({
		language: 'javascript',
		code: "console.log(process.env.hasOwnProperty('review')); process.env.review = 42; console.log(process.env.hasOwnProperty('review'),typeof process.env.review);"
	});
	expect(compiled.diagnostics).toEqual([]);
	const result = await executeBrowserTypeScriptArtifact(compiled.artifact!);
	expect(result).toEqual({ stdout: 'false\ntrue string\n', stderr: '', exitCode: 0 });
});

it('suppresses host actions from asynchronous callbacks after termination', async () => {
	const compiled = await compileTypeScript({
		language: 'javascript',
		code: `
const fs = require('fs');
const work = Promise.resolve().then(() => process.exit(7));
work.catch(() => { fs.readFileSync(0); console.log('late'); });
setTimeout(() => console.log('timer'), 0);
await new Promise(resolve => setTimeout(resolve, 2));`
	});
	const seen: string[] = [];
	let reads = 0;
	const result = await executeBrowserTypeScriptArtifact(compiled.artifact!, {
		stdout: (value) => seen.push(value),
		stdin: () => {
			reads++;
			return null;
		}
	});
	await new Promise((resolve) => setTimeout(resolve, 10));
	expect([result.exitCode, reads, seen]).toEqual([7, 0, []]);
});
it('preserves the receiver and callback identity for ordinary user methods', async () => {
	const output = await run(`
const callback = () => 1;
const thing = { then(fn) { console.log(this === thing, fn === callback) } };
if (process.exitCode == null) thing.then(callback);`);
	expect(output).toBe('true true\n');
});
it('keeps the native fast path for long expressions using process.env', async () => {
	const code = 'void process.env; console.log(' + Array(6000).fill('1').join('+') + ')';
	const result = await executeBrowserTypeScriptArtifact({
		language: 'javascript',
		javascript: code,
		source: code,
		fileName: 'long.js'
	});
	expect(result.stdout).toBe('6000\n');
});
it('observes a timer exit while the main program is waiting', async () => {
	const compiled = await compileTypeScript({
		language: 'javascript',
		code: `
setTimeout(() => process.exit(9), 0);
await new Promise(() => {});`
	});
	await expect(executeBrowserTypeScriptArtifact(compiled.artifact!)).resolves.toEqual({
		exitCode: 9,
		stdout: '',
		stderr: ''
	});
});
