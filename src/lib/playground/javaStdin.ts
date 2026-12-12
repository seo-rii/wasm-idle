import { lexAndParse, type IToken } from 'java-parser';
const JAVA_STDIN_HELPER_CLASS = 'WasmIdleStdin';
const JAVA_SCANNER_COMPAT_SENTINEL = '// wasm-idle Scanner compatibility shim';
const JAVA_SCANNER_COMPAT_SHIM = `${JAVA_SCANNER_COMPAT_SENTINEL}
final class Scanner implements AutoCloseable {
    private final java.io.Reader reader;
    private int bufferedChar = Integer.MIN_VALUE;
    private String bufferedToken = null;
    private boolean closed = false;

    Scanner(java.io.InputStream input) {
        this(input, java.nio.charset.Charset.defaultCharset());
    }

    Scanner(java.io.InputStream input, java.nio.charset.Charset charset) {
        this.reader = new java.io.InputStreamReader(input, charset);
    }

    Scanner(String source) {
        this.reader = new java.io.StringReader(source != null ? source : "");
    }

    private void ensureOpen() {
        if (closed) {
            throw new IllegalStateException("Scanner closed");
        }
    }

    private int readInputChar() {
        try {
            return reader.read();
        } catch (java.io.IOException error) {
            throw new RuntimeException(error);
        }
    }

    private int readChar() {
        ensureOpen();
        if (bufferedChar != Integer.MIN_VALUE) {
            int value = bufferedChar;
            bufferedChar = Integer.MIN_VALUE;
            return value;
        }
        return readInputChar();
    }

    private int peekChar() {
        ensureOpen();
        if (bufferedChar == Integer.MIN_VALUE) {
            bufferedChar = readInputChar();
        }
        return bufferedChar;
    }

    private boolean isWhitespace(int value) {
        return value == ' ' || value == '\\n' || value == '\\r' || value == '\\t' || value == '\\f';
    }

    private boolean skipWhitespace() {
        int value = peekChar();
        while (value != -1 && isWhitespace(value)) {
            readChar();
            value = peekChar();
        }
        return value != -1;
    }

    private String readTokenValue() {
        java.lang.StringBuilder token = new java.lang.StringBuilder();
        int value = peekChar();
        while (value != -1 && !isWhitespace(value)) {
            token.append((char) readChar());
            value = peekChar();
        }
        return token.toString();
    }

    public boolean hasNext() {
        ensureOpen();
        if (bufferedToken != null) {
            return true;
        }
        if (!skipWhitespace()) {
            return false;
        }
        bufferedToken = readTokenValue();
        return true;
    }

    public String next() {
        ensureOpen();
        if (bufferedToken != null) {
            String token = bufferedToken;
            bufferedToken = null;
            return token;
        }
        if (!skipWhitespace()) {
            throw new RuntimeException("No more tokens");
        }
        return readTokenValue();
    }

    public String nextLine() {
        ensureOpen();
        java.lang.StringBuilder line = new java.lang.StringBuilder();
        if (bufferedToken != null) {
            line.append(bufferedToken);
            bufferedToken = null;
        }
        int value = peekChar();
        if (line.length() == 0 && value == -1) {
            return "";
        }
        if (line.length() == 0 && value == '\\r') {
            readChar();
            if (peekChar() == '\\n') {
                readChar();
            }
            return "";
        }
        if (line.length() == 0 && value == '\\n') {
            readChar();
            return "";
        }
        while (true) {
            value = readChar();
            if (value == -1 || value == '\\n' || value == '\\r') {
                break;
            }
            line.append((char) value);
        }
        if (value == '\\r' && peekChar() == '\\n') {
            readChar();
        }
        return line.toString();
    }

    public int nextInt() {
        return Integer.parseInt(next());
    }

    public long nextLong() {
        return Long.parseLong(next());
    }

    public float nextFloat() {
        return Float.parseFloat(next());
    }

    public double nextDouble() {
        return Double.parseDouble(next());
    }

    public boolean hasNextInt() {
        if (!hasNext()) {
            return false;
        }
        try {
            Integer.parseInt(bufferedToken);
            return true;
        } catch (RuntimeException error) {
            return false;
        }
    }

    public boolean hasNextLong() {
        if (!hasNext()) {
            return false;
        }
        try {
            Long.parseLong(bufferedToken);
            return true;
        } catch (RuntimeException error) {
            return false;
        }
    }

    public boolean hasNextFloat() {
        if (!hasNext()) {
            return false;
        }
        try {
            Float.parseFloat(bufferedToken);
            return true;
        } catch (RuntimeException error) {
            return false;
        }
    }

    public boolean hasNextDouble() {
        if (!hasNext()) {
            return false;
        }
        try {
            Double.parseDouble(bufferedToken);
            return true;
        } catch (RuntimeException error) {
            return false;
        }
    }

    public void close() {
        if (closed) {
            return;
        }
        closed = true;
        try {
            reader.close();
        } catch (java.io.IOException error) {
            throw new RuntimeException(error);
        }
    }
}`;
/** Package-private helper declarations must be emitted once across a multi-file workspace. */
export function shareJavaScannerShim(source: string, packages: Set<string>) {
	const suffix = '\n\n' + JAVA_SCANNER_COMPAT_SHIM + '\n';
	if (!source.endsWith(suffix)) return source;
	const name = source.match(/^\s*package\s+([A-Za-z_][\w.]*)\s*;/m)?.[1] ?? '';
	if (packages.has(name)) return source.slice(0, -suffix.length) + '\n';
	packages.add(name);
	return source;
}

