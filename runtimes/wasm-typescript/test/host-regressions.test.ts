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
