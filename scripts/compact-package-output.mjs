#!/usr/bin/env node
import { readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { minify } from 'terser';
import ts from 'typescript';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Comments that bundlers act on, and notices that must stay with the code. */
const KEPT_COMMENT =
	/@vite-ignore|webpackIgnore|turbopackIgnore|licen[cs]e|copyright|SPDX|adapted from|Apache-2\.0|@preserve|^!/i;

/**
 * Minify a published module.
 *
 * Only white space, comments and the names of local variables go. Function and class names stay,
 * and a new line separates statements instead of a semicolon, so that a stack trace still tells
 * where an error is. Expressions are not rewritten: inlining a constant could turn an import that
 * is hidden from bundlers into one that they resolve.
 *
 * @param {string} source
 */
export async function minifyModule(source) {
	const { code = '' } = await minify(source, {
		module: true,
		compress: false,
		mangle: { keep_classnames: true, keep_fnames: true },
		format: {
			comments: (_node, comment) => KEPT_COMMENT.test(comment.value),
			preserve_annotations: true,
			semicolons: false
		}
	});
	return `${code}\n`;
}

/**
 * Indent a declaration file with tabs, as in the sources. TypeScript always emits four spaces.
 * Documentation comments stay for editors. Drop the reference to the unpublished source map.
 *
 * @param {string} source
 */
export function compactDeclarations(source) {
	const file = ts.createSourceFile('module.d.ts', source, ts.ScriptTarget.Latest);
	// White space that starts a line inside a template literal type belongs to its value.
	/** @type {[number, number][]} */
	const literals = [];
	/** @param {ts.Node} node */
	const visit = (node) => {
		if (
			ts.isNoSubstitutionTemplateLiteral(node) ||
			ts.isTemplateHead(node) ||
			ts.isTemplateMiddleOrTemplateTail(node)
		)
			literals.push([node.getStart(file), node.end]);
		ts.forEachChild(node, visit);
	};
	visit(file);
	return source
		.replace(/^(?: {4})+/gm, (indent, /** @type {number} */ offset) =>
			literals.some(([start, end]) => start < offset && offset < end)
				? indent
				: '\t'.repeat(indent.length / 4)
		)
		.replace(/\n\/\/# sourceMappingURL=\S+\s*$/, '\n');
}

/** @param {string} packageDirectory */
export async function compactPackage(packageDirectory) {
	const dist = path.join(packageDirectory, 'dist');
	let saved = 0;
	for (const file of await readdir(dist, { recursive: true })) {
		if (!/\.(?:js|d\.ts)$/.test(file)) continue;
		const target = path.join(dist, file);
		const source = await readFile(target, 'utf8');
		const compact = file.endsWith('.js')
			? await minifyModule(source)
			: compactDeclarations(source);
		await writeFile(target, compact);
		saved += Buffer.byteLength(source) - Buffer.byteLength(compact);
	}
	return saved;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const workspace = path.join(REPO_ROOT, 'packages');
	const directories = [
		REPO_ROOT,
		...(await readdir(workspace)).map((name) => path.join(workspace, name))
	];
	for (const directory of directories) {
		const manifest = JSON.parse(await readFile(path.join(directory, 'package.json'), 'utf8'));
		if (manifest.private) continue;
		console.log(
			`Compacted ${manifest.name} by ${(await compactPackage(directory)).toLocaleString('en-US')} bytes.`
		);
	}
}