export interface PreparedJavaStdinInjection {
	usesStdin: boolean;
	stdinCacheKey: string;
	transformedCode: string;
	helperSourcePath: string | null;
	helperSource: string | null;
}

/** Preserve literals, comments and newlines when redirecting a qualified field access. */
function redirectJavaInput(code: string, className: string) {
	if (!code.includes('System') && !code.includes('Scanner'))
		return { source: code, usesStdin: false, usesScanner: false };
	let tokens: IToken[];
	try {
		tokens = lexAndParse(code).tokens;
	} catch {
		// Let the real compiler diagnose invalid compilation units unchanged.
		return { source: code, usesStdin: false, usesScanner: false };
	}
	const edits: { start: number; end: number; text: string }[] = [];
	let usesStdin = false;
	let usesScanner = false;
	let inImport = false;
	const match = (from: number, parts: string[]) =>
		parts.every((image, offset) => tokens[from + offset]?.image === image);
	const canShim =
		!code.includes(JAVA_SCANNER_COMPAT_SENTINEL) &&
		!tokens.some(
			(token, i) =>
				['class', 'interface', 'enum', 'record'].includes(token.image) &&
				tokens[i + 1]?.image === 'Scanner'
		) &&
		!tokens.some(
			(token, i) =>
				token.image === 'Scanner' &&
				tokens[i + 1]?.image === ';' &&
				tokens[i - 1]?.image === '.' &&
				!match(i - 4, ['java', '.', 'util', '.']) &&
				tokens
					.slice(0, i)
					.reverse()
					.find((t) => [';', 'import', '{', '}'].includes(t.image))?.image === 'import'
		);
	function replace(first: number, last: number, text: string) {
		const start = tokens[first].startOffset,
			end = tokens[last].endOffset + 1;
		const lines =
			code
				.slice(start, end)
				.match(/\r\n|[\r\n]/g)
				?.join('') ?? '';
		edits.push({ start, end, text: text + lines });
	}
	for (let i = 0; i < tokens.length; i++) {
		const token = tokens[i];
		if (token.image === 'import') {
			inImport = true;
			if (canShim && match(i, ['import', 'java', '.', 'util', '.', 'Scanner', ';'])) {
				usesScanner = true;
				replace(i, i + 6, '');
			}
		}
		if (token.image === ';') inImport = false;
		if (inImport) continue;
		if (canShim && token.image === 'Scanner') {
			if (match(i - 4, ['java', '.', 'util', '.']) && tokens[i - 5]?.image !== '.') {
				replace(i - 4, i, 'Scanner');
				usesScanner = true;
			} else if (tokens[i - 1]?.image !== '.') usesScanner = true;
		}
		if (!match(i, ['System', '.', 'in'])) continue;
		const start = match(i - 4, ['java', '.', 'lang', '.']) ? i - 4 : i;
		if (tokens[start - 1]?.image === '.') continue;
		usesStdin = true;
		replace(start, i + 2, className + '.open()');
	}
	let source = '',
		offset = 0;
	for (const edit of edits) {
		source += code.slice(offset, edit.start) + edit.text;
		offset = edit.end;
	}
	return { source: source + code.slice(offset), usesStdin, usesScanner };
}

