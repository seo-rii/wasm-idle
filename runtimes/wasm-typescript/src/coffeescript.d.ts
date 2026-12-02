declare module 'coffeescript/lib/coffeescript-browser-compiler-modern/coffeescript.js' {
	export function compile(
		source: string,
		options: { bare: boolean; filename: string; literate: boolean; sourceMap: true }
	): {
		js: string;
		sourceMap: {
			lines: Array<{
				columns: Array<{ column: number; sourceLine: number; sourceColumn: number }>;
			}>;
		};
	};
}
