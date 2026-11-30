#!/usr/bin/env node

// This is an acceptance test of a real producer bundle, not a fixture compiler.
// Compilation happens in a Chromium Worker. Only the known test programs below
// are executed by the Linux host; the browser never executes an x86 instruction.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { executionCommand } from './verify-x86-cross-native.mjs';

const repoRoot = fileURLToPath(new URL('../', import.meta.url));
const argv = process.argv.slice(2);
const requireStacktrace = argv[0] === '--require-stacktrace';
if (requireStacktrace) argv.shift();
if (argv.includes('--help')) {
	console.log('Usage: node scripts/verify-x86-cross-clang.mjs [--require-stacktrace] /path/to/cross-toolchain.v1.json [output-directory]\n\nBuild @wasm-idle/core and @wasm-idle/llvm-core first. Requires a real wasm-llvm x86-64 bundle and installed Chromium.\nOn Linux x64, also verifies the generated programs with stdin/stdout. Install qemu-user when the execution host lacks a requested SIMD profile.');
	process.exit(0);
}
if (argv.length < 1 || argv.length > 2) throw new Error('Expected a producer manifest path and optional fresh output directory; see --help');

const manifestPath = await fs.realpath(path.resolve(argv[0]));
const bundleRoot = path.dirname(manifestPath);
const manifestBytes = await fs.readFile(manifestPath);
const manifestSha256 = createHash('sha256').update(manifestBytes).digest('hex');
JSON.parse(manifestBytes); // Reject an invalid input before starting Chromium.
const output = path.resolve(argv[1] || `out/x86-clang-qualification-${Date.now()}`);
await fs.mkdir(output, { recursive: true });
if ((await fs.readdir(output)).length) throw new Error(`Output directory must be empty: ${output}`);