export const prepareJavaStdinInjection = (
	code: string,
	stdin: string,
	hasExplicitStdin: boolean,
	inputClassName = JAVA_STDIN_HELPER_CLASS
): PreparedJavaStdinInjection => {
	const { source, usesStdin, usesScanner } = redirectJavaInput(code, inputClassName);
	const transformedCode = usesScanner
		? source.trimEnd() + '\n\n' + JAVA_SCANNER_COMPAT_SHIM + '\n'
		: source;
	if (!usesStdin)
		return {
			usesStdin: false,
			stdinCacheKey: '',
			transformedCode,
			helperSourcePath: null,
			helperSource: null
		};
	const packageMatch = code.match(/^\s*package\s+([A-Za-z_][\w.]*)\s*;/m);
	const packageName = packageMatch?.[1] || '';
	const helperSourcePath = packageName
		? `${packageName.replaceAll('.', '/')}/${JAVA_STDIN_HELPER_CLASS}.java`
		: `${JAVA_STDIN_HELPER_CLASS}.java`;
	const encodedBytes = [...new TextEncoder().encode(stdin)]
		.map((byte) => (byte > 0x7f ? byte - 0x100 : byte))
		.join(', ');

	return {
		usesStdin: true,
		stdinCacheKey: JSON.stringify([hasExplicitStdin, stdin]),
		transformedCode,
		helperSourcePath,
		helperSource: `${packageName ? `package ${packageName};\n\n` : ''}import java.io.InputStream;
import org.teavm.jso.JSObject;
import org.teavm.jso.browser.Window;
import org.teavm.jso.core.JSFunction;
import org.teavm.jso.core.JSMapLike;

final class ${JAVA_STDIN_HELPER_CLASS} extends InputStream {
    private static final byte[] INITIAL_DATA = new byte[] { ${encodedBytes} };
    private static final boolean HAS_EXPLICIT_INPUT = ${hasExplicitStdin ? 'true' : 'false'};
    private static final ${JAVA_STDIN_HELPER_CLASS} INSTANCE = new ${JAVA_STDIN_HELPER_CLASS}();
    private int position = 0;

    private ${JAVA_STDIN_HELPER_CLASS}() {
    }

    static InputStream open() {
        return INSTANCE;
    }

    private int readFromHost() {
        Window current = Window.current();
        if (current == null) {
            return -1;
        }
        JSMapLike<JSObject> globals = current.cast();
        JSObject stdin = globals.get("wasmIdleJavaStdin");
        if (stdin == null) {
            return -1;
        }
        JSFunction readByte = stdin.<JSMapLike<JSObject>>cast().get("readByte").cast();
        Object value = readByte.call(stdin);
        return value != null ? Integer.parseInt(value.toString()) : -1;
    }

    @Override
    public int read(byte[] b, int off, int len) {
        if (b == null) {
            throw new NullPointerException();
        }
        if (off < 0 || len < 0 || len > b.length - off) {
            throw new IndexOutOfBoundsException();
        }
        if (len == 0) {
            return 0;
        }
        if (position < INITIAL_DATA.length) {
            int count = Math.min(len, INITIAL_DATA.length - position);
            System.arraycopy(INITIAL_DATA, position, b, off, count);
            position += count;
            return count;
        }
        if (HAS_EXPLICIT_INPUT) {
            return -1;
        }
        int next = readFromHost();
        if (next == -1) {
            return -1;
        }
        b[off] = (byte) next;
        return 1;
    }

    @Override
    public int read() {
        if (position < INITIAL_DATA.length) {
            return INITIAL_DATA[position++] & 0xff;
        }
        return HAS_EXPLICIT_INPUT ? -1 : readFromHost();
    }
}
`
	};
};
