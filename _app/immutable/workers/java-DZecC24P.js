const e=Object.freeze({"compiler.wasm-runtime.js":Object.freeze({bytes:17358,sha256:`f93b235747aa178cff6f28101b507d4956ea740c36a5987f642c1e457e8d6b8e`}),"compiler.wasm":Object.freeze({bytes:4758621,sha256:`c4591010aa649660abe547728076ba395dbc97f47d67527fd2dc99f85b510dbf`}),"compiler.wasm-deobfuscator.wasm":Object.freeze({bytes:48583,sha256:`6462127c5e078700d08f06956545750b7db7f6055bb4a92bf4bf60925b413aa4`}),"compile-classlib-teavm.bin":Object.freeze({bytes:211725,sha256:`b7724b0d1e730f7cade5fa06e64a291bc8c530199ef1a2b1f2fb8f932ff0757b`}),"runtime-classlib-teavm.bin":Object.freeze({bytes:2415541,sha256:`d0d9ecb456ae91efbbe6888430010e9c0da93497a8c47c2c92dfb498f140c761`})}),t=globalThis.fetch?.bind(globalThis),n=e[`compiler.wasm`];async function r(e,t,n,r){if(!Number.isSafeInteger(n)||n<1||t.bytes>n||!Number.isSafeInteger(t.bytes)||t.bytes<1||!/^[a-f0-9]{64}$/.test(t.sha256))throw e.body?.cancel().catch(()=>{}),Error(`Java compiler exceeds its asset limit or has an invalid receipt`);if(!e.ok||!e.body||!globalThis.crypto?.subtle)throw e.body?.cancel().catch(()=>{}),Error(`Java compiler streaming requires a successful body and Web Crypto`);let i=e.body.getReader(),a=new Uint8Array(t.bytes),o=0,s=!1,c=()=>{s||(s=!0,i.releaseLock())},l=async e=>{if(!s)try{await i.cancel(e)}finally{c()}},u=new ReadableStream({async pull(e){try{let{done:n,value:s}=await i.read();if(n){if(o!==t.bytes)throw Error(`Java compiler length mismatch`);let n=await crypto.subtle.digest(`SHA-256`,a);if(Array.from(new Uint8Array(n),e=>e.toString(16).padStart(2,`0`)).join(``)!==t.sha256)throw Error(`Java compiler SHA-256 mismatch`);c(),e.close();return}if(o+s.byteLength>t.bytes)throw Error(`Java compiler exceeds its receipt byte limit`);a.set(s,o),o+=s.byteLength,e.enqueue(Uint8Array.from(s)),r?.(o,t.bytes)}catch(t){e.error(t),await l(t).catch(()=>{})}},cancel:l});try{return await WebAssembly.compileStreaming(new Response(u,{headers:{"Content-Type":`application/wasm`}}),{builtins:[`js-string`]})}catch(e){throw await l(e).catch(()=>{}),e}}async function i(e,i){if(typeof WebAssembly.compileStreaming!=`function`||!globalThis.crypto?.subtle||!t)return;let a=new URL(`compiler.wasm`,e);if(![`http:`,`https:`].includes(a.protocol)||a.username||a.password||a.hash)throw Error(`Invalid Java compiler URL`);let o=await t(a.href,{credentials:`omit`,redirect:`error`,referrerPolicy:`no-referrer`});if(o.url&&new URL(o.url).href!==a.href)throw o.body?.cancel().catch(()=>{}),Error(`Java compiler response URL mismatch`);if(o.status===404){o.body?.cancel().catch(()=>{});return}return await r(o,n,i,(e,t)=>{globalThis.postMessage?.({assetProgress:{asset:`compiler.wasm`,loaded:e,total:t}})})}function a(e){let t=`async function C(e,t){if(typeof e!=="string"){return await WebAssembly.compile(e,{builtins:["js-string"]})}`;if(e.split(t).length!==2)throw Error(`Unsupported TeaVM loader for compiled-module input`);return e.replace(t,t.replace(`{if(`,`{if(e instanceof WebAssembly.Module)return e;if(`))}function o(e,t={}){let n=t.maxChars??16384,r=t.maxDelayMs??16,i=t.now??(()=>performance.now());if(!Number.isSafeInteger(n)||n<2||!Number.isFinite(r)||r<0)throw RangeError(`Invalid worker output batch limits`);let a=``,o=!1,s=i(),c,l=!1;function u(t=!1){c!==void 0&&clearTimeout(c),c=void 0;let n=a.charCodeAt(a.length-1),r=t&&n>=55296&&n<=56319?a.length-1:a.length;if(!r)return;let l=a.slice(0,r);a=a.slice(r),o=!0,s=i(),e(l)}return{write(e){if(l)return;let t=typeof e==`string`?e:String.fromCharCode(e);for(let e=0;e<t.length;){let r=Math.min(t.length,e+n-a.length);a+=t.slice(e,r),e=r,a.length===n&&u(!0)}a&&(!o||i()-s>=r?u(!0):c===void 0&&(c=setTimeout(()=>u(!0),r)))},flush:()=>u(),flushIfDue(){a&&i()-s>=r&&u(!0)},close(){u(),l=!0}}}const s=`WasmIdleStdin`,c=`// wasm-idle Scanner compatibility shim`,l=`${c}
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
}`;function u(e,t){let n=`

`+l+`
`;if(!e.endsWith(n))return e;let r=e.match(/^\s*package\s+([A-Za-z_][\w.]*)\s*;/m)?.[1]??``;return t.has(r)?e.slice(0,-n.length)+`
`:(t.add(r),e)}const d=(e,t,n,r=s)=>{let i=e.includes(`System.in`),a=/\bScanner\b/.test(e)&&!e.includes(c)&&!/\b(?:class|interface|enum|record)\s+Scanner\b/.test(e)&&!/^[ \t]*import[ \t]+(?!java\.util\.Scanner\b)(?!static\b)[\w.]+\.Scanner[ \t]*;[ \t]*$/m.test(e);if(!i)return a?{usesStdin:!1,stdinCacheKey:``,transformedCode:`${e.replace(/^[ \t]*import[ \t]+java\.util\.Scanner[ \t]*;[ \t]*$/gm,e=>e.replace(/[^\r\n]/g,` `)).replaceAll(/\bjava\.util\.Scanner\b/g,`Scanner`).trimEnd()}\n\n${l}\n`,helperSourcePath:null,helperSource:null}:{usesStdin:!1,stdinCacheKey:``,transformedCode:e,helperSourcePath:null,helperSource:null};let o=e.match(/^\s*package\s+([A-Za-z_][\w.]*)\s*;/m)?.[1]||``,u=o?`${o.replaceAll(`.`,`/`)}/${s}.java`:`${s}.java`,d=e.replaceAll(`System.in`,`${r}.open()`);a&&(d=d.replace(/^[ \t]*import[ \t]+java\.util\.Scanner[ \t]*;[ \t]*$/gm,e=>e.replace(/[^\r\n]/g,` `)).replaceAll(/\bjava\.util\.Scanner\b/g,`Scanner`),d=`${d.trimEnd()}\n\n${l}\n`);let f=[...new TextEncoder().encode(t)].map(e=>e>127?e-256:e).join(`, `);return{usesStdin:!0,stdinCacheKey:JSON.stringify([n,t]),transformedCode:d,helperSourcePath:u,helperSource:`${o?`package ${o};\n\n`:``}import java.io.InputStream;
import org.teavm.jso.JSObject;
import org.teavm.jso.browser.Window;
import org.teavm.jso.core.JSFunction;
import org.teavm.jso.core.JSMapLike;

final class ${s} extends InputStream {
    private static final byte[] INITIAL_DATA = new byte[] { ${f} };
    private static final boolean HAS_EXPLICIT_INPUT = ${n?`true`:`false`};
    private static final ${s} INSTANCE = new ${s}();
    private int position = 0;

    private ${s}() {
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
`}};function f(e,t=!1,n){let r=d(e,``,!1,n?`${n}.WasmIdleStdin`:void 0);if(!r.usesStdin||!r.helperSourcePath)return r;let i=r.helperSourcePath.split(`/`),a=i.pop().replace(/\.java$/,``),o=n??i.join(`.`);return{...r,helperSourcePath:n?n+`/`+a+`.java`:r.helperSourcePath,stdinCacheKey:t?`host-chunks-v3-jspi`:`host-chunks-v2-jso`,helperSource:`${o?`package ${o};\n\n`:``}import java.io.InputStream;
import org.teavm.jso.JSObject;
import org.teavm.jso.browser.Window;
import org.teavm.jso.core.JSFunction;
import org.teavm.jso.core.JSMapLike;
import org.teavm.jso.core.JSObjects;
import org.teavm.jso.typedarrays.Int8Array;

${n?`public `:``}final class ${a} extends InputStream {
    private static final ${a} INSTANCE = new ${a}();
    private byte[] chunk = new byte[0];
    private int position = 0;
    private boolean ended = false;

    private ${a}() {}

    ${n?`public `:``}static InputStream open() {
        return INSTANCE;
    }

    // Use classlib overlay methods: the pinned source compiler cannot compile @JSBody.
    // A host call obtains a block; copying its bytes keeps Java array ownership explicit.
    ${t?`@org.teavm.interop.Import(module="wasm_idle", name="waitStdin") private static native void waitStdin();`:``}
    private static byte[] readFromHost() {
        ${t?`waitStdin();`:``}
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
`}}function p(e,t,n,r=4096){if(!Number.isSafeInteger(r)||r<1)throw RangeError(`Java stdin chunk size must be a positive safe integer`);let i=new TextEncoder,a=i.encode(e),o=0,s=!1;function c(e){a=e===null?/* @__PURE__ */ new Uint8Array:i.encode(e),o=0,s=e===null}function l(){for(;o===a.length&&!s;)c(t?null:n());return o<a.length}function u(){o===a.length&&(a=/* @__PURE__ */ new Uint8Array,o=0)}return{async waitForInput(e){for(;!t&&!s&&o===a.length;)c(await e())},readByte(){if(!l())return-1;let e=a[o++];return u(),e},readChunk(){if(!l())return null;let e=Math.min(r,a.length-o),t=new Int8Array(a.buffer,a.byteOffset+o,e);return o+=e,u(),t},dispose(){a=/* @__PURE__ */ new Uint8Array,o=0,s=!0}}}function m(e,t){let n=e.match(/^\s*package\s+([A-Za-z_][\w.]*)\s*;/m),r=(e.match(/^\s*public\s+(?:final\s+|abstract\s+)?(?:class|record|enum|interface)\s+([A-Za-z_]\w*)\b/m)||e.match(/^\s*(?:final\s+|abstract\s+)?(?:class|record|enum|interface)\s+([A-Za-z_]\w*)\b/m))?.[1];if(!r){let e=t||`Main.java`;return{sourcePath:e,mainClass:(e.split(`/`).pop()||e).replace(/\.java$/,``)}}let i=n?.[1]||``;return{sourcePath:i?`${i.replaceAll(`.`,`/`)}/${r}.java`:`${r}.java`,mainClass:i?`${i}.${r}`:r}}function h(e,t,n,r=`static-args`){let i=e.slice(0,Math.max(0,e.lastIndexOf(`.`))),a=i?`${i.replaceAll(`.`,`/`)}/`:``,o=e.slice(e.lastIndexOf(`.`)+1),s=i?`package ${i};\n\n`:``,c=`WasmIdleJavaEntryPoint`;for(;n.some(e=>e===`${a}${c}.class`||e.startsWith(`${a}${c}$`));)c+=`_`;let l=`WasmIdleJavaExceptionBridge`;for(;n.some(e=>e===`${a}${l}.class`||e.startsWith(`${a}${l}$`));)l+=`_`;let u=t.map(e=>e.replace(/\\u+([0-9a-f]{4})/gi,(e,t)=>String.fromCharCode(parseInt(t,16)))),d=`wasmIdleFormatJavaException`;for(;u.some(e=>e.includes(d));)d+=`_`;let f=o===`args`?`args_`:`args`,p={"static-args":`${o}::main`,"instance-args":`${f} -> new ${o}().main(${f})`,"static-noargs":`${f} -> ${o}.main()`,"instance-noargs":`${f} -> new ${o}().main()`}[r];return{mainClass:i?`${i}.${l}`:l,sourceFileName:`${c}.java`,formatterSourceFileName:`${l}.java`,formatExport:d,source:`${s}final class ${c} {
    static ${l}.Program program() {
        return ${p};
    }
}
`,formatterSource:`${s}import java.lang.String;
import java.lang.Throwable;
import java.io.StringWriter;
import java.io.PrintWriter;
import java.io.PrintStream;
import org.teavm.jso.JSExport;
import org.teavm.jso.JSObject;
import org.teavm.jso.JSExceptions;
import org.teavm.jso.browser.Window;
import org.teavm.jso.core.JSFunction;
import org.teavm.jso.core.JSMapLike;
import org.teavm.jso.core.JSObjects;

final class ${l} {
    interface Program {
        void run(String[] args) throws Throwable;
    }

    public static void main(String[] args) throws Throwable {
        PrintStream out = System.out;
        PrintStream err = System.err;
        System.setOut(new Output(out));
        System.setErr(new Output(err));
        try {
            ${c}.program().run(args);
        } finally {
            System.out.flush();
            System.err.flush();
        }
    }

    // A real PrintStream keeps Java formatting/encoding semantics. Only an
    // explicit flush crosses the host batch boundary; println is not auto-flushed.
    private static final class Output extends PrintStream {
        Output(PrintStream delegate) { super(delegate, false); }

        @Override
        public void flush() {
            super.flush();
            Window current = Window.current();
            if (current == null || !JSObjects.hasProperty(current, "wasmIdleJavaOutput")) return;
            JSMapLike<JSObject> globals = current.cast();
            JSObject output = globals.get("wasmIdleJavaOutput");
            if (output == null) return;
            JSMapLike<JSObject> bridge = output.cast();
            JSFunction flush = bridge.get("flush").cast();
            flush.call(output);
        }
    }

    @JSExport
    public static String ${d}(JSObject error) {
        Throwable exception = JSExceptions.getJavaException(error);
        if (exception == null) return null;
        StringWriter text = new StringWriter();
        exception.printStackTrace(new PrintWriter(text));
        return text.toString();
    }
}
`}}var g;(function(e){e[e.AALOAD=50]=`AALOAD`,e[e.AASTORE=83]=`AASTORE`,e[e.ACONST_NULL=1]=`ACONST_NULL`,e[e.ALOAD=25]=`ALOAD`,e[e.ALOAD_0=42]=`ALOAD_0`,e[e.ALOAD_1=43]=`ALOAD_1`,e[e.ALOAD_2=44]=`ALOAD_2`,e[e.ALOAD_3=45]=`ALOAD_3`,e[e.ANEWARRAY=189]=`ANEWARRAY`,e[e.ARETURN=176]=`ARETURN`,e[e.ARRAYLENGTH=190]=`ARRAYLENGTH`,e[e.ASTORE=58]=`ASTORE`,e[e.ASTORE_0=75]=`ASTORE_0`,e[e.ASTORE_1=76]=`ASTORE_1`,e[e.ASTORE_2=77]=`ASTORE_2`,e[e.ASTORE_3=78]=`ASTORE_3`,e[e.ATHROW=191]=`ATHROW`,e[e.BALOAD=51]=`BALOAD`,e[e.BASTORE=84]=`BASTORE`,e[e.BIPUSH=16]=`BIPUSH`,e[e.CALOAD=52]=`CALOAD`,e[e.CASTORE=85]=`CASTORE`,e[e.CHECKCAST=192]=`CHECKCAST`,e[e.D2F=144]=`D2F`,e[e.D2I=142]=`D2I`,e[e.D2L=143]=`D2L`,e[e.DADD=99]=`DADD`,e[e.DALOAD=49]=`DALOAD`,e[e.DASTORE=82]=`DASTORE`,e[e.DCMPG=152]=`DCMPG`,e[e.DCMPL=151]=`DCMPL`,e[e.DCONST_0=14]=`DCONST_0`,e[e.DCONST_1=15]=`DCONST_1`,e[e.DDIV=111]=`DDIV`,e[e.DLOAD=24]=`DLOAD`,e[e.DLOAD_0=38]=`DLOAD_0`,e[e.DLOAD_1=39]=`DLOAD_1`,e[e.DLOAD_2=40]=`DLOAD_2`,e[e.DLOAD_3=41]=`DLOAD_3`,e[e.DMUL=107]=`DMUL`,e[e.DNEG=119]=`DNEG`,e[e.DREM=115]=`DREM`,e[e.DRETURN=175]=`DRETURN`,e[e.DSTORE=57]=`DSTORE`,e[e.DSTORE_0=71]=`DSTORE_0`,e[e.DSTORE_1=72]=`DSTORE_1`,e[e.DSTORE_2=73]=`DSTORE_2`,e[e.DSTORE_3=74]=`DSTORE_3`,e[e.DSUB=103]=`DSUB`,e[e.DUP=89]=`DUP`,e[e.DUP_X1=90]=`DUP_X1`,e[e.DUP_X2=91]=`DUP_X2`,e[e.DUP2=92]=`DUP2`,e[e.DUP2_X1=93]=`DUP2_X1`,e[e.DUP2_X2=94]=`DUP2_X2`,e[e.F2D=141]=`F2D`,e[e.F2I=139]=`F2I`,e[e.F2L=140]=`F2L`,e[e.FADD=98]=`FADD`,e[e.FALOAD=48]=`FALOAD`,e[e.FASTORE=81]=`FASTORE`,e[e.FCMPG=150]=`FCMPG`,e[e.FCMPL=149]=`FCMPL`,e[e.FCONST_0=11]=`FCONST_0`,e[e.FCONST_1=12]=`FCONST_1`,e[e.FCONST_2=13]=`FCONST_2`,e[e.FDIV=110]=`FDIV`,e[e.FLOAD=23]=`FLOAD`,e[e.FLOAD_0=34]=`FLOAD_0`,e[e.FLOAD_1=35]=`FLOAD_1`,e[e.FLOAD_2=36]=`FLOAD_2`,e[e.FLOAD_3=37]=`FLOAD_3`,e[e.FMUL=106]=`FMUL`,e[e.FNEG=118]=`FNEG`,e[e.FREM=114]=`FREM`,e[e.FRETURN=174]=`FRETURN`,e[e.FSTORE=56]=`FSTORE`,e[e.FSTORE_0=67]=`FSTORE_0`,e[e.FSTORE_1=68]=`FSTORE_1`,e[e.FSTORE_2=69]=`FSTORE_2`,e[e.FSTORE_3=70]=`FSTORE_3`,e[e.FSUB=102]=`FSUB`,e[e.GETFIELD=180]=`GETFIELD`,e[e.GETSTATIC=178]=`GETSTATIC`,e[e.GOTO=167]=`GOTO`,e[e.GOTO_W=200]=`GOTO_W`,e[e.I2B=145]=`I2B`,e[e.I2C=146]=`I2C`,e[e.I2D=135]=`I2D`,e[e.I2F=134]=`I2F`,e[e.I2L=133]=`I2L`,e[e.I2S=147]=`I2S`,e[e.IADD=96]=`IADD`,e[e.IALOAD=46]=`IALOAD`,e[e.IAND=126]=`IAND`,e[e.IASTORE=79]=`IASTORE`,e[e.ICONST_M1=2]=`ICONST_M1`,e[e.ICONST_0=3]=`ICONST_0`,e[e.ICONST_1=4]=`ICONST_1`,e[e.ICONST_2=5]=`ICONST_2`,e[e.ICONST_3=6]=`ICONST_3`,e[e.ICONST_4=7]=`ICONST_4`,e[e.ICONST_5=8]=`ICONST_5`,e[e.IDIV=108]=`IDIV`,e[e.IF_ACMPEQ=165]=`IF_ACMPEQ`,e[e.IF_ACMPNE=166]=`IF_ACMPNE`,e[e.IF_ICMPEQ=159]=`IF_ICMPEQ`,e[e.IF_ICMPNE=160]=`IF_ICMPNE`,e[e.IF_ICMPLT=161]=`IF_ICMPLT`,e[e.IF_ICMPGE=162]=`IF_ICMPGE`,e[e.IF_ICMPGT=163]=`IF_ICMPGT`,e[e.IF_ICMPLE=164]=`IF_ICMPLE`,e[e.IFEQ=153]=`IFEQ`,e[e.IFNE=154]=`IFNE`,e[e.IFLT=155]=`IFLT`,e[e.IFGE=156]=`IFGE`,e[e.IFGT=157]=`IFGT`,e[e.IFLE=158]=`IFLE`,e[e.IFNONNULL=199]=`IFNONNULL`,e[e.IFNULL=198]=`IFNULL`,e[e.IINC=132]=`IINC`,e[e.ILOAD=21]=`ILOAD`,e[e.ILOAD_0=26]=`ILOAD_0`,e[e.ILOAD_1=27]=`ILOAD_1`,e[e.ILOAD_2=28]=`ILOAD_2`,e[e.ILOAD_3=29]=`ILOAD_3`,e[e.IMUL=104]=`IMUL`,e[e.INEG=116]=`INEG`,e[e.INSTANCEOF=193]=`INSTANCEOF`,e[e.INVOKEDYNAMIC=186]=`INVOKEDYNAMIC`,e[e.INVOKEINTERFACE=185]=`INVOKEINTERFACE`,e[e.INVOKESPECIAL=183]=`INVOKESPECIAL`,e[e.INVOKESTATIC=184]=`INVOKESTATIC`,e[e.INVOKEVIRTUAL=182]=`INVOKEVIRTUAL`,e[e.IOR=128]=`IOR`,e[e.IREM=112]=`IREM`,e[e.IRETURN=172]=`IRETURN`,e[e.ISHL=120]=`ISHL`,e[e.ISHR=122]=`ISHR`,e[e.ISTORE=54]=`ISTORE`,e[e.ISTORE_0=59]=`ISTORE_0`,e[e.ISTORE_1=60]=`ISTORE_1`,e[e.ISTORE_2=61]=`ISTORE_2`,e[e.ISTORE_3=62]=`ISTORE_3`,e[e.ISUB=100]=`ISUB`,e[e.IUSHR=124]=`IUSHR`,e[e.IXOR=130]=`IXOR`,e[e.JSR=168]=`JSR`,e[e.JSR_W=201]=`JSR_W`,e[e.L2D=138]=`L2D`,e[e.L2F=137]=`L2F`,e[e.L2I=136]=`L2I`,e[e.LADD=97]=`LADD`,e[e.LALOAD=47]=`LALOAD`,e[e.LAND=127]=`LAND`,e[e.LASTORE=80]=`LASTORE`,e[e.LCMP=148]=`LCMP`,e[e.LCONST_0=9]=`LCONST_0`,e[e.LCONST_1=10]=`LCONST_1`,e[e.LDC=18]=`LDC`,e[e.LDC_W=19]=`LDC_W`,e[e.LDC2_W=20]=`LDC2_W`,e[e.LDIV=109]=`LDIV`,e[e.LLOAD=22]=`LLOAD`,e[e.LLOAD_0=30]=`LLOAD_0`,e[e.LLOAD_1=31]=`LLOAD_1`,e[e.LLOAD_2=32]=`LLOAD_2`,e[e.LLOAD_3=33]=`LLOAD_3`,e[e.LMUL=105]=`LMUL`,e[e.LNEG=117]=`LNEG`,e[e.LOOKUPSWITCH=171]=`LOOKUPSWITCH`,e[e.LOR=129]=`LOR`,e[e.LREM=113]=`LREM`,e[e.LRETURN=173]=`LRETURN`,e[e.LSHL=121]=`LSHL`,e[e.LSHR=123]=`LSHR`,e[e.LSTORE=55]=`LSTORE`,e[e.LSTORE_0=63]=`LSTORE_0`,e[e.LSTORE_1=64]=`LSTORE_1`,e[e.LSTORE_2=65]=`LSTORE_2`,e[e.LSTORE_3=66]=`LSTORE_3`,e[e.LSUB=101]=`LSUB`,e[e.LUSHR=125]=`LUSHR`,e[e.LXOR=131]=`LXOR`,e[e.MONITORENTER=194]=`MONITORENTER`,e[e.MONITOREXIT=195]=`MONITOREXIT`,e[e.MULTIANEWARRAY=197]=`MULTIANEWARRAY`,e[e.NEW=187]=`NEW`,e[e.NEWARRAY=188]=`NEWARRAY`,e[e.NOP=0]=`NOP`,e[e.POP=87]=`POP`,e[e.POP2=88]=`POP2`,e[e.PUTFIELD=181]=`PUTFIELD`,e[e.PUTSTATIC=179]=`PUTSTATIC`,e[e.RET=169]=`RET`,e[e.RETURN=177]=`RETURN`,e[e.SALOAD=53]=`SALOAD`,e[e.SASTORE=86]=`SASTORE`,e[e.SIPUSH=17]=`SIPUSH`,e[e.SWAP=95]=`SWAP`,e[e.TABLESWITCH=170]=`TABLESWITCH`,e[e.WIDE=196]=`WIDE`})(g||={});var _;(function(e){e[e.PUBLIC=1]=`PUBLIC`,e[e.PRIVATE=2]=`PRIVATE`,e[e.PROTECTED=4]=`PROTECTED`,e[e.STATIC=8]=`STATIC`,e[e.FINAL=16]=`FINAL`,e[e.OPEN=32]=`OPEN`,e[e.TRANSITIVE=32]=`TRANSITIVE`,e[e.SUPER=32]=`SUPER`,e[e.SYNCHRONIZED=32]=`SYNCHRONIZED`,e[e.STATIC_PHASE=64]=`STATIC_PHASE`,e[e.VOLATILE=64]=`VOLATILE`,e[e.BRIDGE=64]=`BRIDGE`,e[e.TRANSIENT=128]=`TRANSIENT`,e[e.VARARGS=128]=`VARARGS`,e[e.NATIVE=256]=`NATIVE`,e[e.INTERFACE=512]=`INTERFACE`,e[e.ABSTRACT=1024]=`ABSTRACT`,e[e.STRICT=2048]=`STRICT`,e[e.SYNTHETIC=4096]=`SYNTHETIC`,e[e.ANNOTATION=8192]=`ANNOTATION`,e[e.ENUM=16384]=`ENUM`,e[e.MANDATED=32768]=`MANDATED`,e[e.MODULE=32768]=`MODULE`})(_||={});var v;(function(e){e.CONSTANT_VALUE=`ConstantValue`,e.CODE=`Code`,e.STACK_MAP_TABLE=`StackMapTable`,e.EXCEPTIONS=`Exceptions`,e.INNER_CLASSES=`InnerClasses`,e.ENCLOSING_METHOD=`EnclosingMethod`,e.SYNTHETIC=`Synthetic`,e.SIGNATURE=`Signature`,e.SOURCE_FILE=`SourceFile`,e.SOURCE_DEBUG_EXTENSION=`SourceDebugExtension`,e.LINE_NUMBER_TABLE=`LineNumberTable`,e.LOCAL_VARIABLE_TABLE=`LocalVariableTable`,e.LOCAL_VARIABLE_TYPE_TABLE=`LocalVariableTypeTable`,e.DEPRECATED=`Deprecated`,e.RUNTIME_VISIBLE_ANNOTATIONS=`RuntimeVisibleAnnotations`,e.RUNTIME_INVISIBLE_ANNOTATIONS=`RuntimeInvisibleAnnotations`,e.RUNTIME_VISIBLE_PARAMETER_ANNOTATIONS=`RuntimeVisibleParameterAnnotations`,e.RUNTIME_INVISIBLE_PARAMETER_ANNOTATIONS=`RuntimeInvisibleParameterAnnotations`,e.RUNTIME_VISIBLE_TYPE_ANNOTATIONS=`RuntimeVisibleTypeAnnotations`,e.RUNTIME_INVISIBLE_TYPE_ANNOTATIONS=`RuntimeInvisibleTypeAnnotations`,e.ANNOTATION_DEFAULT=`AnnotationDefault`,e.BOOTSTRAP_METHODS=`BootstrapMethods`,e.METHOD_PARAMETERS=`MethodParameters`,e.MODULE=`Module`,e.MODULE_PACKAGES=`ModulePackages`,e.MODULE_MAIN_CLASS=`ModuleMainClass`,e.NEST_HOST=`NestHost`,e.NEST_MEMBERS=`NestMembers`,e.RECORD=`Record`,e.PERMITTED_SUBCLASSES=`PermittedSubclasses`})(v||={});var y;(function(e){e[e.UTF8=1]=`UTF8`,e[e.INTEGER=3]=`INTEGER`,e[e.FLOAT=4]=`FLOAT`,e[e.LONG=5]=`LONG`,e[e.DOUBLE=6]=`DOUBLE`,e[e.CLASS=7]=`CLASS`,e[e.STRING=8]=`STRING`,e[e.FIELDREF=9]=`FIELDREF`,e[e.METHODREF=10]=`METHODREF`,e[e.INTERFACE_METHODREF=11]=`INTERFACE_METHODREF`,e[e.NAME_AND_TYPE=12]=`NAME_AND_TYPE`,e[e.METHOD_HANDLE=15]=`METHOD_HANDLE`,e[e.METHOD_TYPE=16]=`METHOD_TYPE`,e[e.DYNAMIC=17]=`DYNAMIC`,e[e.INVOKE_DYNAMIC=18]=`INVOKE_DYNAMIC`,e[e.MODULE=19]=`MODULE`,e[e.PACKAGE=20]=`PACKAGE`})(y||={});var b;(function(e){e[e.GET_FIELD=1]=`GET_FIELD`,e[e.GET_STATIC=2]=`GET_STATIC`,e[e.PUT_FIELD=3]=`PUT_FIELD`,e[e.PUT_STATIC=4]=`PUT_STATIC`,e[e.INVOKE_VIRTUAL=5]=`INVOKE_VIRTUAL`,e[e.INVOKE_STATIC=6]=`INVOKE_STATIC`,e[e.INVOKE_SPECIAL=7]=`INVOKE_SPECIAL`,e[e.NEW_INVOKE_SPECIAL=8]=`NEW_INVOKE_SPECIAL`,e[e.INVOKE_INTERFACE=9]=`INVOKE_INTERFACE`})(b||={});var x;(function(e){e[e.BOOLEAN=4]=`BOOLEAN`,e[e.CHAR=5]=`CHAR`,e[e.FLOAT=6]=`FLOAT`,e[e.DOUBLE=7]=`DOUBLE`,e[e.BYTE=8]=`BYTE`,e[e.SHORT=9]=`SHORT`,e[e.INT=10]=`INT`,e[e.LONG=11]=`LONG`})(x||={});var S;(function(e){e.BYTE=`B`,e.CHAR=`C`,e.DOUBLE=`D`,e.FLOAT=`F`,e.INT=`I`,e.LONG=`J`,e.SHORT=`S`,e.BOOLEAN=`Z`,e.STRING=`s`,e.ENUM=`e`,e.CLASS=`c`,e.ANNOTATION=`@`,e.ARRAY=`[`})(S||={});const C=e=>new Uint8Array(e.buffer,e.byteOffset,e.byteLength),w=(e,t)=>{if(t<=0)return;let n=e.offset+t;if(n>e.view.buffer.byteLength){let t=new ArrayBuffer(n+32);new Uint8Array(t,0,e.view.byteLength).set(C(e.view)),e.view=new DataView(t,0,n)}else e.view=new DataView(e.view.buffer,e.view.byteOffset,n)},T=(e,t=!1)=>({view:new DataView(e.buffer,e.byteOffset,e.byteLength),offset:0,littleEndian:t,get arrayView(){return C(this.view)},get(e,t=!1){if(this.offset+e>this.view.byteLength)throw Error(`Wanted ${e} byte(s), ${this.view.byteLength-this.offset} remaining`);let n=this.view.byteOffset+this.offset,r=t?new Uint8Array(this.view.buffer.slice(n,n+e)):new Uint8Array(this.view.buffer,n,e);return this.offset+=e,r},getBigInt64(){let e=this.view.getBigInt64(this.offset,this.littleEndian);return this.offset+=8,e},getBigUint64(){let e=this.view.getBigUint64(this.offset,this.littleEndian);return this.offset+=8,e},getFloat32(){let e=this.view.getFloat32(this.offset,this.littleEndian);return this.offset+=4,e},getFloat64(){let e=this.view.getFloat64(this.offset,this.littleEndian);return this.offset+=8,e},getInt16(){let e=this.view.getInt16(this.offset,this.littleEndian);return this.offset+=2,e},getInt32(){let e=this.view.getInt32(this.offset,this.littleEndian);return this.offset+=4,e},getInt8(){let e=this.view.getInt8(this.offset);return this.offset+=1,e},getUint16(){let e=this.view.getUint16(this.offset,this.littleEndian);return this.offset+=2,e},getUint32(){let e=this.view.getUint32(this.offset,this.littleEndian);return this.offset+=4,e},getUint8(){let e=this.view.getUint8(this.offset);return this.offset+=1,e},set(e){w(this,e.length),new Uint8Array(this.view.buffer,this.view.byteOffset+this.offset,e.length).set(e),this.offset+=e.length},setBigInt64(e){w(this,8),this.view.setBigInt64(this.offset,e,this.littleEndian),this.offset+=8},setBigUint64(e){w(this,8),this.view.setBigUint64(this.offset,e,this.littleEndian),this.offset+=8},setFloat32(e){w(this,4),this.view.setFloat32(this.offset,e,this.littleEndian),this.offset+=4},setFloat64(e){w(this,8),this.view.setFloat64(this.offset,e,this.littleEndian),this.offset+=8},setInt16(e){w(this,2),this.view.setInt16(this.offset,e,this.littleEndian),this.offset+=2},setInt32(e){w(this,4),this.view.setInt32(this.offset,e,this.littleEndian),this.offset+=4},setInt8(e){w(this,1),this.view.setInt8(this.offset,e),this.offset+=1},setUint16(e){w(this,2),this.view.setUint16(this.offset,e,this.littleEndian),this.offset+=2},setUint32(e){w(this,4),this.view.setUint32(this.offset,e,this.littleEndian),this.offset+=4},setUint8(e){w(this,1),this.view.setUint8(this.offset,e),this.offset+=1}});var E;(function(e){e[e.OBJECT=0]=`OBJECT`,e[e.PRIMITIVE=1]=`PRIMITIVE`,e[e.METHOD=2]=`METHOD`,e[e.ARRAY=3]=`ARRAY`,e[e.TYPE_VARIABLE=4]=`TYPE_VARIABLE`,e[e.TYPE_PARAMETER=5]=`TYPE_PARAMETER`,e[e.PARAMETERIZED=6]=`PARAMETERIZED`,e[e.WILDCARD=7]=`WILDCARD`,e[e.CLASS=8]=`CLASS`})(E||={});const D={VOID:{kind:E.PRIMITIVE,get value(){return`V`},get name(){return`void`}},BOOLEAN:{kind:E.PRIMITIVE,get value(){return`Z`},get name(){return`boolean`}},BYTE:{kind:E.PRIMITIVE,get value(){return`B`},get name(){return`byte`}},CHAR:{kind:E.PRIMITIVE,get value(){return`C`},get name(){return`char`}},SHORT:{kind:E.PRIMITIVE,get value(){return`S`},get name(){return`short`}},INT:{kind:E.PRIMITIVE,get value(){return`I`},get name(){return`int`}},LONG:{kind:E.PRIMITIVE,get value(){return`J`},get name(){return`long`}},FLOAT:{kind:E.PRIMITIVE,get value(){return`F`},get name(){return`float`}},DOUBLE:{kind:E.PRIMITIVE,get value(){return`D`},get name(){return`double`}}};var O;(function(e){e[e.UNBOUNDED=0]=`UNBOUNDED`,e[e.EXTENDS=1]=`EXTENDS`,e[e.SUPER=2]=`SUPER`})(O||={}),D.BYTE,D.CHAR,D.DOUBLE,D.FLOAT,D.INT,D.LONG,D.SHORT,D.BOOLEAN,D.VOID;const k=(e,t,n)=>{let r=t.getUint16();return{tag:e,value:r,valueEntry:n[r]}},A=(e,t)=>{let n=e.getUint16(),r=e.getUint16();return{tag:S.ENUM,typeName:n,constName:r,typeNameEntry:t[n],constNameEntry:t[r]}},j=(e,t)=>{let n=e.getUint16();return{tag:S.CLASS,classInfo:n,classInfoEntry:t[n]}},M=(e,t)=>{let n=P(e,t);return{tag:S.ANNOTATION,annotation:n}},N=(e,t)=>{let n=e.getUint16(),r=Array(n);for(let i=0;i<n;i++)r[i]=ee(e,t);return{tag:S.ARRAY,values:r}},ee=(e,t)=>{let n=String.fromCharCode(e.getUint8());switch(n){case S.BYTE:case S.CHAR:case S.DOUBLE:case S.FLOAT:case S.INT:case S.LONG:case S.SHORT:case S.BOOLEAN:case S.STRING:return k(n,e,t);case S.ENUM:return A(e,t);case S.CLASS:return j(e,t);case S.ANNOTATION:return M(e,t);case S.ARRAY:return N(e,t);default:throw Error(`Unknown element value tag ${n}`)}},P=(e,t)=>{let n=e.getUint16(),r=e.getUint16(),i=Array(r);for(let n=0;n<r;n++){let r=e.getUint16(),a=ee(e,t);i[n]={name:r,nameEntry:t[r],value:a}}return{type:n,typeEntry:t[n],values:i}},F=(e,t)=>{let n=T(e.data),r=n.getUint16(),i=Array(r);for(let e=0;e<r;e++)i[e]=P(n,t);return{...e,type:e.name.string,annotations:i}},te=(e,t)=>{let n=T(e.data),r=n.getUint8(),i=Array(r);for(let e=0;e<r;e++){let r=n.getUint16(),a=Array(r);for(let e=0;e<r;e++)a[e]=P(n,t);i[e]=a}return{...e,type:e.name.string,parameters:i}},ne=(e,t)=>{let n=T(e.data),r=ee(n,t);return{...e,type:v.ANNOTATION_DEFAULT,defaultValue:r}},I=(e,t)=>{let n=T(e.data),r=n.getUint16(),i=Array(r);for(let e=0;e<r;e++){let r=n.getUint16(),a=n.getUint16(),o=Array(a);for(let e=0;e<a;e++){let r=n.getUint16();o[e]={index:r,entry:t[r]}}i[e]={ref:r,refEntry:t[r],args:o}}return{...e,type:v.BOOTSTRAP_METHODS,methods:i}},re=e=>{let t=T(e.operands);return{...e,type:e.opcode===g.NEWARRAY?t.getUint8():t.getUint16(),dimensions:e.opcode===g.MULTIANEWARRAY?t.getUint8():1}},ie=e=>{let t=T(e.operands),n=e.opcode===g.GOTO_W||e.opcode===g.JSR_W;return{...e,wide:n,branchOffset:n?t.getInt32():t.getInt16()}},ae=e=>{let t=T(e.operands),n=e.operands.length>2;return{...e,wide:n,index:n?t.getUint16():t.getUint8(),const:n?t.getInt16():t.getInt8()}},oe=e=>{let t=T(e.operands),n={...e,ref:t.getUint16()};if(e.opcode===g.INVOKEINTERFACE){let e=n;e.count=t.getUint8()}return n},se=e=>{let t=T(e.operands),n=e.operands.length>1;return{...e,wide:n,index:n?t.getUint16():t.getUint8()}},ce=e=>{let t=T(e.operands),n=e.operands.length>1;return{...e,wide:n,index:n?t.getUint16():t.getUint8()}},le=e=>{let t=T(e.operands);return{...e,value:e.opcode===g.SIPUSH?t.getUint16():t.getUint8()}},L=e=>{let t=T(e.operands),n={...e,defaultOffset:t.getInt32()};if(e.opcode===g.TABLESWITCH){let e=n;e.lowCase=t.getInt32(),e.highCase=t.getInt32();let r=e.highCase-e.lowCase+1;n.jumpOffsets=Array(r);for(let e=0;e<r;e++)n.jumpOffsets[e]=t.getInt32()}else if(e.opcode===g.LOOKUPSWITCH){let e=n,r=t.getInt32();e.cases=Array(r),e.jumpOffsets=Array(r);for(let n=0;n<r;n++)e.cases[n]=t.getInt32(),e.jumpOffsets[n]=t.getInt32()}else throw Error(`Unrecognized switch opcode ${e.opcode}`);return n},ue=e=>{let t=T(e.operands);return{...e,index:t.getUint16()}},de=e=>{let t=T(e.operands),n={opcode:t.getUint8(),operands:t.arrayView.subarray(1),offset:e.offset+1,length:e.length-1,dirty:!1},r;switch(n.opcode){case g.ALOAD:case g.ASTORE:case g.DLOAD:case g.DSTORE:case g.FLOAD:case g.FSTORE:case g.ILOAD:case g.ISTORE:case g.LLOAD:case g.LSTORE:case g.RET:r=ce(n);break;case g.IINC:r=ae(n);break;default:throw Error(`Unrecognized wide opcode ${n.opcode}`)}return{...e,insn:r}},fe={[g.NOP]:0,[g.ACONST_NULL]:0,[g.ICONST_M1]:0,[g.ICONST_0]:0,[g.ICONST_1]:0,[g.ICONST_2]:0,[g.ICONST_3]:0,[g.ICONST_4]:0,[g.ICONST_5]:0,[g.LCONST_0]:0,[g.LCONST_1]:0,[g.FCONST_0]:0,[g.FCONST_1]:0,[g.FCONST_2]:0,[g.DCONST_0]:0,[g.DCONST_1]:0,[g.BIPUSH]:1,[g.SIPUSH]:2,[g.LDC]:1,[g.LDC_W]:2,[g.LDC2_W]:2,[g.ILOAD]:1,[g.LLOAD]:1,[g.FLOAD]:1,[g.DLOAD]:1,[g.ALOAD]:1,[g.ILOAD_0]:0,[g.ILOAD_1]:0,[g.ILOAD_2]:0,[g.ILOAD_3]:0,[g.LLOAD_0]:0,[g.LLOAD_1]:0,[g.LLOAD_2]:0,[g.LLOAD_3]:0,[g.FLOAD_0]:0,[g.FLOAD_1]:0,[g.FLOAD_2]:0,[g.FLOAD_3]:0,[g.DLOAD_0]:0,[g.DLOAD_1]:0,[g.DLOAD_2]:0,[g.DLOAD_3]:0,[g.ALOAD_0]:0,[g.ALOAD_1]:0,[g.ALOAD_2]:0,[g.ALOAD_3]:0,[g.IALOAD]:0,[g.LALOAD]:0,[g.FALOAD]:0,[g.DALOAD]:0,[g.AALOAD]:0,[g.BALOAD]:0,[g.CALOAD]:0,[g.SALOAD]:0,[g.ISTORE]:1,[g.LSTORE]:1,[g.FSTORE]:1,[g.DSTORE]:1,[g.ASTORE]:1,[g.ISTORE_0]:0,[g.ISTORE_1]:0,[g.ISTORE_2]:0,[g.ISTORE_3]:0,[g.LSTORE_0]:0,[g.LSTORE_1]:0,[g.LSTORE_2]:0,[g.LSTORE_3]:0,[g.FSTORE_0]:0,[g.FSTORE_1]:0,[g.FSTORE_2]:0,[g.FSTORE_3]:0,[g.DSTORE_0]:0,[g.DSTORE_1]:0,[g.DSTORE_2]:0,[g.DSTORE_3]:0,[g.ASTORE_0]:0,[g.ASTORE_1]:0,[g.ASTORE_2]:0,[g.ASTORE_3]:0,[g.IASTORE]:0,[g.LASTORE]:0,[g.FASTORE]:0,[g.DASTORE]:0,[g.AASTORE]:0,[g.BASTORE]:0,[g.CASTORE]:0,[g.SASTORE]:0,[g.POP]:0,[g.POP2]:0,[g.DUP]:0,[g.DUP_X1]:0,[g.DUP_X2]:0,[g.DUP2]:0,[g.DUP2_X1]:0,[g.DUP2_X2]:0,[g.SWAP]:0,[g.IADD]:0,[g.LADD]:0,[g.FADD]:0,[g.DADD]:0,[g.ISUB]:0,[g.LSUB]:0,[g.FSUB]:0,[g.DSUB]:0,[g.IMUL]:0,[g.LMUL]:0,[g.FMUL]:0,[g.DMUL]:0,[g.IDIV]:0,[g.LDIV]:0,[g.FDIV]:0,[g.DDIV]:0,[g.IREM]:0,[g.LREM]:0,[g.FREM]:0,[g.DREM]:0,[g.INEG]:0,[g.LNEG]:0,[g.FNEG]:0,[g.DNEG]:0,[g.ISHL]:0,[g.LSHL]:0,[g.ISHR]:0,[g.LSHR]:0,[g.IUSHR]:0,[g.LUSHR]:0,[g.IAND]:0,[g.LAND]:0,[g.IOR]:0,[g.LOR]:0,[g.IXOR]:0,[g.LXOR]:0,[g.IINC]:2,[g.I2L]:0,[g.I2F]:0,[g.I2D]:0,[g.L2I]:0,[g.L2F]:0,[g.L2D]:0,[g.F2I]:0,[g.F2L]:0,[g.F2D]:0,[g.D2I]:0,[g.D2L]:0,[g.D2F]:0,[g.I2B]:0,[g.I2C]:0,[g.I2S]:0,[g.LCMP]:0,[g.FCMPL]:0,[g.FCMPG]:0,[g.DCMPL]:0,[g.DCMPG]:0,[g.IFEQ]:2,[g.IFNE]:2,[g.IFLT]:2,[g.IFGE]:2,[g.IFGT]:2,[g.IFLE]:2,[g.IF_ICMPEQ]:2,[g.IF_ICMPNE]:2,[g.IF_ICMPLT]:2,[g.IF_ICMPGE]:2,[g.IF_ICMPGT]:2,[g.IF_ICMPLE]:2,[g.IF_ACMPEQ]:2,[g.IF_ACMPNE]:2,[g.GOTO]:2,[g.JSR]:2,[g.RET]:1,[g.TABLESWITCH]:-1,[g.LOOKUPSWITCH]:-1,[g.IRETURN]:0,[g.LRETURN]:0,[g.FRETURN]:0,[g.DRETURN]:0,[g.ARETURN]:0,[g.RETURN]:0,[g.GETSTATIC]:2,[g.PUTSTATIC]:2,[g.GETFIELD]:2,[g.PUTFIELD]:2,[g.INVOKEVIRTUAL]:2,[g.INVOKESPECIAL]:2,[g.INVOKESTATIC]:2,[g.INVOKEINTERFACE]:4,[g.INVOKEDYNAMIC]:4,[g.NEW]:2,[g.NEWARRAY]:1,[g.ANEWARRAY]:2,[g.ARRAYLENGTH]:0,[g.ATHROW]:0,[g.CHECKCAST]:2,[g.INSTANCEOF]:2,[g.MONITORENTER]:0,[g.MONITOREXIT]:0,[g.WIDE]:-1,[g.MULTIANEWARRAY]:3,[g.IFNULL]:2,[g.IFNONNULL]:2,[g.GOTO_W]:4,[g.JSR_W]:4},pe=e=>{let t=[],n=0;for(;n<e.length;){let r=n,i=e[n++],a;switch(i){case g.LOOKUPSWITCH:case g.TABLESWITCH:if(n+=n%4?4-n%4:0,i===g.TABLESWITCH){let t=e[n+4]<<24|e[n+5]<<16|e[n+6]<<8|e[n+7];a=12+((e[n+8]<<24|e[n+9]<<16|e[n+10]<<8|e[n+11])-t+1)*4}else a=8+(e[n+4]<<24|e[n+5]<<16|e[n+6]<<8|e[n+7])*8;break;case g.WIDE:a=e[n]===g.IINC?5:3;break;default:let t=fe[i];if(t===void 0)throw Error(`Unrecognized opcode ${i} at position ${r}`);a=t}n+=a,t.push({opcode:i,operands:e.subarray(n-a,n),offset:r,length:n-r,dirty:!1})}for(let e=0;e<t.length;e++){let n=t[e];switch(n.opcode){case g.IFEQ:case g.IFNE:case g.IFLT:case g.IFGE:case g.IFGT:case g.IFLE:case g.IF_ICMPEQ:case g.IF_ICMPNE:case g.IF_ICMPLT:case g.IF_ICMPGE:case g.IF_ICMPGT:case g.IF_ICMPLE:case g.IF_ACMPEQ:case g.IF_ACMPNE:case g.GOTO:case g.GOTO_W:case g.JSR:case g.JSR_W:case g.IFNULL:case g.IFNONNULL:t[e]=ie(n);break;case g.TABLESWITCH:case g.LOOKUPSWITCH:t[e]=L(n);break;case g.ALOAD:case g.ASTORE:case g.DLOAD:case g.DSTORE:case g.FLOAD:case g.FSTORE:case g.ILOAD:case g.ISTORE:case g.LLOAD:case g.LSTORE:case g.RET:case g.GETFIELD:case g.GETSTATIC:case g.PUTFIELD:case g.PUTSTATIC:t[e]=ce(n);break;case g.IINC:t[e]=ae(n);break;case g.WIDE:t[e]=de(n);break;case g.INVOKEDYNAMIC:case g.INVOKEINTERFACE:case g.INVOKESPECIAL:case g.INVOKESTATIC:case g.INVOKEVIRTUAL:t[e]=oe(n);break;case g.LDC:case g.LDC_W:case g.LDC2_W:t[e]=se(n);break;case g.CHECKCAST:case g.INSTANCEOF:case g.NEW:t[e]=ue(n);break;case g.BIPUSH:case g.SIPUSH:t[e]=le(n);break;case g.ANEWARRAY:case g.NEWARRAY:case g.MULTIANEWARRAY:t[e]=re(n)}}return t},me=(e,t,n=0)=>{let r=T(e.data),i={...e,type:v.CODE,maxStack:r.getUint16(),maxLocals:r.getUint16()},a=r.getUint32();i.insns=pe(r.get(a));let o=r.getUint16();i.exceptionTable=Array(o);for(let e=0;e<o;e++)i.exceptionTable[e]={startPC:r.getUint16(),endPC:r.getUint16(),handlerPC:r.getUint16(),catchType:r.getUint16()};return i.attrs=Ie(r,t,n),i},he=(e,t)=>{let n=T(e.data).getUint16();return{...e,type:v.CONSTANT_VALUE,constIndex:n,constEntry:t[n]}},ge=(e,t)=>{let n=T(e.data),r=n.getUint16(),i=n.getUint16();return{...e,type:v.ENCLOSING_METHOD,classIndex:r,methodIndex:i,classEntry:t[r],methodEntry:t[i]}},_e=(e,t)=>{let n=T(e.data),r=n.getUint16(),i=Array(r);for(let e=0;e<r;e++){let r=n.getUint16();i[e]={index:r,entry:t[r]}}return{...e,type:v.EXCEPTIONS,entries:i}},ve=(e,t)=>{let n=T(e.data),r=n.getUint16(),i=Array(r);for(let e=0;e<r;e++){let r=n.getUint16(),a=n.getUint16(),o=n.getUint16();i[e]={innerIndex:r,innerEntry:t[r],outerIndex:a,outerEntry:t[a],innerNameIndex:o,innerNameEntry:t[o],innerAccess:n.getUint16()}}return{...e,type:v.INNER_CLASSES,classes:i}},ye=e=>{let t=T(e.data),n=t.getUint16(),r=Array(n);for(let e=0;e<n;e++)r[e]={startPC:t.getUint16(),lineNumber:t.getUint16()};return{...e,type:v.LINE_NUMBER_TABLE,entries:r}},be=(e,t)=>{let n=T(e.data),r=n.getUint16(),i=Array(r);for(let e=0;e<r;e++){let r={startPC:n.getUint16(),length:n.getUint16(),nameIndex:n.getUint16(),descriptorIndex:n.getUint16(),index:n.getUint16()};r.nameEntry=t[r.nameIndex],r.descriptorEntry=t[r.descriptorIndex],i[e]=r}return{...e,type:e.name.string,entries:i}},xe=(e,t)=>{let n=T(e.data),r=n.getUint8(),i=Array(r);for(let e=0;e<r;e++){let r=n.getUint16(),a=n.getUint16();i[e]={nameIndex:r,accessFlags:a,nameEntry:t[r]}}return{...e,type:v.METHOD_PARAMETERS,parameters:i}},Se=(e,t)=>{let n=e.getUint16(),r=Array(n);for(let i=0;i<n;i++){let n=e.getUint16();r[i]={index:n,entry:t[n]}}return r},Ce=(e,t)=>{let n=e.getUint16(),r=Array(n);for(let i=0;i<n;i++){let n=e.getUint16(),a=e.getUint16(),o=Se(e,t);r[i]={index:n,flags:a,to:o,entry:t[n]}}return r},we=(e,t)=>{let n=T(e.data),r=n.getUint16(),i=n.getUint16(),a=n.getUint16(),o=n.getUint16(),s=Array(o);for(let e=0;e<o;e++){let r=n.getUint16(),i=n.getUint16(),a=n.getUint16();s[e]={index:r,flags:i,versionIndex:a,entry:t[r],versionEntry:a>0?t[a]:void 0}}let c=Ce(n,t),l=Ce(n,t),u=Se(n,t),d=n.getUint16(),f=Array(d);for(let e=0;e<d;e++){let r=n.getUint16(),i=Se(n,t);f[e]={index:r,with:i,entry:t[r]}}return{...e,type:v.MODULE,moduleNameIndex:r,moduleFlags:i,moduleVersionIndex:a,moduleNameEntry:t[r],moduleVersionEntry:a>0?t[a]:void 0,requires:s,exports:c,opens:l,uses:u,provides:f}},Te=(e,t)=>{let n=T(e.data),r=n.getUint16(),i=Array(r);for(let e=0;e<r;e++){let r=n.getUint16();i[e]={index:r,entry:t[r]}}return{...e,type:v.MODULE_PACKAGES,packages:i}},Ee=(e,t)=>{let n=T(e.data).getUint16();return{...e,type:v.MODULE_MAIN_CLASS,mainClassIndex:n,mainClassEntry:t[n]}},De=(e,t)=>{let n=T(e.data).getUint16();return{...e,type:v.NEST_HOST,hostClass:n,hostClassEntry:t[n]}},Oe=(e,t)=>{let n=T(e.data),r=n.getUint16(),i=Array(r);for(let e=0;e<r;e++){let r=n.getUint16();i[e]={index:r,entry:t[r]}}return{...e,type:v.NEST_MEMBERS,classes:i}},ke=(e,t)=>{let n=T(e.data),r=n.getUint16(),i=Array(r);for(let e=0;e<r;e++){let r=n.getUint16();i[e]={index:r,entry:t[r]}}return{...e,type:v.PERMITTED_SUBCLASSES,classes:i}},Ae=(e,t,n=0)=>{let r=T(e.data),i=r.getUint16(),a=Array(i);for(let e=0;e<i;e++){let i=r.getUint16(),o=r.getUint16();a[e]={name:i,nameEntry:t[i],descriptor:o,descriptorEntry:t[o],attrs:Ie(r,t,n)}}return{...e,type:v.RECORD,components:a}},je=(e,t)=>{let n=T(e.data).getUint16();return{...e,type:v.SIGNATURE,signatureIndex:n,signatureEntry:t[n]}},Me=new TextDecoder(`utf-8`),Ne=e=>({...e,type:v.SOURCE_DEBUG_EXTENSION,debugExtension:Me.decode(e.data)});new TextEncoder;const Pe=(e,t)=>{let n=T(e.data).getUint16();return{...e,type:v.SOURCE_FILE,sourceFileIndex:n,sourceFileEntry:t[n]}},Fe=(e,t,n)=>{let r=e.getUint16(),i=t[r],a=e.get(e.getInt32(),!!(n&4)),o={dirty:!1,nameIndex:r,data:a,name:i};if(!(n&2))try{switch(i?.string){case v.CODE:o=me(o,t,n);break;case v.SOURCE_FILE:o=Pe(o,t);break;case v.SIGNATURE:o=je(o,t);break;case v.LOCAL_VARIABLE_TABLE:case v.LOCAL_VARIABLE_TYPE_TABLE:o=be(o,t);break;case v.EXCEPTIONS:o=_e(o,t);break;case v.CONSTANT_VALUE:o=he(o,t);break;case v.BOOTSTRAP_METHODS:o=I(o,t);break;case v.RECORD:o=Ae(o,t,n);break;case v.PERMITTED_SUBCLASSES:o=ke(o,t);break;case v.NEST_HOST:o=De(o,t);break;case v.NEST_MEMBERS:o=Oe(o,t);break;case v.INNER_CLASSES:o=ve(o,t);break;case v.ENCLOSING_METHOD:o=ge(o,t);break;case v.SOURCE_DEBUG_EXTENSION:o=Ne(o);break;case v.LINE_NUMBER_TABLE:o=ye(o);break;case v.METHOD_PARAMETERS:o=xe(o,t);break;case v.MODULE:o=we(o,t);break;case v.MODULE_MAIN_CLASS:o=Ee(o,t);break;case v.MODULE_PACKAGES:o=Te(o,t);break;case v.RUNTIME_VISIBLE_ANNOTATIONS:case v.RUNTIME_INVISIBLE_ANNOTATIONS:o=F(o,t);break;case v.RUNTIME_VISIBLE_PARAMETER_ANNOTATIONS:case v.RUNTIME_INVISIBLE_PARAMETER_ANNOTATIONS:o=te(o,t);break;case v.ANNOTATION_DEFAULT:o=ne(o,t);break;case v.DEPRECATED:case v.SYNTHETIC:o.type=o.name.string}}catch(e){console.warn(`failed to parse ${i?.string||`unknown`} attribute, data length ${a.length}`),console.error(e)}return o},Ie=(e,t,n=0)=>{let r=e.getUint16(),i=[];if(n&1)for(let t=0;t<r;t++){e.offset+=2;let t=e.getInt32();e.offset+=t}else{i=Array(r);for(let a=0;a<r;a++)i[a]=Fe(e,t,n)}return i},Le=new TextDecoder,Re=(e,t)=>{let n=e.getUint8();switch(n){case y.UTF8:let r=e.getUint16(),i=e.get(r);return{type:n,index:t,string:Le.decode(i),bytes:i,dirty:!1};case y.INTEGER:return{type:n,index:t,value:e.getInt32()};case y.FLOAT:return{type:n,index:t,value:e.getFloat32()};case y.LONG:return{type:n,index:t,value:e.getBigInt64()};case y.DOUBLE:return{type:n,index:t,value:e.getFloat64()};case y.CLASS:return{type:n,index:t,name:e.getUint16()};case y.STRING:return{type:n,index:t,data:e.getUint16()};case y.METHOD_TYPE:return{type:n,index:t,descriptor:e.getUint16()};case y.MODULE:case y.PACKAGE:return{type:n,index:t,name:e.getUint16()};case y.FIELDREF:case y.METHODREF:case y.INTERFACE_METHODREF:return{type:n,index:t,ref:e.getUint16(),nameType:e.getUint16()};case y.NAME_AND_TYPE:return{type:n,index:t,name:e.getUint16(),type_:e.getUint16()};case y.DYNAMIC:case y.INVOKE_DYNAMIC:return{type:n,index:t,bsmIndex:e.getUint16(),nameType:e.getUint16()};case y.METHOD_HANDLE:return{type:n,index:t,kind:e.getUint8(),ref:e.getUint16()};default:throw Error(`Unrecognized constant pool tag `+n+` at position `+t)}},ze=(e,t)=>{let n=0;for(let r=1;r<t;r++){let t=e.getUint8();switch(n+=1,t){case y.UTF8:let i=e.getUint16();e.offset+=i,n+=2+i;break;case y.INTEGER:case y.FLOAT:case y.FIELDREF:case y.METHODREF:case y.INTERFACE_METHODREF:case y.NAME_AND_TYPE:case y.DYNAMIC:case y.INVOKE_DYNAMIC:e.offset+=4,n+=4;break;case y.LONG:case y.DOUBLE:r++,e.offset+=8,n+=8;break;case y.CLASS:case y.STRING:case y.METHOD_TYPE:case y.MODULE:case y.PACKAGE:e.offset+=2,n+=2;break;case y.METHOD_HANDLE:e.offset+=3,n+=3;break;default:throw Error(`Unrecognized constant pool tag `+t+` at position `+r)}}return e.offset-=n,n},Be=(e,t=0)=>{let n=e.getUint16(),r=Array(n);r.fill(null);let i=t&4?T(e.get(ze(e,n),!0)):e;for(let e=1;e<n;e++){let t=Re(i,e);r[e]=t,(t.type===y.DOUBLE||t.type===y.LONG)&&e++}for(let e=1;e<n;e++){let t=r[e];if(t)switch(t.type){case y.CLASS:let e=t;e.nameEntry=r[e.name];break;case y.STRING:let n=t;n.dataEntry=r[n.data];break;case y.NAME_AND_TYPE:let i=t;i.nameEntry=r[i.name],i.typeEntry=r[i.type_];break;case y.FIELDREF:case y.METHODREF:case y.INTERFACE_METHODREF:let a=t;a.refEntry=r[a.ref],a.nameTypeEntry=r[a.nameType];break;case y.MODULE:case y.PACKAGE:let o=t;o.nameEntry=r[o.name];break;case y.DYNAMIC:case y.INVOKE_DYNAMIC:let s=t;s.nameTypeEntry=r[s.nameType];break;case y.METHOD_HANDLE:let c=t;c.refEntry=r[c.ref];break;case y.METHOD_TYPE:let l=t;l.descriptorEntry=r[l.descriptor]}}return r};new TextEncoder;const Ve=(e,t,n)=>({access:e.getUint16(),name:t[e.getUint16()],type:t[e.getUint16()],attrs:Ie(e,t,n)}),He=(e,t=0)=>{let n=T(e),r={magic:n.getUint32(),minor:n.getUint16(),major:n.getUint16(),pool:Be(n,t),access:n.getUint16()};r.thisClass=r.pool[n.getUint16()];let i=n.getUint16();i!==0&&(r.superClass=r.pool[i]);let a=n.getUint16();r.interfaces=Array(a);for(let e=0;e<a;e++)r.interfaces[e]=r.pool[n.getUint16()];let o=n.getUint16();r.fields=Array(o);for(let e=0;e<o;e++)r.fields[e]=Ve(n,r.pool,t);let s=n.getUint16();r.methods=Array(s);for(let e=0;e<s;e++)r.methods[e]=Ve(n,r.pool,t);return r.attrs=Ie(n,r.pool,t),r};function Ue(e){let t=He(e,1);if(t.magic!==3405691582)throw Error(`Invalid Java entry class`);for(let[e,n]of[[`([Ljava/lang/String;)V`,`args`],[`()V`,`noargs`]]){let r=t.methods.find(t=>t.name.string===`main`&&t.type.string===e&&(t.access&_.PRIVATE)===0);if(r)return`${(r.access&_.STATIC)===0?`instance`:`static`}-${n}`}throw Error(`Main method not found`)}function We(){if(typeof WebAssembly>`u`)return;let e=WebAssembly;if(typeof e.Suspending==`function`&&typeof e.promising==`function`)return e}new TextEncoder;const Ge=new TextDecoder,Ke=Symbol.for(`wasm-idle.sync-worker-channel.v1`);function qe(){return{channels:/* @__PURE__ */ new Map,bufferOwners:new FinalizationRegistry(e=>ot(e)),ownerPorts:/* @__PURE__ */ new Map,listeners:/* @__PURE__ */ new Set,endpoint:void 0,connected:!1,NativeXHR:globalThis.XMLHttpRequest}}const Je=globalThis,R=Je[Ke]??=qe(),{channels:Ye,bufferOwners:Xe,ownerPorts:Ze,listeners:Qe,NativeXHR:$e}=R;function et(){try{return globalThis.navigator?.serviceWorker}catch{return}}function tt(e){if(e!==R.endpoint){R.endpoint=e;for(let e of Qe)e(!!R.endpoint)}}function nt(e){if(e.data?.type!==`wasm-idle:read-sync-io`||e.source!==et()?.controller)return;let t=e.ports[0];if(!t)return;let n=new URL(e.data.url).searchParams.get(`owner`),r=n&&Ze.get(n);if(r){r.postMessage(e.data,[t]);return}rt(e.data,t)}function rt(e,t){let n=Ye.get(e.url),r=e=>{t.postMessage(e),t.close()};if(!n)return r({status:410});let i=n.queued.shift();if(i!==void 0)return r({status:200,value:i});if(n.eof)return r({status:410});if(e.poll)return r({status:204});if(n.reader)return r({status:409});let a=setTimeout(()=>n.reader?.({status:204}),8e3);n.reader=e=>{clearTimeout(a),n.reader=void 0,r(e)}}const it=typeof window>`u`?void 0:et();if(!R.connected&&it){R.connected=!0,it.addEventListener(`message`,nt);let e=()=>{tt();let e=it.controller;if(!e)return;let{port1:t,port2:n}=new MessageChannel,r=setTimeout(()=>t.close(),5e3);t.onmessage=({data:n})=>{if(clearTimeout(r),t.close(),it.controller!==e||typeof n?.clientId!=`string`)return;let i=new URL(`__wasm_idle_io__`,n.scope);i.origin===window.location.origin&&(i.searchParams.set(`client`,n.clientId),tt(i.href))},e.postMessage({type:`wasm-idle:connect-sync-io`},[n])};it.addEventListener(`controllerchange`,e),e()}function at(e){if(!(e instanceof ArrayBuffer)||e.byteLength<8)return;let t=new DataView(e);if(t.getUint32(0)!==1464422193)return;let n=t.getUint32(4);if(!(n>e.byteLength-8))return Ge.decode(new Uint8Array(e,8,n))}function ot(e){let t=typeof e==`string`?e:at(e);if(!t)return;typeof e!=`string`&&(Xe.unregister(e),new DataView(e).setUint32(0,0));let n=Ye.get(t);Ye.delete(t),n?.reader?.({status:410})}function st(e,t=!0){let n=new URL(e);for(t||n.searchParams.set(`poll`,`1`);;){let e=new $e;if(e.open(`POST`,n.href,!1),e.send(),e.getResponseHeader(`X-Wasm-Idle-IO`)!==`1`)throw Error(`Worker input requires the active wasm-idle service worker (HTTP ${e.status})`);if(e.status===200)return JSON.parse(e.responseText);if(e.status===410)return null;if(e.status!==204)throw Error(`Worker input read failed (HTTP ${e.status})`);if(!t)return``}}const ct=e=>typeof globalThis.SharedArrayBuffer==`function`&&e instanceof SharedArrayBuffer,lt=e=>ct(e?.buffer),ut=Int32Array.BYTES_PER_ELEMENT*2;new TextEncoder;const dt=new TextDecoder(`utf-8`,{ignoreBOM:!0}),ft=e=>e instanceof Int32Array?e:new Int32Array(e),pt=e=>new Uint8Array(e.buffer,e.byteOffset+ut,e.byteLength-ut),mt=e=>{let t=ft(e),n=Atomics.load(t,1);if(n===-1)return null;let r=pt(t);return dt.decode(r.slice(0,n))},ht=(e,t)=>{if(!e)return null;if(!lt(e)){let n=at(e.buffer);return n?(t(),st(n)):null}let n=Atomics.load(e,0);for(t();;)if(Atomics.wait(e,0,n,100)===`not-equal`)return mt(e)};var gt=class{pending;handleMessage(e){if(e.control!==`stdin`)return!1;if(this.pending&&this.pending.runId===e.runId&&e.chunk!==void 0){let{resolve:t}=this.pending;this.pending=void 0,t(e.chunk)}return!0}forRun(e,t,n){if(typeof e==`string`){let t=e;return()=>{let e=t;return t=null,e}}if(t){let e=new Int32Array(t);return()=>ht(e,()=>postMessage({buffer:!0}))}return n===void 0?()=>null:()=>new Promise(e=>{this.pending={runId:n,resolve:e},postMessage({buffer:!0,runId:n})})}};function _t(){let e=We(),t=/* @__PURE__ */ new WeakMap,n;return{install(e){let r=e.teavmJso.defineFunction;e.teavmJso.defineFunction=(e,n)=>{let i=r(e,n);return t.set(i,e),i},n=e=>r(()=>{throw e},!1)()},async run(r,i){let a=t.get(r);if(!a)throw Error(`TeaVM did not publish its Wasm main function`);try{await e.promising(a)(i)}catch(e){throw n(e),e}}}}var vt=class{runId;consumed;commands=[];wake;nextYield=0;constructor(e,t){this.runId=e,this.consumed=t}push(e){this.commands.push(e),this.wake?.()}read(e){let t=this.commands.shift();return t!==void 0&&this.consumed(),t??(e?void 0:``)}wait(){if(!this.commands.length)return new Promise(e=>{this.wake=()=>{this.wake=void 0,e()}})}yieldIfDue(){let e=performance.now();if(!(e<this.nextYield))return this.nextYield=e+20,new Promise(e=>setTimeout(e,0))}};function yt(e,t=`wasm_idle_debug`,n=!1){if(![e,t].every(e=>/^[A-Za-z_][A-Za-z0-9_]*$/.test(e)))throw Error(`Invalid Java debugger helper name`);return{qualifiedName:`${t}.${e}`,sourceFileName:`${e}.java`,source:String.raw`package ${t};
import org.teavm.jso.JSObject;
import org.teavm.jso.browser.Window;
import org.teavm.jso.core.JSFunction;
import org.teavm.jso.core.JSMapLike;
import org.teavm.jso.core.JSString;
import org.teavm.jso.core.JSNumber;
import java.util.ArrayList;
import java.lang.String;
import java.lang.StringBuilder;
import java.lang.Throwable;
import java.lang.StackTraceElement;

public final class ${e} {
    public interface Inspectable {
        Class<?> ${e}_fieldOwner();
        int ${e}_fieldCount();
        Field ${e}_field(int index);
    }
    public static final class Field {
        final String name;
        final String type;
        final Object value;
        public Field(String name, String type, Object value) {
            this.name = name; this.type = type; this.value = value;
        }
    }
    private static final class Captured {
        final String kind;
        final Object value;
        Captured(String kind, Object value) { this.kind = kind; this.value = value; }
    }
    public static Object capture(boolean value) { return new Captured("boolean", value); }
    public static Object capture(byte value) { return new Captured("byte", value); }
    public static Object capture(short value) { return new Captured("short", value); }
    public static Object capture(char value) { return new Captured("char", value); }
    public static Object capture(int value) { return new Captured("int", value); }
    public static Object capture(long value) { return new Captured("long", value); }
    public static Object capture(float value) { return new Captured("float", value); }
    public static Object capture(double value) { return new Captured("double", value); }
    public static Object capture(String value) { return new Captured("java.lang.String", value); }
    public static Object capture(Object value) { return new Captured("reference", value); }
    private static String quote(String value) {
        if (value == null) return "null";
        StringBuilder text = new StringBuilder("\"");
        String hex = "0123456789abcdef";
        for (int i = 0; i < value.length(); i++) {
            char c = value.charAt(i);
            if (c == '\\' || c == '"') text.append('\\').append(c);
            else if (c < 32 || (c >= 0xd800 && c <= 0xdfff)) {
                text.append("\\u").append(hex.charAt((c >>> 12) & 15))
                    .append(hex.charAt((c >>> 8) & 15)).append(hex.charAt((c >>> 4) & 15))
                    .append(hex.charAt(c & 15));
            } else text.append(c);
        }
        return text.append('"').toString();
    }
    private static JSObject target() {
        Window window = Window.current();
        if (window == null) return null;
        JSMapLike<JSObject> globals = window.cast();
        return globals.get("wasmIdleJavaDebug");
    }
    ${n?`@org.teavm.interop.Import(module="wasm_idle", name="pollDebug") private static native void pollDebug();
    @org.teavm.interop.Import(module="wasm_idle", name="waitDebug") private static native void waitDebug();`:``}
    public static boolean poll(String source, int line, int column) {
        ${n?`pollDebug();`:``}
        JSObject target = target();
        if (target == null) return false;
        JSMapLike<JSObject> methods = target.cast();
        JSFunction poll = methods.get("poll").cast();
        return poll.call(target, JSString.valueOf(source), JSNumber.valueOf(line), JSNumber.valueOf(column)) != null;
    }
    public static void hit(String source, int line, int column) {
        if (poll(source, line, column)) hit(source, line, column, new String[0], new String[0], new Object[0]);
    }
    public static void hit(String source, int line, int column, String[] names, String[] types, Object[] values) {
        JSObject target = target();
        if (target == null) return;
        JSMapLike<JSObject> methods = target.cast();
        Snapshot snapshot = new Snapshot(names, types, values);
        StackTraceElement[] frames = new Throwable().getStackTrace();
        StringBuilder result = new StringBuilder("[");
        for (int i = 0; i < frames.length && i < 64; i++) {
            if (i > 0) result.append(',');
            StackTraceElement frame = frames[i];
            result.append('[').append(quote(frame.getClassName())).append(',')
                .append(quote(frame.getMethodName())).append(',')
                .append(quote(frame.getFileName())).append(',')
                .append(frame.getLineNumber()).append(']');
        }
        result.append(']');
        JSFunction pause = methods.get("pause").cast();
        JSObject request = (JSObject) pause.call(target, JSString.valueOf(source), JSNumber.valueOf(line),
            JSNumber.valueOf(column), JSString.valueOf(result.toString()), JSNumber.valueOf(frames.length),
            JSString.valueOf(snapshot.variables(0, 0, 50)), JSNumber.valueOf(names.length));
        while (request != null) {
            JSMapLike<JSObject> fields = request.cast();
            ${n?`if (((JSString) fields.get("op")).stringValue().equals("wait")) {
                waitDebug();
                JSFunction next = methods.get("next").cast();
                request = (JSObject) next.call(target);
                continue;
            }`:``}
            int id = ((JSNumber) fields.get("id")).intValue();
            int stopId = ((JSNumber) fields.get("stopId")).intValue();
            String op = ((JSString) fields.get("op")).stringValue();
            String response = null;
            String error = null;
            try {
                if (op.equals("context")) response = snapshot.context();
                else if (op.equals("variables")) response = snapshot.variables(
                    ((JSNumber) fields.get("reference")).intValue(),
                    ((JSNumber) fields.get("start")).intValue(),
                    ((JSNumber) fields.get("count")).intValue());
                else throw new IllegalArgumentException("Unknown Java inspection request");
            } catch (Throwable failure) {
                error = failure.getClass().getName() + ": " + failure.getMessage();
            }
            JSFunction reply = methods.get("reply").cast();
            request = (JSObject) reply.call(target, JSNumber.valueOf(id), JSNumber.valueOf(stopId),
                response == null ? null : JSString.valueOf(response),
                error == null ? null : JSString.valueOf(error));
        }
    }

    private static final class Snapshot {
        final String[] names;
        final String[] types;
        final String[] kinds;
        final Object[] values;
        final ArrayList<Object> handles = new ArrayList<Object>();
        Snapshot(String[] names, String[] types, Object[] values) {
            if (names.length != types.length || names.length != values.length || names.length > 1024)
                throw new IllegalArgumentException("Invalid Java local snapshot");
            this.names = names;
            this.types = types;
            this.values = new Object[values.length];
            this.kinds = new String[values.length];
            for (int i = 0; i < values.length; i++) {
                if (!(values[i] instanceof Captured)) throw new IllegalArgumentException("Missing Java static capture type");
                Captured captured = (Captured) values[i];
                this.values[i] = captured.value;
                this.kinds[i] = captured.kind;
            }
        }
        int handle(Object value) {
            for (int i = 0; i < handles.size(); i++) if (handles.get(i) == value) return i + 1;
            if (handles.size() >= 4096) return 0;
            handles.add(value);
            return handles.size();
        }
        int length(Object value) {
            if (value instanceof Object[]) return ((Object[]) value).length;
            if (value instanceof int[]) return ((int[]) value).length;
            if (value instanceof long[]) return ((long[]) value).length;
            if (value instanceof byte[]) return ((byte[]) value).length;
            if (value instanceof short[]) return ((short[]) value).length;
            if (value instanceof char[]) return ((char[]) value).length;
            if (value instanceof boolean[]) return ((boolean[]) value).length;
            if (value instanceof float[]) return ((float[]) value).length;
            if (value instanceof double[]) return ((double[]) value).length;
            return -1;
        }
        Inspectable fields(Object value) {
            if (!(value instanceof Inspectable)) return null;
            // A proxy can discover the generated interface at runtime and dispatch
            // its methods into a user InvocationHandler. Proxy classes extend Proxy
            // directly; test trusted class metadata before dispatch, without linking
            // java.lang.reflect.Proxy (absent from the pinned browser SDK).
            Class<?> parent = value.getClass().getSuperclass();
            if (parent != null && parent.getName().equals("java.lang.reflect.Proxy")) return null;
            Inspectable fields = (Inspectable) value;
            // An uninstrumented anonymous subclass must not inherit a partial inspector.
            return fields.${e}_fieldOwner() == value.getClass() ? fields : null;
        }
        Object element(Object value, int index) {
            if (value instanceof Object[]) return ((Object[]) value)[index];
            if (value instanceof int[]) return ((int[]) value)[index];
            if (value instanceof long[]) return ((long[]) value)[index];
            if (value instanceof byte[]) return ((byte[]) value)[index];
            if (value instanceof short[]) return ((short[]) value)[index];
            if (value instanceof char[]) return ((char[]) value)[index];
            if (value instanceof boolean[]) return ((boolean[]) value)[index];
            if (value instanceof float[]) return ((float[]) value)[index];
            if (value instanceof double[]) return ((double[]) value)[index];
            throw new IllegalArgumentException("Java object has no indexed children");
        }
        String scalarType(Object value) {
            if (value instanceof String) return "java.lang.String";
            if (value instanceof Boolean) return "boolean";
            if (value instanceof Character) return "char";
            if (value instanceof Byte) return "byte";
            if (value instanceof Short) return "short";
            if (value instanceof Integer) return "int";
            if (value instanceof Long) return "long";
            if (value instanceof Float) return "float";
            if (value instanceof Double) return "double";
            return value == null ? "null" : value.getClass().getName();
        }
        String scalar(Object value) {
            if (value instanceof String) return (String) value;
            if (value instanceof Boolean) return Boolean.toString(((Boolean) value).booleanValue());
            if (value instanceof Character) return Integer.toString(((Character) value).charValue());
            if (value instanceof Byte) return Byte.toString(((Byte) value).byteValue());
            if (value instanceof Short) return Short.toString(((Short) value).shortValue());
            if (value instanceof Integer) return Integer.toString(((Integer) value).intValue());
            if (value instanceof Long) return Long.toString(((Long) value).longValue());
            if (value instanceof Float) return Float.toString(((Float) value).floatValue());
            if (value instanceof Double) return Double.toString(((Double) value).doubleValue());
            return null;
        }
        String describe(String name, String declaredType, Object value) {
            String type = declaredType.equals("var") || declaredType.length() == 0 ? scalarType(value) : declaredType;
            String display;
            int reference = 0;
            int size = length(value);
            Inspectable fields = fields(value);
            if (value == null) display = "null";
            else if (value instanceof String) {
                String text = (String) value;
                display = quote(text.length() > 1024 ? text.substring(0, 1024) + "…" : text);
            } else if (value instanceof Character) {
                String text = quote(String.valueOf(((Character) value).charValue()));
                display = "'" + text.substring(1, text.length() - 1).replace("'", "\\'") + "'";
            }
            else if (scalar(value) != null) display = scalar(value);
            else if (size >= 0) {
                reference = handle(value);
                display = value.getClass().getName() + " (" + size + ")";
            } else {
                int identity = handle(value);
                if (fields != null) reference = identity;
                display = value.getClass().getName() + "@" + identity;
            }
            return "{\"name\":" + quote(name) + ",\"type\":" + quote(type)
                + ",\"value\":" + quote(display) + ",\"variablesReference\":" + reference
                + (size >= 0 ? ",\"indexedVariables\":" + size : "")
                + (fields != null ? ",\"namedVariables\":" + fields.${e}_fieldCount() : "") + "}";
        }
        String variables(int reference, int start, int count) {
            if (start < 0 || count < 0 || count > 1000 || reference < 0 || reference > handles.size())
                throw new IllegalArgumentException("Invalid Java variable page");
            Object target = reference == 0 ? null : handles.get(reference - 1);
            Inspectable fields = fields(target);
            int size = reference == 0 ? names.length : fields == null ? length(target) : fields.${e}_fieldCount();
            if (size < 0) throw new IllegalArgumentException("Java object has no inspectable children");
            StringBuilder result = new StringBuilder("[");
            int end = start >= size ? size : start + Math.min(count, size - start);
            for (int i = start; i < end; i++) {
                if (i > start) result.append(',');
                String type = reference == 0 && types[i].equals("var")
                    ? (kinds[i].equals("reference") ? (values[i] == null ? "null" : values[i].getClass().getName()) : kinds[i])
                    : reference == 0 ? types[i] : "";
                if (reference == 0) result.append(describe(names[i], type, values[i]));
                else if (fields != null) {
                    Field field = fields.${e}_field(i);
                    result.append(describe(field.name, field.type, field.value));
                } else result.append(describe("[" + i + "]", "", element(target, i)));
            }
            return result.append(']').toString();
        }
        String context() {
            StringBuilder result = new StringBuilder("{\"bindings\":[");
            int written = 0;
            for (int i = 0; i < names.length; i++) {
                if (names[i].equals("this")) continue;
                if (written++ > 0) result.append(',');
                Object value = values[i];
                String type = kinds[i].equals("reference") ? types[i] : kinds[i];
                String text = scalar(value);
                String unavailable = null;
                if (kinds[i].equals("reference")) unavailable = "Live Java reference expressions are not supported";
                else if (value instanceof String && ((String) value).length() > 65536) unavailable = "Java String exceeds the evaluation snapshot limit";
                result.append("{\"name\":").append(quote(names[i])).append(",\"type\":").append(quote(type))
                    .append(",\"value\":").append(quote(unavailable == null ? text : null));
                if (unavailable != null) result.append(",\"unavailable\":").append(quote(unavailable));
                result.append('}');
                if (result.length() > 900000) throw new IllegalArgumentException("Java evaluation context exceeds its limit");
            }
            return result.append("]}").toString();
        }
    }
}
`}}new TextEncoder;const bt=new TextDecoder(`utf-8`,{fatal:!0}),xt=/* @__PURE__ */ new WeakMap;function St(e,t,n,r=`Lua`){let i=new Int32Array(e,0,4);if(e.byteLength!==65552)throw Error(`Invalid ${r} debugger command buffer.`);if(!lt(i)){if(!t&&performance.now()<(xt.get(e)??0))return``;let i=at(e);if(!i)throw Error(`Invalid ${r} debugger command channel.`);let a=st(i,t);return a&&n(),a===``?xt.set(e,performance.now()+40):xt.delete(e),a}for(;;){let a=Atomics.load(i,0);if(Atomics.load(i,2))return null;let o=Atomics.load(i,1);if(o<0||o>65536)throw Error(`Invalid ${r} debugger command length.`);if(o){let t=bt.decode(new Uint8Array(e,16,o).slice());return Atomics.store(i,1,0),n(),t}if(!t)return``;Atomics.wait(i,0,a)}}function Ct(e,t,n,r,i=()=>{}){let a=new Map(e.map(e=>[e.path,e])),o=t.debugPath?.endsWith(`/${t.activePath}`)?t.debugPath.slice(0,-t.activePath.length):``,s=e=>e===t.activePath?t.debugPath||e:`${o}${e}`,c=/* @__PURE__ */ new Map,l=t.pauseOnEntry?`entry`:`continue`,u=0,d=``,f=0,p=0,m=!1,h=0,g,_,v,y=/* @__PURE__ */ new Set,b=()=>h*1e5+1,x=e=>{if(!Array.isArray(e)||e.length>1e3)throw Error(`Invalid Java variable response`);return e.map(e=>{if(!e||typeof e.name!=`string`||typeof e.value!=`string`||typeof e.type!=`string`||!Number.isSafeInteger(e.variablesReference)||e.variablesReference<0||e.variablesReference>4096||e.indexedVariables!==void 0&&(!Number.isSafeInteger(e.indexedVariables)||e.indexedVariables<0)||e.namedVariables!==void 0&&(!Number.isSafeInteger(e.namedVariables)||e.namedVariables<0||e.namedVariables>257))throw Error(`Invalid Java variable descriptor`);let t=e.variablesReference?b()+e.variablesReference:0;return t&&y.add(t),{name:e.name,value:e.value,type:e.type,variablesReference:t,...e.indexedVariables===void 0?{}:{indexedVariables:e.indexedVariables},...e.namedVariables===void 0?{}:{namedVariables:e.namedVariables}}})},S=(t,r)=>{if(!Array.isArray(r)||r.length>1024||r.some(e=>!Number.isSafeInteger(e)||e<1))throw Error(`Invalid Java breakpoint lines`);let i=e.find(e=>s(e.path)===t),a=[...new Set(i?.locations.map(e=>e.line)??[])].sort((e,t)=>e-t),o=[...new Set(r)].map(e=>{let t=a.find(t=>t>=e);return{requestedLine:e,line:t??e,verified:t!==void 0,...t===void 0?{message:`No instrumented Java statement at or after this line`}:{}}});c.set(t,new Set(o.filter(e=>e.verified).map(e=>e.line))),n({type:`breakpoints`,sourcePath:t,sourceContentSha256:i?.sourceContentSha256,breakpoints:o})},C=e=>{let t=r(e);if(t===null)throw Error(`Java debugger stopped`);if(t!==void 0)return t?JSON.parse(t):null},w=e=>{e.op===`breakpoints`?S(e.sourcePath,e.lines):e.op===`pause`&&(m=!0)},T=(e,t)=>{Number.isSafeInteger(e.id)&&e.id>0&&Number.isSafeInteger(e.stopId)&&i({id:e.id,stopId:e.stopId,error:t})},E=()=>{for(;;){let e=C(!0);if(e===void 0)return{op:`wait`};if(e){if(e.op===`control`){if(![`continue`,`stepInto`,`nextLine`,`stepOut`].includes(e.command))throw Error(`Invalid Java debugger control`);return l=e.command,g=void 0,_=void 0,y.clear(),v=void 0,n({type:`resume`,command:l}),null}if(e.op===`breakpoints`||e.op===`pause`){w(e);continue}if(!Number.isSafeInteger(e.id)||e.id<1||e.id>2147483647||e.stopId!==h){T(e,`Java inspection request belongs to an earlier stop`);continue}if(e.op===`scopes`){i({id:e.id,stopId:h,value:e.frameId===g&&_?[_]:[]});continue}if(e.op===`context`){if(e.frameId!==g){T(e,`Java values are available only for the currently stopped frame`);continue}return v={id:e.id,stopId:h,op:e.op},{op:e.op,id:e.id,stopId:h}}if(e.op===`variables`){let{reference:t,start:n=0,count:r=50}=e;if(!y.has(t)||!Number.isSafeInteger(n)||n<0||!Number.isSafeInteger(r)||r<0||r>1e3){T(e,`Invalid or stale Java variable page`);continue}return v={id:e.id,stopId:h,op:e.op},{op:e.op,id:e.id,stopId:h,reference:t-b(),start:n,count:r}}T(e,`Unsupported Java inspection request`)}}};S(s(t.activePath),t.breakpoints);for(let e of t.sourceBreakpoints??[])S(e.sourcePath,e.lines);return{next:E,poll(e,t,n){if(!a.has(e))throw Error(`Unknown Java debugger source`);for(let e;e=C(!1);)e.op===`breakpoints`||e.op===`pause`?w(e):T(e,`Java inspection requires a paused frame`);return m||l!==`continue`||c.get(s(e))?.has(t)?{}:null},pause(t,r,i,a,o,S=`[]`,C=0){if(a.length>1e6||!Number.isSafeInteger(o)||o<1)throw Error(`Invalid Java debugger stack`);let w=JSON.parse(a);if(!Array.isArray(w)||w.length>64)throw Error(`Invalid Java debugger stack`);let T=[];for(let t of w){if(!Array.isArray(t)||t.length!==4||typeof t[0]!=`string`||typeof t[1]!=`string`||typeof t[2]!=`string`||!Number.isSafeInteger(t[3]))continue;let n=t[0].slice(0,Math.max(0,t[0].lastIndexOf(`.`))).replaceAll(`.`,`/`),r=n?`${n}/${t[2]}`:t[2],i=e.filter(e=>e.path.split(`/`).pop()===t[2]),a=i.filter(e=>e.path===r||e.path.endsWith(`/${r}`)),o=a.length===1?a[0]:i.length===1?i[0]:void 0;!o||t[3]<1||t[3]>o.lineCount||T.push({functionName:`${t[0]}.${t[1]}`,line:t[3],sourcePath:s(o.path),sourceContentSha256:o.sourceContentSha256})}let D=T[0];if(!D||D.sourcePath!==s(t))throw Error(`The Java runtime could not provide the current source stack`);let O=c.get(s(t))?.has(r)===!0,k=t!==d||r!==f||o!==u||i===p;if(!m&&!O&&!(l===`entry`||l===`stepInto`&&k||l===`nextLine`&&o<=u&&k||l===`stepOut`&&o<u))return null;let A=m?`pause`:O?`breakpoint`:l===`entry`?`entry`:l===`stepInto`?`step`:l===`stepOut`?`stepOut`:`nextLine`;if(m=!1,h++,h>2147483647||S.length>1e6||!Number.isSafeInteger(C)||C<0||C>1024)throw Error(`Invalid Java local snapshot`);y.clear(),v=void 0;let j=x(JSON.parse(S));return T.forEach((e,t)=>{e.id=h*100+t+1}),D.line=r,D.column=i,g=D.id,_={name:`Locals`,variablesReference:b(),namedVariables:C,expensive:!1,variables:j},y.add(b()),u=o,d=t,f=r,p=i,n({type:`pause`,reason:A,line:r,sourcePath:D.sourcePath,sourceContentSha256:D.sourceContentSha256,frameId:D.id,threadId:1,locals:j,scopes:[_],callStack:T,capabilities:{readMemory:!1,writeMemory:!1,dataBreakpoints:!1}},h),E()},reply(e,t,n,r){let a=v;if(!a||a.id!==e||a.stopId!==t||!_)throw Error(`Java inspection reply belongs to an earlier request`);v=void 0;try{if(r)i({id:e,stopId:t,error:r});else{if(typeof n!=`string`||n.length>1e6)throw Error(`Invalid Java inspection response`);let r=JSON.parse(n);i({id:e,stopId:t,value:a.op===`variables`?x(r):r})}}catch(n){i({id:e,stopId:t,error:n instanceof Error?n.message:`Unable to inspect Java values`})}return E()}}}const z=e=>e.reason??new DOMException(`Runtime asset load aborted`,`AbortError`),wt=(e,t)=>{try{Promise.resolve(e.cancel(t)).catch(()=>void 0)}catch{}};async function Tt(e,{asset:t,maxAssetBytes:n,total:r,signal:i,onProgress:a}){let o=()=>/* @__PURE__ */ Error(`Runtime asset ${t} exceeds the ${n} byte limit`);try{if(!Number.isSafeInteger(n)||n<=0)throw TypeError(`Runtime asset maxAssetBytes must be a positive safe integer`);if(r!==void 0&&(!Number.isSafeInteger(r)||r<0))throw TypeError(`Runtime asset total must be a non-negative safe integer`);if(r!==void 0&&r>n)throw o();if(i?.aborted)throw z(i)}catch(t){throw e.body&&wt(e.body,t),t}let s=e.headers.get(`content-type`),c={status:200,headers:s?{"Content-Type":s}:void 0};if(!e.body){let t,s=i?new Promise((e,n)=>{t=()=>n(z(i)),i.addEventListener(`abort`,t,{once:!0})}):void 0;try{let t=e.arrayBuffer(),l=s?await Promise.race([t,s]):await t;if(i?.aborted)throw z(i);if(l.byteLength>n)throw o();if(a?.(l.byteLength,r??l.byteLength),i?.aborted)throw z(i);return new Response(l,c)}finally{t&&i?.removeEventListener(`abort`,t)}}let l=e.body.getReader(),u=!1,d=!1,f=0,p,m=()=>{d||(d=!0,l.releaseLock())},h=()=>i?.removeEventListener(`abort`,v),g=e=>{if(!u){u=!0,h(),wt(l,e);try{m()}catch{}}},_=e=>{u||(g(e),p.error(e))},v=()=>{i&&_(z(i))},y=new ReadableStream({start(e){p=e,i?.addEventListener(`abort`,v,{once:!0}),i?.aborted&&v()},async pull(e){if(!u)try{let{done:t,value:s}=await l.read();if(u)return;if(i?.aborted)throw z(i);if(t){if(m(),a?.(f,r??f),u)return;u=!0,h(),e.close();return}if(!s)return;let c=f+s.byteLength;if(!Number.isSafeInteger(c)||c>n)throw o();f=c,a?.(f,r),u||e.enqueue(s)}catch(e){_(i?.aborted?z(i):e)}},cancel(e){g(e)}},{highWaterMark:0});return new Response(y,c)}const Et=new TextDecoder,Dt=globalThis.fetch.bind(globalThis),Ot=globalThis.XMLHttpRequest;let B=null,V=null,kt=/* @__PURE__ */ new Map,At=!1,jt=0;const Mt=/* @__PURE__ */ new Map,Nt=/* @__PURE__ */ new Map,H=(e,t)=>{try{Promise.resolve(e.body?.cancel(t)).catch(()=>void 0)}catch{}},Pt=()=>{if(!B)return null;let e=globalThis.location?.origin,t=globalThis.location?.href,n=e&&e!==`null`?`${e}/`:t?.startsWith(`blob:`)?t.slice(5):t||`http://localhost/`,r;try{r=new URL(B.baseUrl,n)}catch{throw Error(`Runtime asset base URL is invalid: ${B.baseUrl}`)}if(r.protocol!==`http:`&&r.protocol!==`https:`)throw Error(`Runtime asset base URL must use HTTP(S): ${B.baseUrl}`);if(r.username||r.password||r.hash||r.search)throw Error(`Runtime asset base URL must not include credentials, a query, or a fragment: ${B.baseUrl}`);return r.pathname.endsWith(`/`)||(r.pathname+=`/`),r},Ft=e=>{let t=e.buffer;return e.byteOffset===0&&e.byteLength===t.byteLength?t:t.slice(e.byteOffset,e.byteOffset+e.byteLength)},It=e=>{let t=Pt();if(!t)return null;try{return typeof e==`string`?new URL(e,t).href:e instanceof URL?e.href:e.url}catch{return null}},Lt=e=>{if(!V)return!1;let t;try{t=new URL(e)}catch{return!1}return t.protocol===V.protocol&&t.origin===V.origin&&t.pathname.startsWith(V.pathname)},Rt=e=>{let t=Pt();if(!t)return null;let n;try{n=new URL(e,t)}catch{return null}return n.protocol!==`http:`&&n.protocol!==`https:`||n.username||n.password||n.hash||/%2f|%5c/iu.test(n.pathname)?null:kt.get(n.href)||(Lt(n.href)||n.origin!==t.origin||!n.pathname.startsWith(t.pathname)?null:`${n.pathname.slice(t.pathname.length)}${n.search}`)},zt=e=>Rt(e)!==null,Bt=async e=>{let t=++jt;return await new Promise((n,r)=>{Mt.set(t,{resolve:n,reject:r}),self.postMessage({assetRequest:{id:t,asset:e}})})},Vt=async(e,t,n,r)=>{let i=It(e);if(!i||Rt(i)!==t||!B)throw Error(`Untracked runtime asset request`);let a=B.maxAssetBytes??134217728;r?.throwIfAborted();let o=await Dt(i,{credentials:`omit`,redirect:`error`,referrerPolicy:`no-referrer`,...n?{integrity:n}:{},...r?{signal:r}:{}});if(r?.aborted&&(H(o,r.reason),r.throwIfAborted()),o.url){let e;try{e=new URL(o.url)}catch{let e=/* @__PURE__ */ Error(`Runtime asset response URL is invalid: ${o.url}`);throw H(o,e),e}if(e.href!==i){let t=/* @__PURE__ */ Error(`Runtime asset response URL mismatch: expected ${i}, received ${e.href}`);throw H(o,t),t}}if(!o.ok){let e=/* @__PURE__ */ Error(`Failed to load ${t}: ${o.status}`);throw H(o,e),e}let s=o.headers.get(`content-length`),c;if(s!==null){let e=Number(s);if(!/^\d+$/u.test(s.trim())||!Number.isSafeInteger(e)){let e=/* @__PURE__ */ Error(`Runtime asset ${t} has an invalid Content-Length`);throw H(o,e),e}c=e||void 0}if(c!==void 0&&c>a){let e=/* @__PURE__ */ Error(`Runtime asset ${t} exceeds the ${a} byte limit`);throw H(o,e),e}let l=o.headers.get(`content-type`)||void 0;return{response:o,maxAssetBytes:a,total:c,mimeType:l}},Ht=async(e,t,n)=>{let{response:r,maxAssetBytes:i,total:a,mimeType:o}=await Vt(e,t,n);if(!r.body){let e=new Uint8Array(await r.arrayBuffer());if(e.byteLength>i)throw Error(`Runtime asset ${t} exceeds the ${i} byte limit`);return self.postMessage({assetProgress:{asset:t,loaded:e.byteLength,total:a??e.byteLength}}),{bytes:e,mimeType:o}}let s=r.body.getReader(),c=!1,l=e=>{if(!c){c=!0;try{Promise.resolve(s.cancel(e)).catch(()=>void 0)}catch{}}},u=0,d,f;try{for(d=new Uint8Array(a||Math.min(65536,i));;){let{done:e,value:n}=await s.read();if(e)break;if(!n)continue;let r=u+n.byteLength;if(r>i){let e=/* @__PURE__ */ Error(`Runtime asset ${t} exceeds the ${i} byte limit`);throw l(e),e}if(r>d.byteLength){let e=Math.min(i,Math.max(r,d.byteLength*2)),t=new Uint8Array(e);t.set(d.subarray(0,u)),d=t}d.set(n,u),u=r,self.postMessage({assetProgress:{asset:t,loaded:u,total:a}})}}catch(e){throw l(e),e}finally{try{s.releaseLock()}catch(e){f={error:e}}}if(f)throw f.error;return u!==d.byteLength&&(d=d.slice(0,u)),self.postMessage({assetProgress:{asset:t,loaded:u,total:a??u}}),{bytes:d,mimeType:o}};async function Ut(e,t){let n=Rt(e);if(!n||!B)throw Error(`Untracked runtime asset request`);return B.useAssetBridge?await Bt(n):await Ht(e,n,t)}function Wt(e){return new Response(Ft(e.bytes),{status:200,headers:e.mimeType?{"Content-Type":e.mimeType}:void 0})}function Gt(){if(Ot===void 0)return;class e{responseType=``;response=null;responseText=``;readyState=0;status=0;statusText=``;timeout=0;withCredentials=!1;onload=null;onerror=null;onprogress=null;onreadystatechange=null;native=null;url=``;open(e,t){let n=It(t);if(!n||!zt(n)){if(n&&Lt(n))throw Error(`Untracked runtime asset request`);let r=n||(t instanceof URL?t.href:String(t));this.native=new Ot,this.native.responseType=this.responseType,this.native.timeout=this.timeout,this.native.withCredentials=this.withCredentials,this.native.onload=e=>{this.response=this.native?.response,this.responseText=this.native?.responseText||``,this.readyState=this.native?.readyState||0,this.status=this.native?.status||0,this.statusText=this.native?.statusText||``,this.onreadystatechange?.call(this,e),this.onload?.call(this,e)},this.native.onerror=e=>{this.readyState=this.native?.readyState||4,this.status=this.native?.status||0,this.statusText=this.native?.statusText||``,this.onreadystatechange?.call(this,e),this.onerror?.call(this,e)},this.native.onprogress=e=>{this.onprogress?.call(this,e)},this.native.onreadystatechange=e=>{this.readyState=this.native?.readyState||0,this.onreadystatechange?.call(this,e)},this.native.open(e,r);return}this.url=n,this.readyState=1,this.onreadystatechange?.call(this,new ProgressEvent(`readystatechange`))}setRequestHeader(e,t){this.native?.setRequestHeader(e,t)}async send(e){if(this.native){this.native.send(e);return}try{let e=await Ut(this.url),t=Ft(e.bytes);if(this.status=200,this.statusText=`OK`,this.readyState=4,this.responseType===`arraybuffer`)this.response=t;else if(this.responseType===`blob`)this.response=new Blob([t],{type:e.mimeType||`application/octet-stream`});else{let t=Et.decode(e.bytes);this.responseText=t,this.response=t}let n=new ProgressEvent(`progress`,{lengthComputable:!0,loaded:e.bytes.byteLength,total:e.bytes.byteLength});this.onprogress?.call(this,n),this.onreadystatechange?.call(this,new ProgressEvent(`readystatechange`)),this.onload?.call(this,new ProgressEvent(`load`))}catch(e){this.readyState=4,this.status=0,this.statusText=e instanceof Error?e.message:String(e),this.onreadystatechange?.call(this,new ProgressEvent(`readystatechange`)),this.onerror?.call(this,new ProgressEvent(`error`))}}abort(){this.native?.abort()}getAllResponseHeaders(){return this.native?.getAllResponseHeaders()||``}getResponseHeader(e){return this.native?.getResponseHeader(e)||null}}globalThis.XMLHttpRequest=e}function Kt(){At||(At=!0,globalThis.fetch=(async(e,t)=>{let n=It(e);if(!n||!zt(n)){if(n&&Lt(n))throw Error(`Untracked runtime asset request`);return Dt(e,t)}let r=typeof Request<`u`&&e instanceof Request?e:void 0,i=t?.integrity??r?.integrity,a=typeof i==`string`?i:void 0,o=(t?.method??r?.method??`GET`).toUpperCase();if(B?.useAssetBridge===!1&&o===`GET`&&new URL(n).pathname.endsWith(`.wasm`)){let e=Rt(n),i=(t?.signal===void 0?r?.signal:t.signal)??void 0,{response:o,maxAssetBytes:s,total:c}=await Vt(n,e,a,i);return Tt(o,{asset:e,maxAssetBytes:s,total:c,signal:i,onProgress:(t,n)=>self.postMessage({assetProgress:{asset:e,loaded:t,total:n}})})}return Wt(await Ut(n,a))}),Gt())}function qt(e){if(e?.maxAssetBytes!==void 0&&(!Number.isSafeInteger(e.maxAssetBytes)||e.maxAssetBytes<=0))throw TypeError(`Runtime asset maxAssetBytes must be a positive safe integer`);for(let e of Nt.values())e.reject(/* @__PURE__ */ Error(`Runtime module configuration changed`));Nt.clear(),V=null,kt=/* @__PURE__ */ new Map,B=e,Kt()}function Jt(e){let t=e?.assetResponse;if(!t)return!1;let n=Nt.get(t.id);if(n)return Nt.delete(t.id),t.ok?t.module instanceof WebAssembly.Module?n.resolve(t.module):n.reject(/* @__PURE__ */ Error(`Runtime module response is invalid`)):n.reject(Error(t.error||`Runtime module request failed`)),!0;let r=Mt.get(t.id);return!r||(Mt.delete(t.id),t.ok?(r.resolve({bytes:new Uint8Array(t.bytes),mimeType:t.mimeType||void 0}),!0):(r.reject(Error(t.error||`Runtime asset request failed`)),!0))}async function U(e){if(!B)throw Error(`Runtime asset config unavailable`);let t=It(e);if(!t||!zt(t))throw Error(`Untracked runtime asset request`);return await Ut(t)}const Yt=new gt;let W,G=null,Xt=null,Zt=null,Qt=``,K=null,$t=``,en=``,tn=``,nn=``,q=null,J=null,Y=!1,X=[],rn=``,Z=[],an=!1,on=[];const Q=/* @__PURE__ */ new Map,sn=16777216;let cn=0,ln=/* @__PURE__ */ new Set;const un=new TextDecoder,dn=e=>new Int8Array(e.buffer.slice(e.byteOffset,e.byteOffset+e.byteLength)),$=()=>K?.flush(),fn=$,pn=e=>K?.write(e),mn=pn;self.addEventListener(`message`,async e=>{if(Jt(e.data)||Yt.handleMessage(e.data))return;if(e.data.control===`java-debug`){W?.runId===e.data.runId&&typeof e.data.command==`string`&&W?.push(e.data.command);return}let{load:t,assets:n,buffer:r,code:s,prepare:c,debugMode:l,cacheEvaluationArtifacts:d,javaDebug:g,args:_=[],stdin:v=``,hasExplicitStdin:y=!1,activePath:b,workspaceFiles:x=[]}=e.data;try{if(t){let e=n;qt(e||null);let t=e?.baseUrl||``,r=e?.streamCompiler===!0;if(!G||Qt!==t){let[n,o,s,c]=await Promise.all([(async()=>{let[n,o]=await Promise.all([(async()=>{let e=un.decode((await U(`compiler.wasm-runtime.js`)).bytes);Y=r,Y&&(e=a(e));let t=URL.createObjectURL(new Blob([e],{type:`text/javascript;charset=utf-8`}));try{return await import(
/* @vite-ignore */
t)}finally{URL.revokeObjectURL(t)}})(),(async()=>{let n=r?await i(t,e?.maxAssetBytes??134217728):void 0;return n?{bytes:n}:U(`compiler.wasm`)})()]),s=n.load,c=await s(o.bytes,{stackDeobfuscator:{enabled:!1}});return{load:s,lib:c.exports,compiler:c.exports.createCompiler()}})(),U(`compile-classlib-teavm.bin`).then(({bytes:e})=>dn(e)),U(`runtime-classlib-teavm.bin`).then(({bytes:e})=>dn(e)),U(`compiler.wasm-deobfuscator.wasm`).then(async({bytes:e})=>{let t=await WebAssembly.compile(e,{builtins:[`js-string`]});return r?t:Uint8Array.from(e)})]);n.compiler.setSdk(o),n.compiler.setTeaVMClasslib(s),n.lib,G=n.compiler,Xt=n.load,Zt=c,Qt=t,$t=``,en=``,tn=``,nn=``,q=null,J=null,X=[],rn=``,Z=[],an=!1,on=[],Q.clear(),cn=0,ln=/* @__PURE__ */ new Set}self.postMessage({load:!0,...Y&&We()?{messageInput:!0}:{}});return}if(!G||!Xt||!Zt)throw Error(`TeaVM compiler not loaded`);K?.close(),K=o(e=>self.postMessage({output:e}));let S=y===!0,C=Y&&Number.isSafeInteger(e.data.runId)?We():void 0,w=m(s,b),T=typeof b==`string`&&b?b:w.sourcePath;if(!Array.isArray(x)||!x.every(e=>e&&typeof e.path==`string`&&(typeof e.content==`string`||e.content instanceof Uint8Array)))throw Error(`Invalid Java workspace files`);let E=new TextDecoder(`utf-8`,{fatal:!0}),D=x.filter(e=>e.path.endsWith(`.java`)).map(e=>({path:e.path,content:typeof e.content==`string`?e.content:E.decode(e.content)})),O;if(C&&D.some(e=>e.content.includes(`System.in`))){let e=`wasm_idle_input`,t=[s,...D.map(e=>e.content)];for(;t.some(t=>t.includes(e));)e+=`_`;O=e}let k=e=>f(e,!!C,O),A=k(s),j=O?D.map(e=>k(e.content)):[],M=A.usesStdin?A:j.find(e=>e.usesStdin)??A,N=l===`trace`;if(C&&N&&(W=new vt(e.data.runId,()=>self.postMessage({javaDebug:{consumed:!0}}))),l&&l!==`none`&&!N)throw Error(`Java supports the trace debugger backend`);let ee=rn!==T||Z.length!==D.length||Z.some((e,t)=>e.path!==D[t]?.path||e.content!==D[t]?.content);if(M.usesStdin&&M.helperSourcePath&&(T===M.helperSourcePath||D.some(e=>e.path===M.helperSourcePath)))throw Error(`Java workspace conflicts with generated stdin helper: ${M.helperSourcePath}`);let P=d===!0&&Y&&!N&&D.length===0?JSON.stringify([s,T,M.stdinCacheKey]):void 0,F=P?Q.get(P):void 0;if(P&&F&&(Q.delete(P),Q.set(P,F),$t=s,en=M.stdinCacheKey,tn=F.mainClass,nn=F.formatter,q=F.wasm,J=F.module,X=F.diagnostics,rn=T,Z=[],an=!1,on=[]),$t!==s||an!==N||en!==M.stdinCacheKey||!F&&ee||!q){q=null,J=null,X=[],on=[],ln=new Set([T,...D.map(e=>e.path)].flatMap(e=>[e,e.split(`/`).pop()||e]));let e=A.transformedCode,t=O?D.map((e,t)=>({...e,content:j[t].transformedCode})):D,n,r=[];if(N){let{instrumentJavaDebugSource:i}=await import(`./chunks/ckZeTOMe.js`),a=[{path:T,content:s},...D],o;do o=crypto.randomUUID().replaceAll(`-`,``);while(a.some(e=>e.content.includes(o)||e.path.includes(o)));n=yt(`WasmIdleJavaDebug_${o}`,`wasm_idle_debug_${o}`,!!C);let c=[];for(let e of a){if(e.path!==T&&!e.path.endsWith(`.java`)){c.push(e);continue}let t=i(e.content,e.path,n.qualifiedName),a=new Uint8Array(await crypto.subtle.digest(`SHA-256`,new TextEncoder().encode(e.content)));r.push({path:e.path,sourceContentSha256:[...a].map(e=>e.toString(16).padStart(2,`0`)).join(``),lineCount:e.content.trimEnd().split(/\r\n|\r|\n/).length,locations:t.locations}),c.push({path:e.path,content:t.code})}e=k(c[0].content).transformedCode,t=c.slice(1).map(e=>O?{...e,content:k(e.content).transformedCode}:e)}if(O){let n=/* @__PURE__ */ new Set;e=u(e,n),t=t.map(e=>({...e,content:u(e.content,n)}))}let i=[],a=[],o=!1,c=G.onDiagnostic(e=>{let t=e.severity?String(e.severity).toLowerCase():`error`,n=e.fileName?`${e.fileName}:${e.lineNumber||0}${e.columnNumber?`:${e.columnNumber}`:``}`:`TeaVM`;if(i.push(`${n}: ${t}: ${e.message}`),o)return;let r=e.fileName?String(e.fileName):null;if(r&&!ln.has(r))return;let s={diagnostic:{fileName:r,lineNumber:Number(e.lineNumber)||1,columnNumber:Number(e.columnNumber)||1,severity:t===`warning`?`warning`:t===`other`?`other`:`error`,message:String(e.message||``)}};a.push(s),self.postMessage(s)}),l=()=>{if(typeof c==`function`){c();return}c?.destroy?.()};G.clearSourceFiles?.(),G.clearInputClassFiles?.(),G.clearOutputFiles?.(),C&&(M.usesStdin||N)&&G.addSourceFile(`org/teavm/interop/Import.java`,`package org.teavm.interop;
import java.lang.annotation.*;
@Retention(RetentionPolicy.RUNTIME) @Target(ElementType.METHOD)
public @interface Import { String module(); String name(); }
`),G.addSourceFile(T,e);for(let e of t)G.addSourceFile(e.path,e.content);if(n&&G.addSourceFile(n.sourceFileName,n.source),M.usesStdin&&M.helperSourcePath&&M.helperSource&&(G.addSourceFile(M.helperSourcePath,M.helperSource),ln.add(M.helperSourcePath),ln.add(M.helperSourcePath.split(`/`).pop()||M.helperSourcePath)),!G.compile())throw l(),Error(i.join(`
`)||`TeaVM javac compilation failed`);let d=Array.from(G.detectMainClasses());if(d.length!==1)throw l(),Error(d.length===0?`Main method not found`:`Multiple main methods found`);let f=d[0].replaceAll(`/`,`.`),p=Array.from(G.listOutputFiles()),m;try{m=Ue(new Uint8Array(G.getOutputFile(`${f.replaceAll(`.`,`/`)}.class`)))}catch(e){throw l(),e}let g=h(f,[s,...D.map(e=>e.content),M.helperSource||``],p,m);for(let e of p)e.endsWith(`.class`)&&G.addClassFile(e,G.getOutputFile(e));G.clearSourceFiles(),G.addSourceFile(g.sourceFileName,g.source),G.addSourceFile(g.formatterSourceFileName,g.formatterSource);let _;try{o=!0,_=G.compile()}finally{o=!1}if(!_)throw l(),Error(i.join(`
`)||`Java exception bridge compilation failed`);let v=G.generateWebAssembly({outputName:`app`,mainClass:g.mainClass});if(l(),!v)throw Error(i.join(`
`)||`TeaVM WebAssembly generation failed`);let y=new Uint8Array(G.getWebAssemblyOutputFile(`app.wasm`)),b=Y?await WebAssembly.compile(y,{builtins:[`js-string`]}):null;if($t=s,en=M.stdinCacheKey,tn=f,nn=g.formatExport,q=y,J=b,rn=T,Z=D.map(e=>({...e})),an=N,on=r,X=a,P&&b){let e=y.byteLength+P.length*2+JSON.stringify(a).length*2;if(e<=sn){for(;Q.size>=8||cn+e>sn;){let e=Q.keys().next().value;cn-=Q.get(e).bytes,Q.delete(e)}Q.set(P,{wasm:y,module:b,mainClass:f,formatter:g.formatExport,diagnostics:a,bytes:e}),cn+=e}}}else for(let e of X)self.postMessage(e);if(c){self.postMessage({results:!0});return}let te=Yt.forRun(S?v:void 0,r,e.data.runId),ne=p(v,S,()=>{$(),fn();let e=te();if(e instanceof Promise)throw Error(`TeaVM read stdin outside its suspension point`);return e}),I=globalThis,re=I.window,ie=Object.prototype.hasOwnProperty.call(I,`wasmIdleJavaStdin`),ae=I.wasmIdleJavaStdin,oe=Object.prototype.hasOwnProperty.call(I,`wasmIdleJavaOutput`),se=I.wasmIdleJavaOutput,ce=Object.prototype.hasOwnProperty.call(I,`wasmIdleJavaDebug`),le=I.wasmIdleJavaDebug,L=Error,ue=Object.getOwnPropertyDescriptor(L,`stackTraceLimit`);I.window=I,I.wasmIdleJavaStdin=ne,I.wasmIdleJavaOutput={flush:()=>K?.flush()};try{if(N){if(!g)throw Error(`Java debugger command transport is missing`);typeof L.stackTraceLimit==`number`&&(L.stackTraceLimit=1/0),I.wasmIdleJavaDebug=Ct(on,{activePath:T,debugPath:g.sourcePath,breakpoints:g.breakpoints??[],sourceBreakpoints:g.sourceBreakpoints,pauseOnEntry:g.pauseOnEntry!==!1},(e,t)=>{e.type===`pause`&&($(),fn()),self.postMessage({javaDebug:{event:e,stopId:t}})},e=>(e||K?.flushIfDue(),W?W.read(e):St(g.buffer,e,()=>self.postMessage({javaDebug:{consumed:!0}}),`Java`)),e=>self.postMessage({javaDebug:{response:e}}))}let e=C&&(M.usesStdin||N)?_t():void 0,t=await Xt(J??q,{installImports(t){t.teavmConsole.putcharStdout=pn,t.teavmConsole.putcharStderr=mn,C&&e&&(e.install(t),t.wasm_idle={waitStdin:new C.Suspending(()=>($(),ne.waitForInput(te))),pollDebug:new C.Suspending(()=>W?.yieldIfDue()),waitDebug:new C.Suspending(()=>W?.wait())})},stackDeobfuscator:{enabled:!0,path:Zt,infoLocation:`embedded`}});self.postMessage({progress:{kind:`ready`,state:`running`,reason:`started`,label:`Java program started`}});try{e?await e.run(t.exports.main,_):t.exports.main(_)}catch(e){let n;try{n=t.exports[nn](e)}catch{}throw typeof n==`string`&&n?Error(n):e}$(),fn(),self.postMessage({results:!0,mainClass:tn})}finally{ne.dispose(),oe?I.wasmIdleJavaOutput=se:delete I.wasmIdleJavaOutput,ce?I.wasmIdleJavaDebug=le:delete I.wasmIdleJavaDebug,ue?Object.defineProperty(L,"stackTraceLimit",ue):Reflect.deleteProperty(L,`stackTraceLimit`),ie?I.wasmIdleJavaStdin=ae:delete I.wasmIdleJavaStdin,re===void 0?Reflect.deleteProperty(I,`window`):I.window=re}}catch(e){$(),fn(),self.postMessage({error:e instanceof Error?e.message:String(e)})}finally{W=void 0,K?.close(),K=null}});