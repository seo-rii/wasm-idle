#!/usr/bin/env node
// Node development tool. The generated ES module has no runtime library imports.
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readFileSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import ts from 'typescript';
import { compileHostWrites } from './browser-host-writes.mjs';

export function instrumentHostWrites(source, fileName) {
	return compileHostWrites(ts, source, fileName);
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
