#!/usr/bin/env node
import { readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * Indent emitted code with tabs, as in the sources. TypeScript always emits four spaces, which
 * take about a sixth of the published code. Line numbers, comments and names stay the same.
 *
 * The packages ship without source maps, because the maps need sources that are not shipped.
 * Drop the references to them as well.
 *
 * @param {string} source
 * @param {string} [fileName]
 */
export function compactModule(source, fileName = 'module.js') {
	const file = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest);
	// White space that starts a line inside one of these belongs to its value.
	/** @type {[number, number][]} */
	const literals = [];
	/** @param {ts.Node} node */
	const visit = (node) => {
		if (
			ts.isStringLiteral(node) ||
			ts.isNoSubstitutionTemplateLiteral(node) ||
			ts.isTemplateHead(node) ||
			ts.isTemplateMiddleOrTemplateTail(node)
		)
			literals.push([node.getStart(file), node.end]);
		ts.forEachChild(node, visit);
	};
	visit(file);

	let index = 0;
	return source
		.replace(/^(?: {4})+/gm, (indent, /** @type {number} */ offset) => {
			while (index < literals.length && literals[index][1] <= offset) index++;
			const literal = literals[index];
			return literal && literal[0] < offset ? indent : '\t'.repeat(indent.length / 4);
		})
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
		const compact = compactModule(source, file);
		if (compact === source) continue;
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