const cases = [
	{
		name: 'c-stdin', language: 'c', emit: 'executable', cpu: 'x86-64',
		code: '#include <stdio.h>\nint main(void) { long long a, b; if (scanf("%lld%lld", &a, &b) != 2) return 2; printf("%lld\\n", a + b); }\n',
		stdin: '123456789 987654321\n', stdout: '1111111110\n'
	},
	{
		name: 'c-libm-stdin', language: 'c', emit: 'executable', cpu: 'x86-64',
		code: '#include <stdio.h>\n#include <math.h>\nint main(void) { double x; if (scanf("%lf", &x) != 1) return 2; printf("%.6f\\n", sin(x)); }\n',
		stdin: '0.5\n', stdout: '0.479426\n'
	},
	{
		name: 'cpp-pbds-stdin', language: 'cpp', emit: 'executable', cpu: 'x86-64',
		code: String.raw`#include <bits/stdc++.h>
#include <ext/pb_ds/assoc_container.hpp>
#include <ext/pb_ds/tree_policy.hpp>
using namespace __gnu_pbds;
int main() {
  tree<int, null_type, std::less<int>, rb_tree_tag, tree_order_statistics_node_update> values;
  int n, x; if (!(std::cin >> n)) return 2;
  while (n--) { std::cin >> x; values.insert(x); }
  if (values.size() != 4) return 3;
  try { throw std::runtime_error("expected"); }
  catch (const std::exception &e) { if (std::string(e.what()) != "expected") return 4; }
  std::cout << *values.find_by_order(2) << ' ' << values.order_of_key(7) << '\n';
}
`,
		stdin: '5\n2 9 7 2 5\n', stdout: '7 2\n'
	},
	{
		name: 'cpp-stacktrace', language: 'cpp', standard: 'c++23', emit: 'executable', cpu: 'x86-64',
		code: `#include <cstdio>
#if __has_include(<version>)
#include <version>
#endif
#if defined(__cpp_lib_stacktrace) && __cpp_lib_stacktrace >= 202011L
#include <stacktrace>
int main() { if (std::stacktrace::current().empty()) return 1; std::puts("trace"); }
#else
#pragma message("qualification: __cpp_lib_stacktrace unavailable")
int main() {}
#endif
`,
		stdin: '', stdout: 'trace\n'
	},
	{
		name: 'gnu89-inline', language: 'c', standard: 'gnu89', emit: 'executable', cpu: 'x86-64',
		code: 'inline int twice(int n) { return n * 2; } int (*pick)(int) = twice; int main(void) { return pick(5) != 10; }',
		stdin: '', stdout: ''
	},
	{
		name: 'c2y-countof', language: 'c', standard: 'c2y', emit: 'executable', cpu: 'x86-64',
		code: 'static int values[3]; int main(void) { return _Countof(values) != 3; }',
		stdin: '', stdout: ''
	},
	{
		name: 'cpp26-pack-indexing', language: 'cpp', standard: 'c++26', emit: 'executable', cpu: 'x86-64',
		code: 'template<class... T> using First = T...[0]; static_assert(__is_same(First<int, char>, int)); int main() {}',
		stdin: '', stdout: ''
	},
	...['c', 'cpp'].map((language) => ({
		name: `${language}-atomic-pair-stdin`, language, emit: 'executable', cpu: 'x86-64',
		code: `#include <stdio.h>
typedef struct { long long first, second; } Pair;
${language === 'c' ? '#include <stdatomic.h>\nstatic _Atomic(Pair) pair;' : '#include <atomic>\nstatic std::atomic<Pair> pair;'}
int main(void) {
  Pair input;
  if (scanf("%lld%lld", &input.first, &input.second) != 2) return 1;
  atomic_store(&pair, input);
  Pair output = atomic_load(&pair);
  printf("%lld %lld\\n", output.first, output.second);
}
`,
		stdin: '5000000000 -7000000000\n', stdout: '5000000000 -7000000000\n'
	})),
	{
		name: 'v3-simd-execution', language: 'c', emit: 'executable', cpu: 'x86-64-v3',
		code: await fs.readFile(new URL('../packages/gcc/test/cpu-profiles/fixtures/simd-run.c', import.meta.url), 'utf8'),
		stdin: '1 2 3 4 5 6 7 8\n', stdout: '2 2\n4 5\n6 10\n8 17\n10 26\n12 37\n14 50\n16 65\n'
	},
	...['assembly', 'object'].map((emit) => ({
		name: `avx2-${emit}`, language: 'c', emit, cpu: 'x86-64-v3',
		code: String.raw`#include <immintrin.h>
#if defined(__PIE__) || defined(__PIC__)
#error The static x86 profile must also apply to object and assembly output
#endif
__attribute__((noinline)) void add8(const int *a, const int *b, int *out) {
  __asm__ volatile("# raw byte: \xff");
  __m256i x = _mm256_loadu_si256((const __m256i *)a);
  __m256i y = _mm256_loadu_si256((const __m256i *)b);
  _mm256_storeu_si256((__m256i *)out, _mm256_add_epi32(x, y));
}
`
	}))
];

