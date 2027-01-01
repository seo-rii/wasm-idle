// The optional math module is built separately in runtimes/pyodide/linux-libm.
// Keep signed zero across Pyodide's JS boundary (plain integral Numbers become Python ints).
export function linuxPower(module: WebAssembly.Module) {
	const { exports } = new WebAssembly.Instance(module);
	function operation(name: string) {
		const fn = exports[name];
		if (typeof fn !== 'function') throw new Error(`Missing Linux libm export ${name}`);
		return fn as (...args: number[]) => number;
	}
	const pow = operation('__pow');
	const hypot = operation('__hypot');
	const atan2 = operation('__ieee754_atan2');
	const exp = operation('__exp');
	const log = operation('__log');
	const cos = operation('__cos');
	const sin = operation('__sin');

	// Older loaders can still serve a module that rounds the last pow polynomial term twice.
	if (pow(1.013, 621) !== 3044.1466377106717)
		throw new Error('Incompatible Linux pow rounding. Rebuild libm-x86_64-glibc.wasm.');

	return (x: number, y: number, real?: number, imag?: number) => {
		if (real === undefined || imag === undefined) return new Float64Array([pow(x, y)]);
		// Keep the order of CPython 3.13's _Py_c_pow, including where each operation rounds.
		const radius = hypot(x, y);
		const angle = atan2(y, x);
		let length = pow(radius, real);
		let phase = angle * real;
		if (imag !== 0) {
			length *= exp(-angle * imag);
			phase += imag * log(radius);
		}
		return new Float64Array([length * cos(phase), length * sin(phase)]);
	};
}

