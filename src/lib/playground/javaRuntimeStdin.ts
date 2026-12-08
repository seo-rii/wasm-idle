import { prepareJavaStdinInjection, type PreparedJavaStdinInjection } from './javaStdin';

/** Browser execution input is runtime data. Retain the snapshot API for standalone callers. */
export function prepareJavaRuntimeStdinInjection(
	code: string,
	jspi = false,
	sharedPackage?: string
): PreparedJavaStdinInjection {
	const injection = prepareJavaStdinInjection(
		code,
		'',
		false,
		sharedPackage ? `${sharedPackage}.WasmIdleStdin` : undefined
	);
	if (!injection.usesStdin || !injection.helperSourcePath) return injection;
	const parts = injection.helperSourcePath.split('/');
	const className = parts.pop()!.replace(/\.java$/, '');
	const packageName = sharedPackage ?? parts.join('.');
	return {
		...injection,
		helperSourcePath: sharedPackage
			? sharedPackage + '/' + className + '.java'
			: injection.helperSourcePath,
		stdinCacheKey: jspi ? 'host-chunks-v3-jspi' : 'host-chunks-v2-jso',
		helperSource: `${packageName ? `package ${packageName};\n\n` : ''}import java.io.InputStream;
import org.teavm.jso.JSObject;
import org.teavm.jso.browser.Window;
import org.teavm.jso.core.JSFunction;
import org.teavm.jso.core.JSMapLike;
import org.teavm.jso.core.JSObjects;
import org.teavm.jso.typedarrays.Int8Array;

${sharedPackage ? 'public ' : ''}final class ${className} extends InputStream {
    private static final ${className} INSTANCE = new ${className}();
    private byte[] chunk = new byte[0];
    private int position = 0;
    private boolean ended = false;

    private ${className}() {}

    ${sharedPackage ? 'public ' : ''}static InputStream open() {
        return INSTANCE;
    }

    // Use classlib overlay methods: the pinned source compiler cannot compile @JSBody.
    // A host call obtains a block; copying its bytes keeps Java array ownership explicit.
    ${jspi ? '@org.teavm.interop.Import(module="wasm_idle", name="waitStdin") private static native void waitStdin();' : ''}
    private static byte[] readFromHost() {
        ${jspi ? 'waitStdin();' : ''}
        Window current = Window.current();
        if (current == null) return null;
        JSMapLike<JSObject> globals = current.cast();
        JSObject stdin = globals.get("wasmIdleJavaStdin");
        if (stdin == null) return null;
        JSMapLike<JSObject> input = stdin.cast();
        if (JSObjects.hasProperty(stdin, "readChunk")) {
            JSFunction readChunk = input.get("readChunk").cast();
            JSObject result = (JSObject) readChunk.call(stdin);
            if (result == null) return null;
            Int8Array array = result.cast();
            byte[] next = new byte[array.getLength()];
            for (int i = 0; i < next.length; i++) next[i] = array.get(i);
            return next;
        }
        JSFunction readByte = input.get("readByte").cast();
        Object value = readByte.call(stdin);
        int next = value != null ? Integer.parseInt(value.toString()) : -1;
        return next < 0 ? null : new byte[] { (byte) next };
    }

    private boolean ensureChunk() {
        while (position == chunk.length && !ended) {
            byte[] next = readFromHost();
            position = 0;
            if (next == null) {
                chunk = new byte[0];
                ended = true;
            } else {
                chunk = next;
            }
        }
        return position < chunk.length;
    }

    @Override
    public int read() {
        return ensureChunk() ? chunk[position++] & 0xff : -1;
    }

    @Override
    public int read(byte[] bytes, int offset, int length) {
        if (bytes == null) throw new NullPointerException();
        if (offset < 0 || length < 0 || length > bytes.length - offset) {
            throw new IndexOutOfBoundsException();
        }
        if (length == 0) return 0;
        if (!ensureChunk()) return -1;
        int count = Math.min(length, chunk.length - position);
        System.arraycopy(chunk, position, bytes, offset, count);
        position += count;
        return count;
    }

    @Override
    public int available() {
        return chunk.length - position;
    }
}
`
	};
}

/** Single cursor shared by compatibility byte reads and bounded block reads. */
export function createJavaStdinBridge(
	initialInput: string,
	explicit: boolean,
	readInput: () => string | null,
	maxChunkBytes = 4096
) {
	if (!Number.isSafeInteger(maxChunkBytes) || maxChunkBytes < 1) {
		throw new RangeError('Java stdin chunk size must be a positive safe integer');
	}
	const encoder = new TextEncoder();
	let bytes = encoder.encode(initialInput);
	let offset = 0;
	let ended = false;
	function supply(input: string | null) {
		bytes = input === null ? new Uint8Array(0) : encoder.encode(input);
		offset = 0;
		ended = input === null;
	}
	function ensureBytes() {
		while (offset === bytes.length && !ended) {
			supply(explicit ? null : readInput());
		}
		return offset < bytes.length;
	}
	function releaseConsumed() {
		if (offset === bytes.length) {
			bytes = new Uint8Array(0);
			offset = 0;
		}
	}
	return {
		async waitForInput(read: () => string | null | Promise<string | null>) {
			while (!explicit && !ended && offset === bytes.length) supply(await read());
		},
		readByte() {
			if (!ensureBytes()) return -1;
			const value = bytes[offset++];
			releaseConsumed();
			return value;
		},
		readChunk(): Int8Array | null {
			if (!ensureBytes()) return null;
			const count = Math.min(maxChunkBytes, bytes.length - offset);
			const chunk = new Int8Array(bytes.buffer, bytes.byteOffset + offset, count);
			offset += count;
			releaseConsumed();
			return chunk;
		},
		dispose() {
			bytes = new Uint8Array(0);
			offset = 0;
			ended = true;
		}
	};
}