const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'wasm-idle-cross-clang-'));
let server;
let browser;
const report = { schemaVersion: 1, manifestSha256, host: `${process.platform}-${process.arch}`, cases: [], success: false };
try {
	const entryPoint = fileURLToPath(import.meta.resolve('@wasm-idle/llvm-core/cross-clang'));
	const coreEntryPoint = fileURLToPath(import.meta.resolve('@wasm-idle/core'));
	for (const entry of [coreEntryPoint, entryPoint]) {
		await fs.access(entry).catch(() => {
			throw new Error(`Missing ${entry}. Build @wasm-idle/core and @wasm-idle/llvm-core before qualification.`);
		});
	}
	report.consumerModule = path.relative(repoRoot, entryPoint).split(path.sep).join('/');
	const [{ createServer }, { chromium }, { resolveChromiumExecutable }] = await Promise.all([
		import('vite'), import('playwright-core'), import('./rust-browser-probe-lib.mjs')
	]);
	server = await createServer({
		configFile: false,
		root: repoRoot,
		cacheDir: path.join(temporary, 'vite'),
		logLevel: 'error',
		optimizeDeps: { noDiscovery: true, include: ['@bjorn3/browser_wasi_shim'] },
		resolve: { alias: [{ find: /^@wasm-idle\/core$/, replacement: coreEntryPoint }] },
		server: { host: '127.0.0.1', port: 0, fs: { allow: [repoRoot] } },
		plugins: [{
			name: 'cross-clang-qualification',
			configureServer(vite) {
				vite.middlewares.use(async (request, response, next) => {
					const url = new URL(request.url || '/', 'http://localhost');
					if (url.pathname === '/cross-probe') {
						response.setHeader('Content-Type', 'text/html');
						response.end('<!doctype html><title>x86 cross compiler qualification</title>');
						return;
					}
					if (!url.pathname.startsWith('/cross-bundle/')) return next();
					try {
						const relative = decodeURIComponent(url.pathname.slice('/cross-bundle/'.length));
						const file = await fs.realpath(path.resolve(bundleRoot, relative));
						if (!file.startsWith(bundleRoot + path.sep) || !(await fs.stat(file)).isFile()) throw new Error('Invalid bundle asset path');
						response.setHeader('Content-Type', file.endsWith('.wasm') ? 'application/wasm' : 'application/octet-stream');
						const stream = createReadStream(file);
						stream.on('error', () => response.destroy());
						stream.pipe(response);
					} catch {
						response.statusCode = 404;
						response.end('Bundle asset not found');
					}
				});
			}
		}]
	});
	await server.listen();
	const address = server.httpServer.address();
	assert(address && typeof address === 'object');
	const origin = `http://127.0.0.1:${address.port}`;
	browser = await chromium.launch({
		headless: true,
		executablePath: await resolveChromiumExecutable(process.env.WASM_IDLE_CHROMIUM_EXECUTABLE || '')
	});
	const page = await browser.newPage();
	await page.goto(`${origin}/cross-probe`);
	report.browser = await browser.version();
	const { results, identity } = await page.evaluate(async ({ manifestUrl, manifestSha256, cases, consumerUrl }) => {
		const workerCode = `
import { createCrossClangCompiler } from ${JSON.stringify(consumerUrl)};
self.onmessage = async ({ data }) => {
  let compiler;
  try {
    compiler = await createCrossClangCompiler({ manifestUrl: data.manifestUrl, manifestSha256: data.manifestSha256 });
    const results = [];
    for (const fixture of data.cases) {
      const start = performance.now();
      const result = compiler.compile({ code: fixture.code, language: fixture.language, standard: fixture.standard, cpu: fixture.cpu, emit: fixture.emit, optimization: '2' });
      let encodedArtifact;
      if (result.artifact) {
        // CDP serializes each numeric array element separately. Keep static ELF
        // binaries compact when returning the whole qualification suite to Node.
        const { bytes, ...metadata } = result.artifact;
        const url = new FileReaderSync().readAsDataURL(new Blob([bytes]));
        encodedArtifact = { ...metadata, bytesBase64: url.slice(url.indexOf(',') + 1) };
      }
      results.push({ name: fixture.name, ...result, artifact: encodedArtifact, elapsedMs: performance.now() - start });
    }
    // A failed compilation after a successful one must not expose old output.
    const invalid = compiler.compile({ code: 'int main( {', language: 'c' });
    if (invalid.exitCode === 0 || invalid.artifact) throw new Error('Failed compilation published an artifact');
    self.postMessage({ results, identity: compiler.identity });
  } catch (error) { self.postMessage({ error: String(error?.stack || error) }); }
  finally { compiler?.dispose(); }
};`;
		const url = URL.createObjectURL(new Blob([workerCode], { type: 'text/javascript' }));
		const worker = new Worker(url, { type: 'module' });
		try {
			return await new Promise((resolve, reject) => {
				const timer = setTimeout(() => reject(new Error('Cross compiler worker timed out after 10 minutes')), 600_000);
				worker.onmessage = ({ data }) => { clearTimeout(timer); data.error ? reject(new Error(data.error)) : resolve(data); };
				worker.onerror = (event) => { clearTimeout(timer); reject(new Error(event.message)); };
				worker.postMessage({ manifestUrl, manifestSha256, cases });
			});
		} finally { worker.terminate(); URL.revokeObjectURL(url); }
	}, { manifestUrl: `${origin}/cross-bundle/${encodeURIComponent(path.basename(manifestPath))}`, manifestSha256, cases, consumerUrl: `${origin}/${report.consumerModule}` });
	report.identity = identity;
	assert.equal(identity.manifestSha256, manifestSha256);
	for (const [index, result] of results.entries()) {
		const fixture = cases[index];
		assert.equal(result.name, fixture.name);
		assert.equal(result.exitCode, 0, `${fixture.name}: ${result.stderr}`);
		assert(result.artifact, `${fixture.name}: no output artifact`);
		if (fixture.name === 'cpp-stacktrace' && result.stderr.includes('qualification: __cpp_lib_stacktrace unavailable')) {
			assert(!requireStacktrace, 'The pinned GNU library must support C++23 stacktrace');
			report.cases.push({ name: fixture.name, status: 'skipped', reason: 'The selected GNU library does not advertise __cpp_lib_stacktrace' });
			continue;
		}
		assert.equal(result.artifact.target, 'x86_64-unknown-linux-gnu');
		assert.equal(result.artifact.cpu, fixture.cpu);
		const bytes = Buffer.from(result.artifact.bytesBase64, 'base64');
		const extension = fixture.emit === 'assembly' ? '.s' : fixture.emit === 'object' ? '.o' : '.elf';
		const artifactPath = path.join(output, fixture.name + extension);
		await fs.writeFile(artifactPath, bytes, { mode: 0o700 });
		if (fixture.emit === 'assembly') {
			if (process.platform === 'linux' && process.arch === 'x64') {
				const assembled = spawnSync('as', ['--64', '-o', path.join(temporary, 'roundtrip.o'), artifactPath], { encoding: 'utf8', timeout: 10_000 });
				assert.ifError(assembled.error);
				assert.equal(assembled.status, 0, assembled.stderr);
			}
			assert.match(bytes.toString(), /\bvpaddd\b/);
			assert.match(bytes.toString(), /\bymm\d+\b/);
			assert(bytes.includes(Buffer.from('# raw byte: \xff', 'latin1')), 'GNU assembly must preserve the inline comment byte');
		} else {
			assert.equal(bytes.subarray(0, 7).toString('hex'), '7f454c46020101');
			assert.equal(bytes.readUInt16LE(18), 62, 'ELF machine must be x86-64');
			assert.equal(bytes.readUInt16LE(16), fixture.emit === 'object' ? 1 : 2);
		}
		let nativeRun = 'not-applicable';
		let executionMode;
		let objectDisassembly = 'not-applicable';
		if (fixture.emit === 'object') {
			if (process.platform === 'linux' && process.arch === 'x64') {
				const disassembly = spawnSync('objdump', ['-d', artifactPath], { encoding: 'utf8', timeout: 10_000, maxBuffer: 1024 * 1024 });
				assert.ifError(disassembly.error);
				assert.equal(disassembly.status, 0, disassembly.stderr);
				assert.match(disassembly.stdout, /\bvpaddd\b/);
				assert.match(disassembly.stdout, /\bymm\d+\b/);
				objectDisassembly = 'passed';
			} else objectDisassembly = 'requires-linux-x64-objdump';
		}
		if (fixture.emit === 'executable') {
			if (process.platform === 'linux' && process.arch === 'x64') {
				const runner = executionCommand(artifactPath, fixture.cpu);
				executionMode = runner.mode;
				const execution = spawnSync(runner.command, runner.args, { input: fixture.stdin, encoding: 'utf8', timeout: 10_000, maxBuffer: 1024 * 1024 });
				assert.ifError(execution.error);
				assert.equal(execution.status, 0, execution.stderr);
				assert.equal(execution.stdout, fixture.stdout);
				nativeRun = 'passed';
			} else nativeRun = 'requires-linux-x64';
		}
		report.cases.push({ name: fixture.name, cpu: fixture.cpu, format: result.artifact.format, bytes: bytes.length,
			sha256: createHash('sha256').update(bytes).digest('hex'), elapsedMs: result.elapsedMs, nativeRun, executionMode, objectDisassembly });
	}
	report.success = true;
	report.qualification = report.cases.some((entry) => entry.nativeRun === 'requires-linux-x64') ? 'browser-compilation-only' : 'browser-compilation-and-native-io';
} catch (error) {
	report.error = String(error?.stack || error);
	process.exitCode = 1;
} finally {
	await browser?.close();
	await server?.close();
	await fs.rm(temporary, { recursive: true, force: true });
	await fs.writeFile(path.join(output, 'qualification.json'), `${JSON.stringify(report, null, 2)}\n`);
	console.log(JSON.stringify({ success: report.success, output, ...(report.error ? { error: report.error } : {}) }));
}
