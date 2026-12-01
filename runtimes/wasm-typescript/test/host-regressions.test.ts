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
