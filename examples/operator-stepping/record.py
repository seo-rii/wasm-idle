"""Small Pyodide recording adapter for the operator stepping example."""
import ast
import contextlib
import io
import json
import sys

_bytes = _source_text.encode("utf8")
_positions = [0]
for _i, _byte in enumerate(_bytes):
    if _byte == 10:
        _positions.append(_i+1)

_sites = []
_steps = []
_truncated = False


def _utf16(line, column):
    return len(_bytes[:_positions[line-1]+column].decode().encode("utf-16-le")) // 2


def _preview(value):
    if type(value) in (int, float, str, bool, type(None)):
        return repr(value)[:120]
    if type(value) in (list, tuple) and all(type(v) in (int, float, str, bool) for v in value[:12]):
        return repr(value[:12])[:120] + ("…" if len(value) > 12 else "")
    return "<" + type(value).__name__ + ">"


def _tap(index, value):
    global _truncated
    if len(_steps) >= 4000:
        _truncated = True
        return value
    frame = sys._getframe(1)
    visible = {name: _preview(v) for name, v in frame.f_locals.items()
               if not name.startswith("__") and not name.startswith(".")}
    _steps.append(dict(_sites[index], value=_preview(value), locals=visible))
    return value


def _probe(node, value, op):
    index = len(_sites)
    _sites.append(dict(start=_utf16(node.lineno, node.col_offset),
                       end=_utf16(node.end_lineno, node.end_col_offset), operator=op))
    return ast.copy_location(ast.Call(ast.Name("__wi_tap__", ast.Load()),
                                      [ast.Constant(index), value], []), node)


class _Record(ast.NodeTransformer):
    def visit_BinOp(self, node):
        return _probe(node, self.generic_visit(node), type(node.op).__name__)

    visit_UnaryOp = visit_BinOp
    visit_BoolOp = visit_BinOp

    def visit_Compare(self, node):
        return _probe(node, self.generic_visit(node), "compare")

    def visit_Call(self, node):
        return _probe(node, self.generic_visit(node), "call")

    def visit_IfExp(self, node):
        return _probe(node, self.generic_visit(node), "if")

    def visit_Subscript(self, node):
        self.generic_visit(node)
        return _probe(node, node, "index") if isinstance(node.ctx, ast.Load) else node

    def visit_Assign(self, node):
        self.generic_visit(node)
        target = node.targets[0] if isinstance(node, ast.Assign) else node.target
        if not isinstance(target, ast.Name) or node.value is None:
            return node
        read = ast.copy_location(ast.Name(target.id, ast.Load()), target)
        return [node, ast.copy_location(ast.Expr(_probe(node, read, "store")), node)]

    visit_AugAssign = visit_Assign
    visit_AnnAssign = visit_Assign

    def visit_For(self, node):
        self.generic_visit(node)
        if isinstance(node.target, ast.Name):
            read = ast.copy_location(ast.Name(node.target.id, ast.Load()), node.target)
            node.body.insert(0, ast.copy_location(ast.Expr(_probe(node.target, read, "for")), node.target))
        return node


_tree = ast.fix_missing_locations(_Record().visit(ast.parse(_source_text, "main.py")))
_stdout = io.StringIO()
_stderr = io.StringIO()
_original = sys.stdin
try:
    sys.stdin = io.StringIO(_input_text)
    with contextlib.redirect_stdout(_stdout), contextlib.redirect_stderr(_stderr):
        exec(compile(_tree, "main.py", "exec"), {"__name__": "__main__", "__wi_tap__": _tap})
finally:
    sys.stdin = _original
json.dumps(dict(events=_steps, stdout=_stdout.getvalue(), stderr=_stderr.getvalue(),
                exitCode=0, truncated=_truncated))
