"""Record expression values in a disposable Pyodide debugger worker."""
import ast
import contextlib
import io
import json
import sys

_source_text, _input_text = json.load(sys.stdin)
_bytes = _source_text.encode("utf8")
_positions = [0]
for _i, _byte in enumerate(_bytes):
    if _byte == 10:
        _positions.append(_i+1)

_sites = []
_steps = []
_truncated = False
_active = {}
_next_id = 0
_frame_count = 0


def _utf16(line, column):
    return len(_bytes[:_positions[line-1]+column].decode().encode("utf-16-le")) // 2


def _preview(value):
    # Rendering a local must not trip Python's decimal digit limit. Bound the
    # input to repr as well as the output, including elements inside a list.
    if type(value) is int and value.bit_length() > 398:
        return f"<int {value.bit_length()} bits>"
    if type(value) is str:
        return repr(value[:120])[:120]
    if type(value) in (int, float, bool, type(None)):
        return repr(value)[:120]
    if type(value) in (list, tuple) and all(type(v) in (int, float, str, bool) for v in value[:12]):
        left, right = ("[", "]") if type(value) is list else ("(", ")")
        items = ", ".join(_preview(v) for v in value[:12])
        if type(value) is tuple and len(value) == 1:
            items += ","
        return (left + items + right + ("…" if len(value) > 12 else ""))[:120]
    return "<" + type(value).__name__ + ">"


def _tap(index, value):
    return _capture(index, value, sys._getframe(1))


def _capture(index, value, frame):
    global _truncated, _active, _next_id, _frame_count
    if len(_steps) >= 4000 or _frame_count >= 16000:
        _truncated = True
        return value
    frames = []
    active = {}
    while frame and frame.f_code.co_filename == 'main.py' and len(frames) < 128:
        if frame not in _active:
            _next_id += 1
            _active[frame] = _next_id
        active[frame] = _active[frame]
        visible = {}
        for name, v in frame.f_locals.items():
            if not name.startswith(("__", ".")):
                visible[name] = _preview(v)
                if len(visible) >= 64:
                    break
        start = _utf16(frame.f_lineno, 0) if frames else _sites[index]['start']
        frames.append(dict(id=active[frame], functionName=frame.f_code.co_name,
                           start=start, locals=visible))
        frame = frame.f_back
    _active = active
    _frame_count += len(frames)
    _steps.append(dict(_sites[index], value=_preview(value), frames=frames))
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
class _Output(io.StringIO):
    def write(self, data):
        super().write(data[:max(0, 65536-self.tell())])
        return len(data)


_stdout = _Output()
_stderr = _Output()
_original = sys.stdin
_exit = 0
try:
    sys.stdin = io.StringIO(_input_text)
    with contextlib.redirect_stdout(_stdout), contextlib.redirect_stderr(_stderr):
        exec(compile(_tree, "main.py", "exec"), {"__name__": "__main__", "__wi_tap__": _tap})
except SystemExit as error:
    # Only an exit that escapes the program ends the recording. sys.exit()
    # never returns to a call probe, so keep the last user frame explicitly.
    if error.code is None:
        _exit = 0
    elif isinstance(error.code, int):
        code = int.__int__(error.code)
        _exit = code if -(1 << 31) <= code < (1 << 31) else -1
    else:
        print(error.code, file=_stderr)
        _exit = 1
    where = None
    tb = error.__traceback__
    while tb:
        if tb.tb_frame.f_code.co_filename == "main.py":
            where = tb
        tb = tb.tb_next
    if where:
        line = where.tb_lineno
        raw = _bytes[_positions[line-1]:_positions[line] if line < len(_positions) else None]
        _sites.append(dict(start=_utf16(line, len(raw)-len(raw.lstrip())),
                           end=_utf16(line, len(raw.rstrip())), operator="exit"))
        _capture(len(_sites)-1, _exit, where.tb_frame)
except BaseException as error:
    import traceback
    _exit = 1
    traceback.print_exception(error, file=_stderr)
finally:
    sys.stdin = _original
# The disposable worker owns this file. Keep the trace separate from user
# output, display hooks and any writes to the original file descriptors.
with open("operator-trace.json", "w", encoding="utf-8") as _result:
    _result.write(json.dumps(dict(events=_steps, stdout=_stdout.getvalue(),
                                  stderr=_stderr.getvalue(), exitCode=_exit, truncated=_truncated)))
