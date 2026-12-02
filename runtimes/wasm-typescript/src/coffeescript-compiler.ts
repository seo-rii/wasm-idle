import { compile } from 'coffeescript/lib/coffeescript-browser-compiler-modern/coffeescript.js';

import type { CoffeeScriptSourceMap } from './coffeescript-source-map.js';

// Use the upstream browser compiler unchanged. Native JavaScript execution and
// the existing console/filesystem builtins are shared with the JS/TS runner.
export function compileCoffeeScript(source: string, fileName: string) {
	const { js, sourceMap } = compile(source, {
		sourceMap: true,
		bare: true,
		filename: fileName,
		literate: /\.litcoffee$/iu.test(fileName)
	});
	// Artifacts cross the worker boundary, so retain only structured-cloneable mappings.
	const mappings: CoffeeScriptSourceMap = Array.from(sourceMap.lines, (line) =>
		line
			? line.columns.flatMap(({ column, sourceLine, sourceColumn }) => [
					[column, sourceLine, sourceColumn] as [number, number, number]
				])
			: null
	);
	return { js, mappings };
}
