export type CoffeeScriptSourceMap = Array<Array<
	[generatedColumn: number, sourceLine: number, sourceColumn: number]
> | null>;

export function coffeeScriptPosition(map: CoffeeScriptSourceMap, line: number, column: number) {
	let row = line - 1;
	while (row >= 0 && !map[row]) row--;
	const entries = map[row];
	if (!entries) return;
	for (let i = entries.length - 1; i >= 0; i--) {
		const [generatedColumn, sourceLine, sourceColumn] = entries[i]!;
		if (generatedColumn < column) return { line: sourceLine + 1, column: sourceColumn + 1 };
	}
}
