import type { PyodideInterface } from 'pyodide';

/**
 * Compiles Coconut source with Coconut's own compiler (`coconut.compiler.Compiler`, the object
 * behind `coconut.api.parse`). `coconut.api` itself is not imported because it eagerly imports
 * setuptools for its import hook, which a single in-memory program never uses.
 *
 * `target="sys"` with the "sys" header matches `coconut --target sys`: the generated Python targets
 * the running interpreter and imports Coconut's runtime header from the installed package.
 * Compilation errors are printed in the Coconut command line's own format and returned as a
 * location for editor diagnostics.
 */
export const COCONUT_COMPILER_FACTORY = String.raw`
def __wasm_idle_make_coconut_compiler():
    import linecache
    import os
    from coconut.compiler import Compiler
    from coconut.exceptions import CoconutException
    from coconut.terminal import logger

    compiler = Compiler(target="sys")

    def compile_source(source, filename):
        try:
            python = compiler.parse_sys(source)
        except CoconutException as error:
            logger.print_exc(error)
            diagnostic = {
                "message": str(getattr(error, "bare_message", None) or error.args[0] or "parsing failed")
            }
            location = getattr(error, "location", None)
            if location is not None:
                line, column, end_line, end_column = location
                diagnostic.update(
                    line = line + 1,
                    column = column + 1,
                    endLine = end_line + 1,
                    endColumn = end_column + 1,
                )
            return {"error": diagnostic}
        # Like the coconut command, run the compiled program as the .py file next to its source.
        stem, extension = os.path.splitext(filename)
        python_filename = stem + ".py" if extension == ".coco" else filename
        absolute = os.path.abspath(python_filename)
        # Tracebacks show the compiled lines, whose comments point back to the Coconut source.
        linecache.cache[absolute] = (len(python), None, python.splitlines(True), absolute)
        return {"python": python, "filename": python_filename}

    return compile_source

__wasm_idle_make_coconut_compiler
`;

export type CoconutCompileResult =
	| { python: string; filename: string }
	| {
			diagnostic: {
				lineNumber: number;
				columnNumber?: number;
				endColumnNumber?: number;
				severity: 'error';
				message: string;
			};
	  };

/** Keep the compiler proxy private and pass source without interpolating it into Python. */
export function createCoconutCompiler(runtime: PyodideInterface) {
	const factory = runtime.runPython(COCONUT_COMPILER_FACTORY);
	let compile: any;
	try {
		compile = factory();
	} finally {
		factory.destroy();
	}
	return {
		compile(source: string, filename: string): CoconutCompileResult {
			const proxy = compile(source, filename);
			let result: any;
			try {
				result = proxy.toJs({ dict_converter: Object.fromEntries });
			} finally {
				proxy.destroy();
			}
			if (typeof result?.python === 'string' && typeof result.filename === 'string') {
				return { python: result.python, filename: result.filename };
			}
			const error = result?.error ?? {};
			const lineNumber = Number.isSafeInteger(error.line) && error.line > 0 ? error.line : 1;
			const columnNumber =
				Number.isSafeInteger(error.column) && error.column > 0 ? error.column : undefined;
			const endColumnNumber =
				columnNumber !== undefined &&
				error.endLine === error.line &&
				Number.isSafeInteger(error.endColumn) &&
				error.endColumn > columnNumber
					? error.endColumn
					: undefined;
			return {
				diagnostic: {
					lineNumber,
					...(columnNumber !== undefined ? { columnNumber } : {}),
					...(endColumnNumber !== undefined ? { endColumnNumber } : {}),
					severity: 'error',
					message: typeof error.message === 'string' ? error.message : 'parsing failed'
				}
			};
		},
		dispose() {
			compile.destroy();
		}
	};
}
