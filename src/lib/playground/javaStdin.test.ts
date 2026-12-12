// @vitest-environment node
import { it, expect } from 'vitest';
import { prepareJavaStdinInjection } from './javaStdin';

it('redirects Java input by token offsets without rewriting strings, comments or unrelated fields', () => {
	const code = `class Main {
 String s = "System.in java.util.Scanner"; // System.in
 Object a = java.lang.System.in;
 Object b = System /* allow whitespace */ . in;
 Object c = other.System.in;
 }`;
	const result = prepareJavaStdinInjection(code, '', false);
	expect(result.usesStdin).toBe(true);
	expect(result.transformedCode).toBe(
		code
			.replace('java.lang.System.in', 'WasmIdleStdin.open()')
			.replace('System /* allow whitespace */ . in', 'WasmIdleStdin.open()')
	);
	expect(
		prepareJavaStdinInjection('class Main{String s="System.in";}', '', false).usesStdin
	).toBe(false);
});