export const PYTHON_LINUX_COMPILE = String.raw`
def unstable_linux_format(tree, source):
    import ast
    import re

    # In a debug field such as {x=:02}, CPython stores the label as a
    # constant ending exactly where the format spec starts. Ordinary literal
    # text before a formatted value ends at its opening brace instead.
    lines = None
    may_truncate = b"#" in source and b"}{" in source
    for node in ast.walk(tree):
        if not isinstance(node, ast.JoinedStr):
            continue
        for i, field in enumerate(node.values):
            if not isinstance(field, ast.FormattedValue) or field.format_spec is None:
                continue
            spec = field.format_spec
            # Debian's 3.13.5 rejects some newlines accepted by Pyodide's 3.13.2.
            if spec.lineno != field.end_lineno:
                if lines is None:
                    if b"coding" in source:
                        return True
                    # Only short quoted strings reject a physical line break.
                    # Treat a possible mixture of both quote styles conservatively.
                    short = re.search(br"""(?i)fr?(?:"(?!"")|'(?!''))""", source)
                    lines = source.splitlines() if short else []
                # One trailing backslash continues the line in either version.
                if any(not s.endswith(b"\\") or s.endswith(b"\\\\")
                       for s in lines[spec.lineno - 1:field.end_lineno - 1]):
                    return True
            if not i or not isinstance(node.values[i - 1], ast.Constant):
                continue
            label = node.values[i - 1]
            if (label.end_lineno, label.end_col_offset) != (spec.lineno, spec.col_offset):
                continue
            # A label can include the preceding nested field. A comment
            # marker, even inside a literal, can hide the closing brace.
            if "}{" in label.value or (may_truncate and i > 1):
                return True
            # An earlier equals sign can change which expression text is saved.
            for term in ast.walk(field.value):
                if isinstance(term, (ast.NotEq, ast.keyword, ast.NamedExpr)):
                    return True
                if isinstance(term, ast.Lambda) and (term.args.defaults or any(term.args.kw_defaults)):
                    return True
    return False


def incompatible_linux_identifier(tree, future):
    import ast

    # CPython has already normalized identifiers. A regular True, False or
    # None is a Constant. An identifier such as fullwidth T followed by rue
    # can normalize to the same text but occupy a name field instead.
    reserved = ("True", "False", "None")
    for node in ast.walk(tree):
        if isinstance(node, ast.Constant):
            continue
        if isinstance(node, ast.type_param) and node.name == "__classdict__":
            return True
        if isinstance(node, ast.NotEq) and "barry_as_FLUFL" in future:
            return True
        # Imports may be dotted. Global, nonlocal and class patterns can
        # contain lists of identifiers instead of individual name nodes.
        for _, value in ast.iter_fields(node):
            if isinstance(value, str):
                if any(part in reserved for part in value.split(".")):
                    return True
            elif isinstance(value, list) and value and isinstance(value[0], str):
                if any(name in reserved for name in value):
                    return True
    return False


def linux_code(source, filename, optimization):
    import ast
    import cmath
    import math
    import re
    import sys

    if sys.implementation.cache_tag != "cpython-313":
        raise ValueError("Linux x86-64 glibc bytecode requires CPython 3.13")

    def compile_tree(obj, mode="exec", flags=0):
        return compile(obj, filename, mode, flags, dont_inherit=True, optimize=optimization)

    # An encoding cookie can hide non-ASCII names in ASCII source bytes.
    encoded = b"coding" in source
    check_names = (encoded or not source.isascii() or b"__classdict__" in source
                   or b"barry_as_FLUFL" in source)
    check_format = encoded or (b":" in source and re.search(br"""(?i)fr?['"]""", source))
    if b"*" not in source and not check_names and not check_format:
        return compile_tree(source)

    tree = compile_tree(source, flags=ast.PyCF_ONLY_AST)
    future = {
        name.name for stmt in tree.body
        if isinstance(stmt, ast.ImportFrom) and stmt.level == 0 and stmt.module == "__future__"
        for name in stmt.names
    }
    if check_names and incompatible_linux_identifier(tree, future):
        del tree
        raise ValueError("Cannot reproduce this identifier on Linux Python 3.13")
    if check_format and unstable_linux_format(tree, source):
        del tree
        raise ValueError("Cannot reproduce this f-string format on Linux")
    if not encoded and b"*" not in source:
        return compile_tree(tree)
    deferred = "annotations" in future
    # Visit children first without recursing on long expressions. Postponed
    # annotations must still stringify to their original expressions.
    operations = []
    stack = [(tree, None, None)]
    while stack:
        node, parent, slot = stack.pop()
        if isinstance(node, ast.BinOp) and isinstance(node.op, (ast.Mult, ast.Pow)):
            operations.append((node, parent, slot))
        for key, child in ast.iter_fields(node):
            if deferred and key in ("annotation", "returns"):
                continue
            if isinstance(child, ast.AST):
                stack.append((child, node, key))
            elif isinstance(child, list):
                stack.extend((item, child, i) for i, item in enumerate(child)
                             if isinstance(item, ast.AST))

    # Ask the actual optimizer which subexpressions fold. Never evaluate
    # source. Cache both successes and misses to avoid recompiling long chains.
    constants = {}
    def folded(expr):
        if isinstance(expr, ast.Constant):
            return expr
        if expr in constants:
            return constants[expr]
        if isinstance(expr, ast.Name) and expr.id != "__debug__":
            return None
        result = compile_tree(ast.Expression(expr), "eval",
                              ast.PyCF_ONLY_AST | ast.PyCF_OPTIMIZED_AST).body
        return result if isinstance(result, ast.Constant) else None

    def wide_repeat(seq, count):
        return (type(seq) in (str, bytes, tuple) and not seq and type(count) is int
                and -(1 << 63) <= count < (1 << 63)
                and not -(1 << 31) <= count < (1 << 31))

    def retry_power_kind(a, b):
        # Pyodide can leave a BinOp when only its libm overflows. Never
        # override CPython's size limit for folding integer powers.
        if isinstance(a, int) and isinstance(b, int):
            return None
        if not isinstance(a, (int, float, complex)) or not isinstance(b, (int, float, complex)):
            return None
        try:
            if not cmath.isfinite(a) or not cmath.isfinite(b):
                return None
        except OverflowError:
            return None  # An integer operand cannot be converted to double.
        if isinstance(a, complex) or isinstance(b, complex):
            return complex
        # float_pow delegates a negative base with a fractional exponent
        # to complex_pow, even when both operands are real.
        if a < 0 and isinstance(b, float) and not b.is_integer():
            return complex
        return float

    for node, parent, key in reversed(operations):
        left = folded(node.left)
        right = folded(node.right) if left is not None else None
        if left is None or right is None:
            constants[node] = None
            continue
        a, b = left.value, right.value
        if isinstance(node.op, ast.Mult):
            # Change only the count. In particular, a folded empty string
            # at the start of a suite must not become a docstring.
            if wide_repeat(a, b):
                right = node.right = ast.copy_location(ast.Constant(0), node.right)
            elif wide_repeat(b, a):
                left = node.left = ast.copy_location(ast.Constant(0), node.left)
        probe = ast.copy_location(ast.BinOp(left, node.op, right), node)
        result = constants[node] = folded(probe)
        if not isinstance(node.op, ast.Pow):
            continue
        kind = type(result.value) if result is not None else retry_power_kind(a, b)
        if kind is float:
            if not a or not math.isfinite(a) or not math.isfinite(b):
                continue
            value, = linux_power(float(a), float(b)).to_py()
            if not math.isfinite(value):
                if result is None:
                    continue  # Both targets leave the overflow for runtime.
                raise ValueError("Cannot reproduce a non-finite real power on Linux")
        elif kind is complex:
            a, b = complex(a), complex(b)
            # NaN signs and libm domain errors can vary even between native
            # CPython builds. Leave these inputs to the caller's native compiler.
            if result is not None and not all(map(cmath.isfinite, (a, b, result.value))):
                raise ValueError("Cannot reproduce a non-finite complex power on Linux")
            if not a or (not b.imag and b.real.is_integer() and abs(b.real) <= 100):
                continue  # CPython uses integer exponentiation here, without libm.
            value = complex(*linux_power(a.real, a.imag, b.real, b.imag).to_py())
            if not cmath.isfinite(value):
                # CPython raises on an infinite component, but folds two NaNs
                # from zero times infinity even if Pyodide left a BinOp.
                if result is None and cmath.isinf(value):
                    continue  # Both targets leave the overflow for runtime.
                raise ValueError("Cannot reproduce a non-finite complex power on Linux")
        else:
            continue
        replacement = constants[node] = ast.copy_location(ast.Constant(value), node)
        if isinstance(parent, list):
            parent[key] = replacement
        else:
            setattr(parent, key, replacement)

    return compile_tree(tree)


def linux_bytecode_error(code, source):
    import sys
    from inspect import CO_OPTIMIZED

    has_nested_scope = None
    unicode_constants = {}
    string_sets = {}
    # Check what CPython kept, including nested code and containers.
    pending = [code]
    while pending:
        value = pending.pop()
        if isinstance(value, type(code)):
            # CPython stores a class's qualified name both in its first
            # constant and in co_qualname. A previously interned name can turn
            # one shared string into two strings with different marshal tags.
            is_class = not value.co_flags & CO_OPTIMIZED and value.co_name != "<module>"
            if (is_class and value.co_consts
                    and value.co_consts[0] == value.co_qualname
                    and value.co_consts[0] is not value.co_qualname):
                return "Cannot reproduce an interned class name on Linux"
            # A class comprehension can get its hidden local slots from a set
            # of names captured by inner scopes. Their order varies by hash seed.
            if (is_class and len(value.co_freevars) > 1
                    and len(set(value.co_varnames).intersection(value.co_freevars)) > 1):
                # Check the original AST only for these classes. Optimization
                # can remove a lambda while leaving its captured names behind.
                if has_nested_scope is None:
                    import ast
                    has_nested_scope = any(
                        isinstance(node, (ast.Lambda, ast.GeneratorExp))
                        for node in ast.walk(ast.parse(source))
                    )
                if has_nested_scope:
                    return "Cannot reproduce class comprehension local order on Linux"
            # Interning a string can rebuild its folded set. Equal sets in
            # separate constant tables can therefore be written twice or
            # shared by reference. A shared table is marshalled only once.
            for item in value.co_consts:
                if isinstance(item, frozenset) and any(
                        isinstance(s, str) and len(s) > 1 and sys._is_interned(s) for s in item):
                    if string_sets.setdefault(item, value.co_consts) is not value.co_consts:
                        return "Cannot reproduce repeated string sets on Linux"
                pending.append(item)
        elif isinstance(value, (tuple, frozenset)):
            pending.extend(value)
        elif isinstance(value, str) and not value.isascii():
            # A tuple of literals can also serve as a method's co_names.
            # Interning a mangled attribute on a later compile may split two
            # references to the same non-ASCII constant into distinct strings.
            if unicode_constants.setdefault(value, value) is not value:
                return "Cannot reproduce shared Unicode constants on Linux"
        elif isinstance(value, (float, complex)) and value != value:
            # WebAssembly and x86 can choose different NaN signs even with finite literals.
            return "Cannot reproduce a folded NaN on Linux"


def linux_bytecode(source, filename, optimization, mode, timestamp):
    from importlib import _bootstrap_external, util
    # Release all AST references before marshal encodes its reference flags.
    code = linux_code(source, filename, optimization)
    error = linux_bytecode_error(code, source)
    if error:
        # Pyodide retains the last traceback. Keeping the code alive there
        # interns nested class names for the next compile, changing marshal bytes.
        del code
        raise ValueError(error)
    if mode == "timestamp":
        return _bootstrap_external._code_to_timestamp_pyc(code, timestamp, len(source))
    return _bootstrap_external._code_to_hash_pyc(
        code, util.source_hash(source), checked=mode != "unchecked-hash"
    )

`;
