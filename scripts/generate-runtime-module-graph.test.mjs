import assert from 'node:assert/strict';
import test from 'node:test';
import {
	analyzeRuntimeModule,
	createRuntimeModuleGraph,
	renderRuntimeModuleGraph
} from './generate-runtime-module-graph.mjs';

const read = (sources) => async (name) => Buffer.from(sources[name]);

test('records the source ranges that depend on the module URL', () => {
	const source = `import './a.js';
export * from "../b.js";
const url = import.meta.url;
const c = () => import('./c.js');
const text = "import './not-an-import.js'";
await import(url);`;
	const edits = analyzeRuntimeModule(source, 'lib/src/index.js');
	assert.deepEqual(
		edits.map(([start, end, ...rest]) => [source.slice(start, end), ...rest]),
		[
			["'./a.js'", 'lib/src/a.js'],
			['"../b.js"', 'lib/b.js'],
			['import.meta'],
			["import('./c.js'", 'lib/src/c.js', 1]
		]
	);
});

test('follows static and dynamic imports in a stable order', async () => {
	const graph = await createRuntimeModuleGraph(
		read({
			'x/index.js': `import './z.js'; import('./a.js');`,
			'x/a.js': `import './index.js';`,
			'x/z.js': ''
		}),
		['x/index.js']
	);
	assert.deepEqual(Object.keys(graph), ['x/a.js', 'x/index.js', 'x/z.js']);
	assert.match(renderRuntimeModuleGraph(graph), /"x\/index\.js": \{"sha256":"[a-f0-9]{64}"/u);
});

test('rejects imports that a Blob module cannot resolve', async () => {
	assert.throws(() => analyzeRuntimeModule(`import 'svelte';`, 'x/index.js'), /bare module/u);
	assert.throws(
		() => analyzeRuntimeModule(`import '../../y.js';`, 'x/index.js'),
		/unsupported path/u
	);
	await assert.rejects(
		createRuntimeModuleGraph(
			read({ 'x/a.js': `import './b.js';`, 'x/b.js': `import './a.js';` }),
			['x/a.js']
		),
		/import each other/u
	);
});
