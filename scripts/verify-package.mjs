import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { build, createLogger } from 'vite';
import lspManifest from '../packages/lsp/package.json' with { type: 'json' };

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
/** @type {Array<[string, string]>} */
const packages = [
	['container', 'packages/container'],
	['core', 'packages/core'],
	['debug', 'packages/debug'],
	['gcc', 'packages/gcc'],
	['llvm-core', 'packages/llvm-core'],
	['lsp', 'packages/lsp'],
	['node', 'packages/node'],
	['react', 'packages/react'],
	['svelte', 'packages/svelte'],
	['terminal', 'packages/terminal'],
	['unkernel', 'packages/unkernel'],
	['vue', 'packages/vue'],
	['wasm-idle', '.']
];

const MiB = 1024 * 1024;
// Advance this registry date when qualifying a new dependency baseline for the size budgets.
// The JSPI release caps cover measured pinned clean installs, rounded to KiB with 1 KiB of headroom.
const INSTALL_BUDGET_REGISTRY_DATE = '2026-11-19T00:30:25Z';
// The license updates add 1,074 bytes per scoped package except container, which already shipped MIT.
// Root package notices, README, manifest and LICENSE add 5,199 bytes. The install caps include
// these packed deltas relative to the pinned measurements from CI job 147592035273.
// Haskell extraction buffering adds 128 bytes to the root worker and 2,335 bytes to llvm-core.
// CI job 147978220567 measured 8,051,848 root bytes before the 277-byte truncation fix.
// Clean production installs of the JSPI packages use the same registry cutoff and
// dependency limits. Core now ships both WASI host and JSPI helpers. LLVM keeps
// its original JSPI import path through a re-export.

/**
 * @typedef {{ maxBytes: number; maxFiles: number; maxPackages: number }} InstallBudget
 * @typedef {{ name: string; budget: InstallBudget }} InstallBudgetScenario
 * @typedef {InstallBudgetScenario & {
 *   packageNames: string[];
 *   absentPackageNames?: string[];
 *   imports: string[];
 *   browserImports?: string[];
 *   typeCheck?: string;
 * }} InstallScenario
 * @typedef {{ bytes: number; files: number }} DirectoryMeasurement
 * @typedef {{ bytes: number; files: number; name: string }} InstallBudgetContributor
 * @typedef {InstallBudgetContributor & {
 *   instances: number;
 *   packageName: string;
 * }} PackageContributor
 * @typedef {{ bytes: number; files: number; packages: number }} InstallMeasurement
 * @typedef {{ path: string }} NpmPackFile
 * @typedef {{ files: NpmPackFile[]; unpackedSize: number }} NpmPackDryRun
 */

/** @type {InstallScenario[]} */
export const scenarios = [
	{
		name: 'wasm-idle root install',
		packageNames: ['wasm-idle', '@wasm-idle/core', '@wasm-idle/llvm-core'],
		// Java debugger modules share a bundled upstream parser and complete notices.
		// Includes pinned SIMD headers/notices and the Ruby debugger preview module.
		// Main includes Ruby preview, Python compiler and the cross compiler in 751 files.
		// Three shared core helpers add six JavaScript/declaration files; GCC stays separate.
		// The Zig debug asset/bitcode helper ships one JavaScript/declaration pair.
		// Python debug setup and Zig value formatting add two more such pairs.
		// Scala adds 20 adapter/Worker/declaration/license files; assets remain external.
		// Lazy receipt lookup adds three core JavaScript/declaration pairs (789 files measured).
		// Java 25 adds one bytecode reader JavaScript/declaration pair; ASM is bundled rather than installed.
		// The measured 7,405,837-byte / 791-file install needs 1 KiB above the previous byte cap.
		// Picat packed root/core deltas are 16,284 + 1,109 bytes and six files.
		// Add 17 KiB / six files for its adapter, assets and profile; runtime payloads stay external.
		// Cumulative Squirrel, Wren, PARI/GP and WASI memory limits add another 27 KiB/12 files.
		// Python snapshot startup adds its snapshot cache and builder modules (15,364 bytes / 4 files measured in CI).
		// The core runtime Wasm module lookup adds one JavaScript/declaration pair (1,950 bytes / 2 files measured in CI).
		// C/C++ startup prefetch adds 595 bytes to the existing llvm-core runtime (measured in CI).
		// Container prewarm adds owner and binding wiring: 6,339 bytes measured in CI, no files.
		// Persistent runtime caching for Go, .NET, PHP and PostgreSQL adds two worker JavaScript/declaration pairs (9,768 bytes / 4 files measured in CI).
		// Container PCH persistence and background builds add 8,808 bytes to two container modules (svelte-package output), no files.
		// The Go worker's fmt-build preload and the in-flight write map add 2,568 bytes; allow 3 KiB.
		// Refreshing the release lock adds 21,831 packed core bytes; the root install measures 7,623,703 bytes.
		// Owned Clang outputs and serialized workspace reconciliation add 3,590 bytes; measured install: 7,627,293 bytes.
		// Round to the next KiB while retaining the existing file and package limits.
		// Bash terminal capabilities and EOF handling add 2,377 installed bytes.
		// Cross-project reconciliation and cancellable terminal ownership measure 7,644,207 installed bytes (865 files).
		// Serializing Bash prompt and directory requests adds 1,289 bytes. The root install measures 7,645,519 bytes.
		// Linking workspace sources with per-input Clang modes measures 7,652,352 bytes.
		// Filename inference for the active tab measures 7,653,149 bytes with the same files.
		// The PHP and Ruby worker helpers add four files. The root install measures 7,651,041 bytes.
		// The x86 Clang changes add 2,201 bytes. CI measures 7,654,830 installed bytes.
		// The Clang host, shared cancellation helper and UTF-8 paths add 4,956 bytes and two JS/declaration pairs.
		// Cross Clang workspace and tool handling add 1,614 installed bytes.
		// Checking directory traversal in the Clang host adds 1,705 installed bytes.
		// The x86 Clang working file and shared ELF check bring the root install to 7,670,047 bytes / 877 files.
		// The packed x86 SDKs bring this install to 7,672,107 bytes.
		// The worker and WASI fixes measure 7,673,354 bytes in the pinned root install.
		// SDK 1.6.0 measures 7,730,053 bytes and 887 files in the pinned root install.
		// The private debugger flow-control update measures 8,041,780 pinned root bytes.
		// With nested LLVM calls, the pinned install measures 8,106,009 bytes in 952 files.
		// Teal, Coconut, jq and MiniZinc root installs measure 18,717 + 14,755 + 4,062 + 23,459 bytes over main in CI
		// (24 files); the three jq runtime lock entries add about 600 more. Round the 8,168,672-byte projection up with 2 KiB of headroom.
		// PureScript and Rattle each add three JS/declaration pairs and asset receipts.
		// Minified modules reduce the pinned install to 5,943,790 bytes. Keep 2 KiB of headroom.
		// This includes the Elixir receipts and the Haskell workspace helper that two Workers import.
		// Blood adds three JS/declaration pairs and seven asset receipts. The root install measures 5,959,666 bytes.
		// The seven clang/operators JS/declaration pairs measure 139,222 compacted bytes.
		// Include the manifest, docs and preamble option in a 137 KiB increment. WABT is optional.
		// Linux CPython folding adds a JS/declaration pair and documentation. Allow 9 KiB for the 6,108,738-byte install.
		budget: { maxBytes: 6111232, maxFiles: 1026, maxPackages: 6 },
		absentPackageNames: [
			'wabt',
			'@katana-project/asm',
			'java-parser',
			'chevrotain',
			'chevrotain-allstar',
			'lodash',
			'lodash-es',
			'@lezer/rust',
			'@wasm-idle/container',
			'@wasm-idle/debug',
			'@wasm-idle/gcc',
			'@wasm-idle/lsp',
			'@wasm-idle/terminal',
			'@xterm/xterm',
			'monaco-editor',
			'svelte'
		],
		browserImports: ['wasm-idle', '@wasm-idle/llvm-core', '@wasm-idle/llvm-core/cross-clang'],
		imports: [
			"await import('@wasm-idle/core');",
			"await import('@wasm-idle/llvm-core/core/gcc-compat');",
			"await import('@wasm-idle/llvm-core/debug');",
			"const operators = await import('@wasm-idle/llvm-core/clang/operators');",
			"if (typeof operators.recordClangOperators !== 'function') throw new Error('Missing packaged operator debugger');",
			"const crossClang = await import('@wasm-idle/llvm-core/cross-clang');",
			"if (typeof crossClang.createCrossClangCompiler !== 'function' || typeof crossClang.parseCrossClangManifest !== 'function') throw new Error('Missing packaged x86 cross compiler API');",
			"await (await import('node:assert/strict')).default.rejects(import('@wasm-idle/llvm-core/gcc'), { code: 'ERR_PACKAGE_PATH_NOT_EXPORTED' });",
			"if (!import.meta.resolve('wasm-idle').endsWith('/wasm-idle/dist/index.js')) throw new Error('wasm-idle import export did not resolve');",
			"const lean = await import(new URL('./playground/lean4Assets.js', import.meta.resolve('wasm-idle')));",
			"if (typeof lean.preflightLean4RuntimeAssets !== 'function') throw new Error('Packaged Lean runtime asset API is missing');",
			"const { selectJavaMainInvocation } = await import(new URL('./playground/javaMain.js', import.meta.resolve('wasm-idle')));",
			"if (typeof selectJavaMainInvocation !== 'function') throw new Error('Packaged Java entry point reader is missing');",
			"const { instrumentJavaDebugSource } = await import(new URL('./playground/javaDebugSource.js', import.meta.resolve('wasm-idle')));",
			"const captured = instrumentJavaDebugSource('class Main { void run() { int value = 7; value++; } }', 'Main.java', 'debug.Bridge');",
			"if (!captured.locations.length || !captured.code.includes('debug.Bridge.capture(value)')) throw new Error('Packaged Java source hooks failed');",
			"const { buildJavaDebugEvaluationProgram } = await import(new URL('./playground/worker/javaDebugEvaluator.js', import.meta.resolve('wasm-idle')));",
			"const evaluation = buildJavaDebugEvaluationProgram({ expression: 'value + 5', bindings: [{ name: 'value', type: 'int', value: '7' }] });",
			"if (evaluation.args[0] !== '7' || !evaluation.code.includes('value + 5')) throw new Error('Packaged Java expression generation failed');",
			"let rejectedMutation = false; try { buildJavaDebugEvaluationProgram({ expression: 'value++', bindings: [{ name: 'value', type: 'int', value: '7' }] }); } catch { rejectedMutation = true; }",
			"if (!rejectedMutation) throw new Error('Packaged Java mutation guard failed');",
			"const javaNotices = await (await import('node:fs/promises')).readFile(new URL('./playground/java-debug-notices.txt', import.meta.resolve('wasm-idle')), 'utf8');",
			"if (!javaNotices.includes('java-parser@3.0.1') || !javaNotices.includes('Apache License') || !javaNotices.includes('@katana-project/asm@0.25.4')) throw new Error('Packaged Java parser notices are missing');"
		]
	},
	{
		name: '@wasm-idle/gcc install',
		packageNames: ['@wasm-idle/gcc', '@wasm-idle/core'],
		// WASI adds eight GCC JavaScript/declaration files and the pinned, 26-file shim.
		// ABI/SIMD checks add 14,739 installed bytes without new files or dependencies.
		// The measured 2,628,057-byte install needs 7 KiB above the previous cap.
		// Shared read-only sysroot storage adds two files within an 11 KiB allowance.
		// PCH support adds 8,315 installed bytes; reserve a further 9 KiB.
		// In-memory preopens measure 2,667,183 bytes / 180 files / four packages.
		// Raise only the byte limit by the minimum 25 KiB; dependencies stay unchanged.
		// Explicit link inputs measure 2,704,716 bytes / 182 files / four packages.
		// The additional 37,533 bytes require 37 KiB; the two helper files fit the cap.
		// RTTI contracts measure 2,709,792 bytes / 182 files / four packages with exact
		// locked dependencies. The 4,384-byte overflow requires only another 5 KiB.
		// Coverage contracts measure 2,721,254 bytes / 182 files / four packages.
		// The 10,726-byte overflow requires another 11 KiB; no files/dependencies are added.
		// Debug contracts measure 2,723,557 bytes / 182 files / four packages.
		// The 2,235-byte delta needs 3 KiB, retaining 1,307 bytes of measured headroom.
		// Integrating main's lazy receipt lookup and #358/#361 adds 6,907 bytes and six files.
		// The combined 2,730,464-byte / 188-file install needs another 7 KiB to retain
		// at least 1 KiB of headroom (1,568 bytes); dependencies remain unchanged.
		// C++26 debugger contracts measure 2,734,175 bytes / 188 files / four packages.
		// Another 4 KiB covers the 2,143-byte overflow and retains 1,953 bytes of headroom.
		// Relaxed SIMD contracts measure 2,743,076 bytes with the same files/dependencies.
		// Another 8 KiB covers the 6,948-byte overflow and retains 1,244 bytes of headroom.
		// Atomic/shared-entry contracts measure 2,783,253 bytes / 192 files / four packages.
		// The minimum 39 KiB increase covers 38,933 bytes; the new Worker pair needs two more files.
		// TLS metadata/lifecycle/formatter/errno contracts measure 2,814,616 bytes / 194 files / four packages.
		// Another 30 KiB covers the 30,360-byte overflow; one metadata helper adds two files.
		// Modern EH admission/receipts/entry wrappers measure 2,832,075 bytes with the same files/dependencies.
		// Another 17 KiB covers the 17,099-byte overflow and retains 309 bytes of headroom.
		// Standard modules CI job 128326182518 measures 2,855,516 bytes / 196 files / four packages.
		// Another 23 KiB covers the 23,132-byte overflow with 420 bytes of headroom; BMIs stay external.
		// Picat CI job 133036878600 measures 2,856,625 bytes with unchanged files/dependencies.
		// The four-language core measures 1,619,555 bytes, a 3,193-byte increase.
		// GCC totals 2,858,709 bytes; a 3 KiB increase retains 299 bytes of headroom.
		// The core runtime Wasm module lookup adds one JavaScript/declaration pair (CI measures 2,862,838 bytes / 198 files).
		// Seven reviewed language metadata additions grow the shared core by 6,040 bytes.
		// Refreshed core receipts project a 2,895,848-byte GCC install; round to the next KiB.
		// The shared asset cancellation helper adds one JS/declaration pair.
		// The shared x86 ELF check adds one JavaScript/declaration pair.
		// The pinned JSPI install measures 2,979,890 bytes in 212 files.
		// Reference-driver compilation (CI job 150761504197) measures 2,990,296 bytes with the
		// same files/dependencies. Another 9 KiB covers the 8,408-byte overflow.
		// The reference precompiled header adds 3,939 bytes, projecting 2,994,235; round to the next KiB.
		// Streamed tool loading and its review fixes add 7,376 bytes, projecting 3,001,611; round to the next KiB.
		// Teal, Coconut, jq and MiniZinc grow the shared core by at most about 6 KiB (language metadata and lock entries); no files.
		// Allow 3 KiB for the PureScript and Rattle registry entries and shared delivery receipts.
		// The Aonohako job helper adds one JS/declaration pair. CI job 156191025419
		// measured 3,016,292 bytes in 214 files with the same four packages.
		// The type-i filesystem and diagnostic adapters add 11,621 unpacked bytes,
		// totaling 3,027,913 bytes. Headers and guest images stay external.
		// The optional sysroot reader adds 8,974 installed bytes and two files.
		// The pinned install now totals 3,036,887 bytes with no new dependencies.
		// Minified modules reduce the pinned install to 2,517,920 bytes. Keep 2 KiB of headroom.
		budget: { maxBytes: 2520064, maxFiles: 228, maxPackages: 4 },
		absentPackageNames: [
			'wasm-idle',
			'@wasm-idle/llvm-core',
			'@wasm-idle/container',
			'@wasm-idle/lsp',
			'monaco-editor',
			'svelte'
		],
		browserImports: ['@wasm-idle/gcc'],
		imports: [
			'let workers = 0, requests = 0;',
			"globalThis.Worker = class { constructor() { workers++; throw new Error('Unexpected Worker'); } };",
			"globalThis.fetch = () => { requests++; throw new Error('Unexpected runtime fetch'); };",
			"const gcc = await import('@wasm-idle/gcc');",
			"for (const name of ['createCrossGccCompiler', 'createCrossGccWorker', 'parseCrossGccManifest', 'createGccCompiler', 'createGccWorker', 'parseWasiGccManifest', 'inspectGccWasm', 'runGccWasiArtifact']) if (typeof gcc[name] !== 'function') throw new Error(`Missing packaged GCC API: ${name}`);",
			"const shim = await import('@bjorn3/browser_wasi_shim');",
			"if (typeof shim.WASI !== 'function') throw new Error('Missing packaged WASI execution shim');",
			"const shimManifest = JSON.parse(await (await import('node:fs/promises')).readFile(new URL('../package.json', import.meta.resolve('@bjorn3/browser_wasi_shim')), 'utf8'));",
			"if (shimManifest.version !== '0.4.2') throw new Error('GCC installed an unexpected WASI execution shim version');",
			"await (await import('node:fs/promises')).access(new URL('./worker-entry.js', import.meta.resolve('@wasm-idle/gcc')));",
			"if (workers || requests) throw new Error('GCC import started a Worker or fetched assets');"
		],
		typeCheck: `import { createCrossGccWorker, createGccWorker, type CrossGccCompileRequest, type CrossGccArtifact, type WasiGccCompileRequest, type WasiGccCompileResult, type WasiGccArtifact, type WasiGccWorker, type WasiGccManifest, type WasiGccCoverageNote, type WasiGccLinkProfile, type WasiGccLinkInputReceipt, type WasiGccLinkInput, type WasiGccLinkedInput, type WasiGccPreopen, type WasiGccFilesystemLimits, type WasiGccResultFile, type WasiGccRunOptions, type WasiGccRunResult } from '@wasm-idle/gcc';
const request: CrossGccCompileRequest = { code: 'int main() { return 0; }', language: 'cpp', cpu: 'x86-64', emit: 'executable' };
declare const artifact: CrossGccArtifact;
const compiler: 'gcc' = artifact.compiler;
const host: 'wasm32-emscripten' = artifact.compilerHost;
const target: 'x86_64-linux-gnu' = artifact.target;
const workerFactory: typeof createCrossGccWorker = createCrossGccWorker;
const wasiRequest: WasiGccCompileRequest = { code: 'int main() { return 0; }', language: 'cpp', cpu: 'wasm32', emit: 'executable', defines: ['ONLINE_JUDGE=1'], simd: true };
declare const wasiArtifact: WasiGccArtifact;
declare const wasiManifest: WasiGccManifest;
const wasiTarget: 'wasm32-wasi' = wasiArtifact.target;
const simdFeature: boolean | undefined = wasiArtifact.wasm?.features.simd128;
const simdCapability: boolean = wasiManifest.capabilities.simd;
const longDoubleCapability: boolean | undefined = wasiManifest.capabilities.longDouble;
const int128Capability: boolean | undefined = wasiManifest.capabilities.int128;
const rttiCapability: boolean = wasiManifest.capabilities.rtti;
const rttiRequest: WasiGccCompileRequest = { code: '', language: 'cpp', rtti: true };
const coverageCapability: boolean | undefined = wasiManifest.capabilities.coverage;
const coverageRequest: WasiGccCompileRequest = { code: '', language: 'c', coverage: true };
const debugCapability: boolean | undefined = wasiManifest.capabilities.debug;
const debugRequest: WasiGccCompileRequest = { code: '', language: 'c', debug: true, optimization: '0' };
const wasiWorkerFactory: () => Promise<WasiGccWorker> = () => createGccWorker({ target: 'wasm32-wasi', manifestUrl: 'https://example.invalid/gcc-manifest.json', manifestSha256: '0'.repeat(64) });
const preopens: readonly WasiGccPreopen[] = [{ path: '/work', readonly: false, directories: ['output'], files: [{ path: 'input.bin', contents: new Uint8Array([0, 255]) }, { path: 'input.txt', contents: 'hello' }] }];
const filesystemLimits: WasiGccFilesystemLimits = { maxEntries: 32, maxFileBytes: 1024, maxTotalBytes: 2048, maxPathBytes: 256, maxOpenFiles: 8 };
const runOptions: WasiGccRunOptions = { stdin: '42', preopens, filesystemLimits };
declare const wasiWorker: WasiGccWorker;
const execution: Promise<WasiGccRunResult> = wasiWorker.run(wasiArtifact, { ...runOptions, signal: new AbortController().signal });
const gccProfile: WasiGccLinkProfile = { target: 'wasm32-wasi', abi: 'wasm32-wasi-preview1', simd: false, compatibility: { kind: 'gcc-bundle', manifestSha256: '0'.repeat(64), sysrootSha256: '1'.repeat(64) } };
const knownCProfile: WasiGccLinkProfile = { ...gccProfile, language: 'c' };
const cppRttiProfile: WasiGccLinkProfile = { ...gccProfile, language: 'cpp', rtti: true };
const coveredProfile: WasiGccLinkProfile = { ...gccProfile, coverage: true };
const clangProfile: WasiGccLinkProfile = { target: 'wasm32-wasi', abi: 'wasm32-wasi-preview1', simd: false, compatibility: { kind: 'clang-c-scalar-v1', compilerVersion: '22.1.0', compilerCommit: '4434dabb69916856b824f68a64b029c67175e532', sysrootSha256: '1'.repeat(64) } };
declare const objectBytes: Uint8Array;
declare const archiveBytes: Uint8Array;
const linkInputs: readonly WasiGccLinkInput[] = [
  { path: 'answer.o', format: 'wasm-object', bytes: objectBytes, sha256: '2'.repeat(64), profile: clangProfile },
  { path: 'support.a', format: 'wasm-archive', bytes: archiveBytes, sha256: '3'.repeat(64), profile: gccProfile }
];
const linkRequest: WasiGccCompileRequest = { code: 'int answer(void); int main(void) { return answer(); }', language: 'c', emit: 'executable', linkInputs };
const compilation: Promise<WasiGccCompileResult> = wasiWorker.compile(linkRequest, { signal: new AbortController().signal });
async function reuseObjectReceipt() {
  const objectResult = await wasiWorker.compile({ code: 'int answer(void) { return 42; }', language: 'c', emit: 'object' });
  const object = objectResult.artifact;
  if (!object?.linkInput) throw new Error('Object compilation did not produce a receipt');
  const receipt: WasiGccLinkInputReceipt = object.linkInput;
  const input: WasiGccLinkInput = { path: 'answer.o', bytes: object.bytes, ...receipt };
  const result = await wasiWorker.compile({ ...linkRequest, linkInputs: [input] });
  const inputs: readonly WasiGccLinkedInput[] | undefined = result.linkInputs;
  const linked = inputs?.[0];
  const identity: string | undefined = linked?.sha256;
  const inputBytes: number | undefined = linked?.bytes;
  const memberIdentity: string | undefined = linked?.members?.[0]?.sha256;
  const manifestIdentity: string | undefined = linked?.profile.compatibility.kind === 'gcc-bundle' ? linked.profile.compatibility.manifestSha256 : undefined;
  // @ts-expect-error Compile receipts preserve input order in a readonly list.
  inputs?.push(linked!);
  // @ts-expect-error Archive member identities are readonly.
  linked?.members?.push({ path: 'extra.o', bytes: 0, sha256: '' });
  if (!result.artifact) throw new Error('Linking did not produce an executable');
  const run: WasiGccRunResult = await wasiWorker.run(result.artifact, runOptions);
  return { identity, inputBytes, memberIdentity, manifestIdentity, run };
}
async function consumeFiles() {
  const result = await execution;
  const files: readonly WasiGccResultFile[] = result.files;
  const bytes: Uint8Array | undefined = files[0]?.contents;
  const path: string | undefined = files[0]?.path;
  // @ts-expect-error The returned file list is readonly.
  files.push({ path: '/extra', contents: new Uint8Array() });
  return { bytes, path };
}
async function consumeCoverage() {
  const result = await wasiWorker.compile(coverageRequest);
  const notes: readonly WasiGccCoverageNote[] | undefined = result.coverage?.notes;
  const format: 'gcc-gcov' | undefined = result.coverage?.format;
  const version: string | undefined = result.coverage?.compilerVersion;
  const commit: string | undefined = result.coverage?.compilerCommit;
  const bytes: Uint8Array | undefined = notes?.[0]?.contents;
  const notePath: string | undefined = notes?.[0]?.path;
  const dataPath: string | undefined = notes?.[0]?.dataPath;
  const directory: '/profile' | undefined = result.artifact?.coverage?.directory;
  const dataPaths: readonly string[] | undefined = result.artifact?.coverage?.dataPaths;
  // @ts-expect-error Coverage notes preserve source order in a readonly list.
  notes?.push({ path: '', dataPath: '', contents: new Uint8Array() });
  // @ts-expect-error Expected profile paths are readonly artifact metadata.
  dataPaths?.push('/profile/other.gcda');
  return { format, version, commit, bytes, notePath, dataPath, directory };
}
// @ts-expect-error Binary preopen contents must be a Uint8Array, not a number array.
const invalidPreopen: WasiGccPreopen = { path: '/work', files: [{ path: 'input.bin', contents: [0, 255] }] };
// @ts-expect-error Filesystem limits are numeric byte/count limits.
const invalidFilesystemLimit: WasiGccFilesystemLimits = { maxFileBytes: '1024' };
// @ts-expect-error Link input bytes must be a Uint8Array, not a number array.
const invalidLinkBytes: WasiGccLinkInput = { ...linkInputs[0], bytes: [0, 97, 115, 109] };
// @ts-expect-error Every external input requires its identity and ABI profile.
const incompleteLinkInput: WasiGccLinkInput = { path: 'answer.o', format: 'wasm-object', bytes: objectBytes };
// @ts-expect-error Executable modules cannot be supplied as relocatable link inputs.
const executableLinkInput: WasiGccLinkInput = { ...linkInputs[0], format: 'wasm-executable' };
// @ts-expect-error A GCC bundle profile must bind both the compiler manifest and sysroot.
const incompleteGccProfile: WasiGccLinkProfile = { ...gccProfile, compatibility: { kind: 'gcc-bundle', manifestSha256: '0'.repeat(64) } };
// @ts-expect-error Mixed Clang scalar C inputs are qualified for the exact pinned compiler.
const unqualifiedClangProfile: WasiGccLinkProfile = { ...clangProfile, compatibility: { kind: 'clang-c-scalar-v1', compilerVersion: '22.1.1', compilerCommit: '4434dabb69916856b824f68a64b029c67175e532', sysrootSha256: '1'.repeat(64) } };
// @ts-expect-error The existing x86 API does not accept WASI link inputs.
const invalidX86LinkInputs: CrossGccCompileRequest = { code: '', linkInputs };
// @ts-expect-error Wasm output cannot select an x86 CPU profile.
const invalidWasiCpu: WasiGccCompileRequest = { code: '', cpu: 'avx2' };
// @ts-expect-error Wasm SIMD is a boolean opt-in, not an x86 feature name.
const invalidWasiSimd: WasiGccCompileRequest = { code: '', simd: 'avx2' };
// @ts-expect-error The existing x86 API does not accept a Wasm SIMD selector.
const invalidX86Simd: CrossGccCompileRequest = { code: '', simd: true };
// @ts-expect-error RTTI is a boolean opt-in.
const invalidRtti: WasiGccCompileRequest = { code: '', rtti: 'true' };
// @ts-expect-error RTTI profile values are booleans.
const invalidRttiProfile: WasiGccLinkProfile = { ...gccProfile, rtti: 1 };
// @ts-expect-error The existing x86 request contract does not accept the WASI RTTI option.
const invalidX86Rtti: CrossGccCompileRequest = { code: '', rtti: true };
// @ts-expect-error Coverage is an explicit boolean opt-in.
const invalidCoverage: WasiGccCompileRequest = { code: '', coverage: 'true' };
// @ts-expect-error Coverage provenance is a boolean.
const invalidCoverageProfile: WasiGccLinkProfile = { ...gccProfile, coverage: 1 };
// @ts-expect-error debug accepts only a boolean
const invalidDebugRequest: WasiGccCompileRequest = { code: '', debug: 'true' };
// @ts-expect-error the x86 API has no debug option
const invalidX86Debug: CrossGccCompileRequest = { code: '', debug: true };
// @ts-expect-error The existing x86 API does not accept WASI coverage.
const invalidX86Coverage: CrossGccCompileRequest = { code: '', coverage: true };
void [coverageCapability, coverageRequest, coveredProfile, consumeCoverage, invalidCoverage, invalidCoverageProfile, invalidX86Coverage];
void [rttiCapability, rttiRequest, knownCProfile, cppRttiProfile, invalidRtti, invalidRttiProfile, invalidX86Rtti];
void [request, compiler, host, target, workerFactory, wasiRequest, wasiTarget, simdFeature, simdCapability, longDoubleCapability, int128Capability, wasiWorkerFactory, compilation, reuseObjectReceipt, consumeFiles, invalidPreopen, invalidFilesystemLimit, invalidLinkBytes, incompleteLinkInput, executableLinkInput, incompleteGccProfile, unqualifiedClangProfile, invalidX86LinkInputs, invalidWasiCpu, invalidWasiSimd, invalidX86Simd];
`
	},
	{
		name: '@wasm-idle/unkernel install',
		packageNames: ['@wasm-idle/unkernel', '@wasm-idle/core'],
		// The first pinned install measures 2,569,408 bytes in 172 files and three packages. Core and
		// its fflate dependency hold most of it. The guest assets are deployed separately.
		// With the bundled guest Worker and judge options, the pinned install measures
		// 2,203,916 bytes in 184 files. Round up to KiB and keep 2 KiB of headroom.
		// The Blood asset receipts bring the pinned install to 2,207,522 bytes.
		budget: { maxBytes: 2209792, maxFiles: 184, maxPackages: 3 },
		absentPackageNames: ['wasm-idle', '@wasm-idle/gcc', '@wasm-idle/llvm-core', 'svelte'],
		browserImports: ['@wasm-idle/unkernel'],
		imports: [
			'let workers = 0, requests = 0;',
			"globalThis.Worker = class { constructor() { workers++; throw new Error('Unexpected Worker'); } };",
			"globalThis.fetch = () => { requests++; throw new Error('Unexpected runtime fetch'); };",
			"const unkernel = await import('@wasm-idle/unkernel');",
			"if (Object.keys(unkernel).join() !== 'createUnkernelRunner') throw new Error('Unexpected unkernel exports');",
			"await (await import('node:fs/promises')).access(new URL('./guest-worker.js', import.meta.resolve('@wasm-idle/unkernel')));",
			"if (workers || requests) throw new Error('unkernel import started a Worker or fetched assets');"
		],
		typeCheck: `import { createUnkernelRunner, type AonohakoOptions, type UnkernelProgram, type UnkernelRunResult } from '@wasm-idle/unkernel';
const aonohako: AonohakoOptions = { workRoot: '/work', runId: 1, cpus: 2, addressSpaceMiB: 512 };
const load = async (elf: Uint8Array): Promise<UnkernelProgram> =>
  (await createUnkernelRunner({ assetBaseUrl: 'https://example.invalid/unkernel/' })).load(elf, { aonohako });
const run = (program: UnkernelProgram, stdin: ReadableStream<string>): Promise<UnkernelRunResult> =>
  program.run({ stdin, timeoutMs: 1000, onStdout: (text: string) => console.log(text) });
// @ts-expect-error The judge profile is an object, not a flag.
const invalid = () => createUnkernelRunner({ assetBaseUrl: '' }).then((runner) => runner.load(new Uint8Array(), { aonohako: true }));
void [load, run, invalid];
`
	},
	{
		name: 'wasm-idle/container install',
		packageNames: [
			'wasm-idle',
			'@wasm-idle/container',
			'@wasm-idle/core',
			'@wasm-idle/llvm-core'
		],
		// The pinned container install with managed output batching is 8,605,732 bytes.
		// The private debugger flow-control update measures 8,608,585 pinned container bytes.
		// Reporting interactive Bash stdin readiness adds 535 bytes to the pinned install.
		// With live WASI and Clang, the pinned install measures 8,689,417 bytes in 1,069 files.
		// Teal, Coconut, jq and MiniZinc add the same 61,593 projected bytes and 24 files as the root install; keep 2 KiB of headroom.
		// PureScript and Rattle each add three JS/declaration pairs and asset receipts.
		// Minified modules reduce the pinned install to 6,325,957 bytes. Keep 2 KiB of headroom.
		// This includes the Elixir receipts and the Haskell workspace helper that two Workers import.
		// Blood adds the same files as in the root install, which brings this one to 6,341,833 bytes.
		// Includes the same 137 KiB and 14 files for clang/operators.
		// Include the same 9 KiB and two files for the optional Linux CPython target.
		budget: { maxBytes: 6494208, maxFiles: 1144, maxPackages: 7 },
		absentPackageNames: [
			'wabt',
			'@wasm-idle/terminal',
			'@wasm-idle/debug',
			'@wasm-idle/lsp',
			'@xterm/xterm',
			'svelte',
			'monaco-editor'
		],
		browserImports: [
			'wasm-idle/container',
			'@wasm-idle/container',
			'@wasm-idle/container/workspace',
			'@wasm-idle/container/adapters/clang-live'
		],
		imports: [
			'let workers = 0, requests = 0;',
			"globalThis.Worker = class { constructor() { workers++; throw new Error('Unexpected Worker'); } };",
			"globalThis.fetch = () => { requests++; throw new Error('Unexpected runtime fetch'); };",
			'const listener = () => {}; globalThis.onmessage = listener;',
			"const api = await import('wasm-idle/container');",
			"const containerBase = import.meta.resolve('wasm-idle/container');",
			"globalThis.self = {}; await import(new URL('./private-shell-worker.js', containerBase));",
			"if (typeof globalThis.self.onmessage !== 'function') throw new Error('Missing private shell worker entry');",
			"const { loadPrivateShellClang } = await import(new URL('./private-shell-clang.js', containerBase));",
			"if (typeof loadPrivateShellClang !== 'function') throw new Error('Missing private shell toolchain adapter');",
			"for (const name of ['createContainerPlaygroundBinding', 'createContainerWorkerClient', 'serveContainerWorker', 'createBashProfile', 'mergeContainerWorkspace']) if (typeof api[name] !== 'function') throw new Error(`Missing public container API: ${name}`);",
			"const binding = api.createContainerPlaygroundBinding('', { applicationRootURL: 'https://example.invalid/', workspaceId: 'package-smoke', workerFactory: () => new Worker() });",
			'await binding.dispose();',
			"if (workers || requests || globalThis.onmessage !== listener) throw new Error('Container import or unused binding changed the host realm');"
		],
		typeCheck: `import type { PlaygroundBinding, SandboxRuntimeAssets } from 'wasm-idle';
import { createContainerPlaygroundBinding, serveContainerWorker, mergeContainerWorkspace,
  type ContainerOwnerWorker, type ContainerShellBinding, type ContainerWorkerOptions } from 'wasm-idle/container';
declare const worker: ContainerOwnerWorker;
declare const createBinding: (assets: SandboxRuntimeAssets) => PlaygroundBinding;
declare const configuration: ContainerWorkerOptions['createBashConfiguration'];
// Runtime assets remain usable without installing the optional editor package.
const javaAssets: SandboxRuntimeAssets = {
  javaLsp: {
    baseUrl: 'https://example.invalid/wasm-java-lsp/',
    assets: [
      { path: 'javacs-runtime.mjs', bytes: 1, sha256: '0'.repeat(64) },
      { path: 'javacs.wasm', bytes: 1, sha256: '1'.repeat(64) },
      { path: 'jdk-platform.zip', bytes: 1, sha256: '2'.repeat(64) }
    ]
  }
};
const binding = createContainerPlaygroundBinding('', {
  applicationRootURL: 'https://example.invalid/', workspaceId: 'type-smoke', workerFactory: () => worker
});
const shell: ContainerShellBinding = binding.shell;
const options: ContainerWorkerOptions = { languages: ['CPP'], createBinding, createBashConfiguration: configuration };
const serve: typeof serveContainerWorker = serveContainerWorker;
const result = mergeContainerWorkspace([{ path: 'main.cpp', content: '' }], [], []);
void [shell, options, serve, result, javaAssets, binding.dispose()];
`
	},
	{
		name: '@wasm-idle/terminal install',
		packageNames: ['@wasm-idle/terminal', '@wasm-idle/core'],
		// Early stdin, tab-stop editing and Readline redraws with Svelte 5.58.0 measure 17,714,131 bytes (1,340 files).
		// Preserving a foreground input draft through output and resize measures 17,724,322 bytes.
		// Per-key input, EOF handling and documentation bring the pinned install to 17,756,500 bytes.
		// The pinned JSPI install measures 17,775,054 bytes in 1,352 files.
		// Teal, Coconut, jq and MiniZinc grow the shared core by at most about 6 KiB (language metadata and lock entries); no files.
		// Allow 3 KiB for the PureScript and Rattle registry entries and shared delivery receipts.
		// Minified modules reduce the pinned install to 17,408,550 bytes. Keep 2 KiB of headroom.
		budget: { maxBytes: 17411072, maxFiles: 1370, maxPackages: 32 },
		absentPackageNames: [
			'@wasm-idle/debug',
			'@wasm-idle/lsp',
			'@wasm-idle/llvm-core',
			'monaco-editor'
		],
		imports: [
			"await import('@wasm-idle/core');",
			"if (!import.meta.resolve('@wasm-idle/terminal').includes('/@wasm-idle/terminal/dist/index.js')) throw new Error('@wasm-idle/terminal export did not resolve');"
		]
	},
	{
		name: '@wasm-idle/debug install',
		packageNames: ['@wasm-idle/debug', '@wasm-idle/core'],
		// Shared loader/fflate costs 832 KiB; the existing file/package caps still fit.
		// Current install verification measures 8,208,067 bytes; round to the next KiB.
		// Installing the supported Svelte 5.58.0 peer measures 8,218,040 bytes.
		// The pinned JSPI install measures 8,302,773 bytes in 1,207 files.
		// Teal, Coconut, jq and MiniZinc grow the shared core by at most about 6 KiB (language metadata and lock entries); no files.
		// Allow 3 KiB for the PureScript and Rattle registry entries and shared delivery receipts.
		// Minified modules and packages without source maps reduce the pinned install to 7,567,379 bytes in 1,165 files. Keep 2 KiB of headroom.
		budget: { maxBytes: 7570432, maxFiles: 1165, maxPackages: 25 },
		absentPackageNames: [
			'@lezer/rust',
			'@wasm-idle/lsp',
			'@wasm-idle/terminal',
			'@xterm/xterm',
			'monaco-editor'
		],
		browserImports: ['@wasm-idle/debug'],
		imports: [
			"await import('@wasm-idle/core');",
			"await import('@wasm-idle/debug');",
			"await import('@wasm-idle/debug/controller');",
			"await import('@wasm-idle/debug/editor');",
			"await import('@wasm-idle/debug/language');"
		]
	},
	{
		name: '@wasm-idle/lsp install',
		packageNames: ['@wasm-idle/lsp', '@wasm-idle/llvm-core', '@wasm-idle/core'],
		// Java's XML platform adapter and llvm-core's pinned SIMD compatibility headers.
		// Add 384 KiB for the reviewed SIMD integration to the Java install limit.
		// Cross Clang directory lookup and read-only tool files bring the LSP install to 5,898,407 bytes.
		// The x86 working file and ELF changes bring this install to 5,905,321 bytes.
		// The Ruby outline and language-service fixes measure 5,909,865 bytes in the pinned LSP install.
		// The LSP install includes llvm-core and measures 6,067,289 pinned bytes.
		// With streaming JS language servers, the pinned install measures 6,123,371 bytes in 896 files.
		// Teal, Coconut, jq and MiniZinc grow the shared core by at most about 6 KiB (language metadata and lock entries); no files.
		// Allow 3 KiB for the PureScript and Rattle registry entries and shared delivery receipts.
		// Minified modules reduce the pinned install to 4,988,820 bytes. Keep 2 KiB of headroom.
		// Includes the same 137 KiB and 14 files for clang/operators.
		budget: { maxBytes: 5131264, maxFiles: 1064, maxPackages: 10 },
		absentPackageNames: [
			'wabt',
			'@lezer/rust',
			'@wasm-idle/debug',
			'@wasm-idle/terminal',
			'@xterm/xterm',
			'monaco-editor',
			'svelte'
		],
		// None of the optional peer packages is installed here.
		browserImports: Object.keys(lspManifest.exports).map(
			(entry) => `@wasm-idle/lsp${entry.slice(1)}`
		),
		imports: [
			'const savedFetch = globalThis.fetch;',
			"globalThis.fetch = () => { throw new Error('Java LSP fetched assets during SSR import'); };",
			"if (typeof (await import('@wasm-idle/lsp/java')).getJavaLanguageServer !== 'function') throw new Error('Missing Java LSP API');",
			'globalThis.fetch = savedFetch;',
			"await import('@wasm-idle/llvm-core/core/gcc-compat');",
			"await import('@wasm-idle/lsp');",
			"await import('@wasm-idle/lsp/clangd');"
		]
	},
	{
		name: 'all public packages/adapters aggregate',
		packageNames: packages.map(([fileName]) =>
			fileName === 'wasm-idle' ? fileName : `@wasm-idle/${fileName}`
		),
		// Includes Java's XML adapter, SIMD headers, compiler options and the public container.
		// Preserve Java/SIMD headroom and allow 24 KiB for main's 23,009-byte
		// cross-clang JavaScript/declaration pair when combined with standalone GCC.
		// GCC WASI retains its existing 48 KiB / eight-file allowance.
		// Preserve main's additional 24 KiB / six files for Zig's debug adapter.
		// Combined Java field inspection, Python debug setup and Zig value formatting
		// measure 42,464,239 bytes / 3,370 files before main's compiler updates (2,786
		// bytes) and normalized Python bytecode (1,621 bytes). The projected combined
		// install is 42,468,646 bytes; 515 KiB preserves at least 1 KiB of headroom.
		// This allowance is shared by all three debugger changes; dependencies stay unchanged.
		// GCC shared sysroot storage adds 5,712 emitted/documentation bytes and two files.
		// PCH support adds another 8,315 bytes without new files or dependencies.
		// GCC in-memory preopens measure 42,600,845 bytes / 3,394 files / 66 packages.
		// The filesystem helper adds two files; the minimum byte-cap increase is 31 KiB.
		// Explicit link inputs add 37,533 bytes and two files, requiring another 37 KiB.
		// RTTI adds 5,318 packed GCC bytes without files or dependencies; propagate
		// the same 5 KiB increment, using the existing aggregate headroom.
		// Coverage adds 11,470 emitted/documentation bytes, with no files/dependencies.
		// Propagate the rounded 12 KiB delta while preserving existing aggregate headroom.
		// Debug adds 2,235 packed GCC bytes without files/dependencies; propagate 3 KiB.
		// Main already exceeds 612 KiB by 3,802 bytes: allow 4 KiB for that baseline.
		// Lazy receipt lookup adds about 7 KiB and six files; allow another 8 KiB,
		// retaining at least 1 KiB of headroom with unchanged production dependencies.
		// Combined changes add 5,801 emitted bytes: 1,219 in core (#358/#361)
		// and 4,582 in the root SDK's worker/Zig modules. Reserve 6 KiB above
		// the lazy-only 624 KiB allowance; main's measured 42,586,341-byte install
		// retains 1,819 bytes of headroom with no additional files or dependencies.
		// Add main's 18 KiB / six-file increase to GCC's existing 700 KiB / 3,396 files.
		// Fresh CI job 127268208234 measures 42,794,687 bytes / 3,402 files / 66 packages
		// with currently allowed Svelte 5.57.3, @babel/types 7.29.11 and Vue compiler 3.5.45.
		// Another 115 KiB covers the 116,415-byte overflow and retains 1,345 bytes of headroom.
		// GCC relaxed-simd CI job 127948998376 measures 42,803,390 bytes / 3,402 files / 66 packages.
		// Add 9 KiB for this feature while preserving the preceding aggregate headroom.
		// GCC atomics CI job 127950008400 measures 42,843,769 bytes / 3,406 files / 66 packages.
		// Add 40 KiB for this feature while preserving the preceding aggregate headroom.
		// GCC tls CI job 127951159791 measures 42,875,309 bytes / 3,408 files / 66 packages.
		// Add 31 KiB for this feature while preserving the preceding aggregate headroom.
		// GCC eh CI job 127952182494 measures 42,892,682 bytes / 3,408 files / 66 packages.
		// Add 17 KiB for this feature while preserving the preceding aggregate headroom.
		// Allow the same 23 KiB and two JS/declaration files for the standard module SDK.
		// The optional compiler/runtime/BMI assets do not enter npm packages.
		// Baseline CI job 131822775029 measures 42,959,390 bytes / 3,410 files / 66 packages.
		// Add 64 KiB for the 40,478-byte overflow; file and package limits stay unchanged.
		// Java 25 CI adds 31,813 bytes and two files to that baseline; allow another 32 KiB / two files.
		// Propagate Picat's measured 17 KiB / six-file SDK increase; dependencies are unchanged.
		// Keep all four language profile allowances when installing the combined SDK.
		// Python snapshot startup adds two JavaScript/declaration pairs (3,434 files measured in CI).
		// The core runtime Wasm module lookup adds one JavaScript/declaration pair (2 files).
		// Persistent runtime caching for Go, .NET, PHP and PostgreSQL adds two worker JavaScript/declaration pairs (4 files).
		// The language servers' shared persistent module fetch adds two files (module-asset-fetch.js and .d.ts).
		// Final CI measured 43,294,670 bytes; refreshed core receipts add 21,831 packed bytes.
		// The 43,316,501-byte projection uses the next KiB; file and dependency counts remain unchanged.
		// The workspace recovery fix adds 3,590 root package bytes; allow 4 KiB for that change.
		// Current full verification measures 43,326,389 bytes after that fix; add 5 KiB
		// to reach the next KiB while retaining the existing file and package limits.
		// The full install with Bash terminal and copy fixes measures 43,330,188 bytes.
		// The combined install measures 43,373,829 bytes with Svelte 5.58.0.
		// The input layout and Readline renderer each add a JavaScript file and a declaration.
		// source-map-js 1.2.3 added 2,296 bytes to Vue's dependency tree. Allow 3 KiB.
		// Multi-source Clang, foreground terminal editing, and reactive breakpoints measure 43,393,107 installed bytes.
		// The reviewed workspace, runtime and LSP fixes add 16,689 bytes to the pinned install:
		// 43,401,987 bytes in 3,494 files and 66 packages. Round the byte limit up to the next KiB.
		// With the PHP and Ruby helpers and updated language services, the pinned install measures
		// 43,420,505 bytes in 3,498 files and 66 packages.
		// The DuckDB result formatter and refreshed Arrow runtime receipts measure 43,422,093 bytes.
		// The x86 Clang and GCC changes add 2,201 and 338 bytes to the pinned aggregate.
		// The combined GCC and Clang SDK changes add 8,096 bytes and four files.
		// The x86 Clang and GCC input handling changes need three additional KiB in the aggregate.
		// Checking directory traversal for Clang and GCC header lookup adds 2,961 bytes.
		// GCC workspace preflight and dialect support measure 43,441,502 bytes in CI.
		// The combined Clang, GCC and shared ELF changes add 11,084 bytes and four files.
		// Round the 43,452,678-byte aggregate to the next KiB.
		// The combined worker, WASI, debugger, and language-service fixes measure 43,476,859 bytes.
		// SDK 1.6.0 measures 43,579,881 bytes and 3,518 files in the pinned aggregate.
		// Managed output batching brings the pinned aggregate to 43,927,792 bytes.
		// Private debugger flow control brings the pinned aggregate to 43,930,645 bytes.
		// Per-key terminal input, EOF handling and Bash readiness measure 43,932,887 bytes.
		// With all adapters, the pinned install measures 44,058,646 bytes in 3,615 files.
		// GCC reference-driver compilation (CI job 150814159586) measures 44,069,989 bytes.
		// The GCC reference precompiled header adds 3,939 bytes, projecting 44,073,928.
		// GCC streamed tool loading and its review fixes add 7,376 bytes, projecting 44,081,304.
		// Teal, Coconut, jq and MiniZinc add the same 61,593 projected bytes and 24 files as the root install; keep 2 KiB of headroom.
		// PureScript and Rattle each add three JS/declaration pairs and asset receipts.
		// The same 7,343-byte GCC increase brings the pinned aggregate to 44,191,598 bytes.
		// The 11,621-byte GCC increase brings the total to 44,203,219 bytes with the same files.
		// The GCC sysroot reader brings the pinned aggregate to 44,212,193 bytes in 3,655 files.
		// The unkernel package brings the pinned aggregate to 44,275,382 bytes in 3,684 files.
		// The container's late-input fix adds 392 bytes to wasm-idle, for 44,275,774 bytes in total.
		// The unkernel update adds 20,390 bytes to the minified install, bringing it to
		// 40,796,238 bytes in 3,638 files. Round up to KiB and keep 2 KiB of headroom.
		// With Blood, the pinned aggregate measures 40,813,742 bytes in 3,644 files.
		// Includes the same 137 KiB and 14 files for clang/operators.
		// Include the same 9 KiB and two files for the optional Linux CPython target.
		budget: { maxBytes: 40966144, maxFiles: 3660, maxPackages: 70 },
		absentPackageNames: ['wabt'],
		browserImports: ['wasm-idle', '@wasm-idle/react', '@wasm-idle/svelte', '@wasm-idle/vue'],
		imports: [
			"await import('@wasm-idle/core');",
			"await import('@wasm-idle/debug');",
			"await import('@wasm-idle/gcc');",
			"await import('@wasm-idle/llvm-core/core/gcc-compat');",
			"await import('@wasm-idle/lsp');",
			"await import('@wasm-idle/lsp/clangd');",
			"await import('@wasm-idle/node');",
			"await import('@wasm-idle/react');",
			"await import('@wasm-idle/svelte');",
			"await import('@wasm-idle/unkernel');",
			"if (!import.meta.resolve('@wasm-idle/terminal').includes('/@wasm-idle/terminal/dist/index.js')) throw new Error('@wasm-idle/terminal export did not resolve');",
			"await import('@wasm-idle/vue');",
			"if (!import.meta.resolve('wasm-idle').endsWith('/wasm-idle/dist/index.js')) throw new Error('wasm-idle import export did not resolve');"
		]
	}
];

const TOP_CONTRIBUTOR_COUNT = 5;

/** @param {string} specifier */
function isFrameworkModule(specifier) {
	return (
		specifier === '@sveltejs/kit' ||
		specifier.startsWith('@sveltejs/kit/') ||
		specifier.startsWith('$app/') ||
		specifier.startsWith('$env/')
	);
}

/** @param {ts.Node | undefined} node @returns {string | null} */
function moduleSpecifierText(node) {
	if (!node) return null;
	if (ts.isStringLiteralLike(node)) return node.text;
	if (ts.isParenthesizedExpression(node)) return moduleSpecifierText(node.expression);
	if (ts.isTemplateExpression(node)) {
		let text = node.head.text;
		for (const span of node.templateSpans) {
			const expression = moduleSpecifierText(span.expression);
			if (expression === null) return text;
			text += expression + span.literal.text;
		}
		return text;
	}
	if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
		const left = moduleSpecifierText(node.left);
		const right = moduleSpecifierText(node.right);
		return left === null ? null : left + (right ?? '');
	}
	return null;
}

/**
 * @param {string} source
 * @param {string} filePath
 */
export function assertFrameworkIndependentModule(source, filePath) {
	const sourceFile = ts.createSourceFile(filePath, source, ts.ScriptTarget.Latest, true);
	/** @type {Set<string>} */
	const violations = new Set();

	/** @param {ts.Node | undefined} specifier */
	function inspect(specifier) {
		const text = moduleSpecifierText(specifier);
		if (text !== null && isFrameworkModule(text)) violations.add(text);
	}

	/** @param {ts.Node} node */
	function visit(node) {
		if (
			ts.isImportDeclaration(node) ||
			ts.isExportDeclaration(node) ||
			ts.isJSDocImportTag(node)
		) {
			inspect(node.moduleSpecifier);
		} else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
			inspect(node.argument.literal);
		} else if (
			ts.isImportEqualsDeclaration(node) &&
			ts.isExternalModuleReference(node.moduleReference)
		) {
			inspect(node.moduleReference.expression);
		} else if (ts.isCallExpression(node)) {
			const expression = node.expression;
			if (
				expression.kind === ts.SyntaxKind.ImportKeyword ||
				(ts.isIdentifier(expression) && expression.text === 'require') ||
				(ts.isPropertyAccessExpression(expression) &&
					ts.isIdentifier(expression.expression) &&
					expression.expression.text === 'module' &&
					expression.name.text === 'require')
			) {
				inspect(node.arguments[0]);
			}
		}
		ts.forEachChild(node, visit);
		for (const doc of /** @type {ts.Node & { jsDoc?: ts.JSDoc[] }} */ (node).jsDoc ?? []) {
			visit(doc);
		}
	}

	visit(sourceFile);
	for (const reference of sourceFile.typeReferenceDirectives) {
		if (isFrameworkModule(reference.fileName)) violations.add(reference.fileName);
	}
	if (violations.size > 0) {
		throw new Error(
			`${filePath} contains SvelteKit module dependencies: ${[...violations].join(', ')}`
		);
	}
}

/**
 * @param {string} packagePath
 * @param {{ name: string; dependencies?: Record<string, string>; optionalDependencies?: Record<string, string>; peerDependencies?: Record<string, string> }} manifest
 * @param {string[]} packedPaths
 */
export async function assertFrameworkIndependentPackage(packagePath, manifest, packedPaths) {
	/** @type {Array<'dependencies' | 'optionalDependencies' | 'peerDependencies'>} */
	const dependencyFields = ['dependencies', 'optionalDependencies', 'peerDependencies'];
	for (const field of dependencyFields) {
		for (const [name, version] of Object.entries(manifest[field] ?? {})) {
			if (isFrameworkModule(name) || /^npm:@sveltejs\/kit(?:@|\/|$)/u.test(version)) {
				throw new Error(
					`${manifest.name} declares a SvelteKit dependency in ${field}: ${name}`
				);
			}
		}
	}
	const testFixtures = packedPaths.filter(
		(packedPath) =>
			/(^|\/)test-fixtures(\/|$)/iu.test(packedPath) ||
			/\.(?:test|spec|cases)\./iu.test(path.basename(packedPath))
	);
	if (testFixtures.length) {
		throw new Error(`${manifest.name} contains test fixtures: ${testFixtures.join(', ')}`);
	}
	for (const packedPath of packedPaths) {
		if (!/\.[cm]?[jt]sx?$/iu.test(packedPath)) continue;
		const source = await readFile(path.join(packagePath, packedPath), 'utf8');
		assertFrameworkIndependentModule(source, `${manifest.name}/${packedPath}`);
	}
}

/**
 * @param {string} command
 * @param {string[]} args
 * @param {string} cwd
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {Promise<void>}
 */
function run(command, args, cwd, env = process.env) {
	return new Promise((resolve, reject) => {
		const child = spawn(command, args, { cwd, stdio: 'inherit', env });
		child.on('error', reject);
		child.on('close', (code, signal) => {
			if (code === 0) {
				resolve();
				return;
			}
			reject(
				new Error(
					`${command} ${args.join(' ')} failed${signal ? ` with signal ${signal}` : ` with code ${String(code)}`}`
				)
			);
		});
	});
}

/**
 * @param {string} command
 * @param {string[]} args
 * @param {string} cwd
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {Promise<string>}
 */
function runCapture(command, args, cwd, env = process.env) {
	return new Promise((resolve, reject) => {
		const child = spawn(command, args, { cwd, stdio: ['ignore', 'pipe', 'inherit'], env });
		let stdout = '';
		child.stdout.setEncoding('utf8');
		child.stdout.on('data', (chunk) => {
			stdout += chunk;
		});
		child.on('error', reject);
		child.on('close', (code, signal) => {
			if (code === 0) {
				resolve(stdout);
				return;
			}
			reject(
				new Error(
					`${command} ${args.join(' ')} failed${signal ? ` with signal ${signal}` : ` with code ${String(code)}`}`
				)
			);
		});
	});
}

/**
 * @param {string} directory
 * @param {boolean} [excludeNodeModules]
 * @returns {Promise<DirectoryMeasurement>}
 */
async function measureDirectory(directory, excludeNodeModules = false) {
	let bytes = 0;
	let files = 0;
	for (const entry of await readdir(directory, { withFileTypes: true })) {
		if (excludeNodeModules && entry.isDirectory() && entry.name === 'node_modules') continue;
		const entryPath = path.join(directory, entry.name);
		if (entry.isDirectory()) {
			const nested = await measureDirectory(entryPath, excludeNodeModules);
			bytes += nested.bytes;
			files += nested.files;
		} else if (entry.isFile()) {
			bytes += (await stat(entryPath)).size;
			files += 1;
		}
	}
	return { bytes, files };
}

/** @param {string} nodeModulesDirectory @returns {Promise<string[]>} */
async function packageDirectories(nodeModulesDirectory) {
	/** @type {string[]} */
	const directories = [];
	for (const entry of await readdir(nodeModulesDirectory, { withFileTypes: true })) {
		if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
		const entryPath = path.join(nodeModulesDirectory, entry.name);
		if (!entry.name.startsWith('@')) {
			directories.push(entryPath);
			continue;
		}
		for (const scopedEntry of await readdir(entryPath, { withFileTypes: true })) {
			if (scopedEntry.isDirectory()) directories.push(path.join(entryPath, scopedEntry.name));
		}
	}
	return directories;
}

/**
 * @param {string} nodeModulesDirectory
 * @returns {Promise<PackageContributor[]>}
 */
async function measurePackageContributors(nodeModulesDirectory) {
	/** @type {Map<string, PackageContributor>} */
	const contributors = new Map();

	/** @param {string} directory */
	async function visit(directory) {
		let directories;
		try {
			directories = await packageDirectories(directory);
		} catch (error) {
			if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') {
				return;
			}
			throw error;
		}
		for (const packageDirectory of directories) {
			const manifest = JSON.parse(
				await readFile(path.join(packageDirectory, 'package.json'), 'utf8')
			);
			const key = `${manifest.name}@${manifest.version}`;
			const measured = await measureDirectory(packageDirectory, true);
			const current = contributors.get(key) ?? {
				bytes: 0,
				files: 0,
				instances: 0,
				name: key,
				packageName: manifest.name
			};
			current.bytes += measured.bytes;
			current.files += measured.files;
			current.instances += 1;
			contributors.set(key, current);
			await visit(path.join(packageDirectory, 'node_modules'));
		}
	}

	await visit(nodeModulesDirectory);
	return [...contributors.values()].sort((left, right) => right.bytes - left.bytes);
}

/** @param {number} bytes */
const formatMiB = (bytes) => `${(bytes / 1024 / 1024).toFixed(2)} MiB`;

/** @param {number} value */
const formatCount = (value) => value.toLocaleString('en-US');

/**
 * @param {InstallBudgetScenario} scenario
 * @param {InstallMeasurement} installed
 * @param {InstallBudgetContributor[]} [contributors]
 */
export function assertInstallBudget(scenario, installed, contributors = []) {
	/** @type {string[]} */
	const violations = [];
	if (installed.bytes > scenario.budget.maxBytes) {
		const overflowBytes = installed.bytes - scenario.budget.maxBytes;
		violations.push(
			`size ${formatMiB(installed.bytes)} exceeds ${formatMiB(scenario.budget.maxBytes)} by ${formatCount(overflowBytes)} byte${overflowBytes === 1 ? '' : 's'} (${formatMiB(overflowBytes)})`
		);
	}
	if (installed.files > scenario.budget.maxFiles) {
		violations.push(
			`file count ${formatCount(installed.files)} exceeds ${formatCount(scenario.budget.maxFiles)} by ${formatCount(installed.files - scenario.budget.maxFiles)}`
		);
	}
	if (installed.packages > scenario.budget.maxPackages) {
		violations.push(
			`package count ${formatCount(installed.packages)} exceeds ${formatCount(scenario.budget.maxPackages)} by ${formatCount(installed.packages - scenario.budget.maxPackages)}`
		);
	}
	if (violations.length === 0) return;

	const details = [
		`Install budget exceeded for ${scenario.name}:`,
		...violations.map((violation) => `  - ${violation}`)
	];
	if (contributors.length > 0) {
		details.push('  Largest package contributors:');
		for (const contributor of contributors.slice(0, TOP_CONTRIBUTOR_COUNT)) {
			details.push(
				`    ${contributor.name}: ${formatMiB(contributor.bytes)}, ${formatCount(contributor.files)} files`
			);
		}
	}
	throw new Error(details.join('\n'));
}

/**
 * Bundle modules as a consumer's Vite app does, with its default settings. Node cannot import the
 * ones that start Workers, so only this follows every import and Worker URL that they contain.
 *
 * @param {string} directory The consumer's directory, with `node_modules`.
 * @param {string[]} specifiers
 */
export async function assertBundlesForBrowser(directory, specifiers) {
	const entry = path.join(directory, 'browser-consumer.js');
	await writeFile(
		entry,
		specifiers
			.map((specifier, index) => `export * as module${index} from '${specifier}';\n`)
			.join('')
	);
	/** @type {string[]} */
	const warnings = [];
	const customLogger = createLogger('warn');
	// Vite only warns about a URL whose file is missing.
	customLogger.warn = customLogger.warnOnce = (message) => void warnings.push(message);
	customLogger.error = () => {};
	// Slow plugin callbacks depend on host load. Keep all bundle correctness warnings fatal.
	const checks = { bundlerTimings: false };
	await build({
		root: directory,
		configFile: false,
		publicDir: false,
		logLevel: 'warn',
		customLogger,
		worker: { rolldownOptions: { checks } },
		build: {
			write: false,
			chunkSizeWarningLimit: Infinity,
			rolldownOptions: { input: entry, preserveEntrySignatures: 'strict', checks }
		}
	});
	if (warnings.length > 0) {
		throw new Error(`Bundling ${specifiers.join(', ')} warns:\n${warnings.join('\n')}`);
	}
}

/**
 * @param {string} tempRoot
 * @param {Map<string, string>} tarballs
 * @param {InstallScenario} scenario
 * @param {number} index
 * @param {string} [registryBefore] npm publication cutoff for the measured baseline.
 */
async function verifyScenario(tempRoot, tarballs, scenario, index, registryBefore) {
	const installDir = path.join(tempRoot, `install-${index + 1}`);
	await mkdir(installDir, { recursive: true });
	try {
		const dependencies = Object.fromEntries(
			scenario.packageNames.map((packageName) => {
				const tarballPath = tarballs.get(packageName);
				if (!tarballPath) throw new Error(`Missing packed tarball for ${packageName}`);
				return [packageName, `file:${tarballPath}`];
			})
		);
		await writeFile(
			path.join(installDir, 'package.json'),
			`${JSON.stringify(
				{
					name: `wasm-idle-install-smoke-${index + 1}`,
					private: true,
					type: 'module',
					dependencies
				},
				null,
				2
			)}\n`
		);
		await run(
			'npm',
			[
				'install',
				'--ignore-scripts',
				'--no-audit',
				'--no-fund',
				'--package-lock=false',
				'--omit=dev',
				...(registryBefore ? [`--before=${registryBefore}`] : [])
			],
			installDir
		);
		const nodeModulesDirectory = path.join(installDir, 'node_modules');
		await run(
			'node',
			['--input-type=module', '--eval', scenario.imports.join('\n')],
			installDir
		);
		if (scenario.typeCheck) {
			const sourcePath = path.join(installDir, 'container-consumer.ts');
			await writeFile(sourcePath, scenario.typeCheck);
			await run(
				'node',
				[
					path.join(REPO_ROOT, 'node_modules/typescript/bin/tsc'),
					'--noEmit',
					'--module',
					'ESNext',
					'--moduleResolution',
					'bundler',
					'--target',
					'ES2022',
					'--lib',
					'ES2022,DOM',
					'--strict',
					sourcePath
				],
				installDir
			);
		}

		if (scenario.browserImports) {
			await assertBundlesForBrowser(installDir, scenario.browserImports);
		}

		const contributors = await measurePackageContributors(nodeModulesDirectory);
		const installedPackageNames = new Set(
			contributors.map((contributor) => contributor.packageName)
		);
		if (installedPackageNames.has('@sveltejs/kit')) {
			throw new Error(`${scenario.name} unexpectedly installed @sveltejs/kit`);
		}
		for (const packageName of scenario.absentPackageNames ?? []) {
			if (installedPackageNames.has(packageName)) {
				throw new Error(`${scenario.name} unexpectedly installed ${packageName}`);
			}
		}
		const installed = {
			...(await measureDirectory(nodeModulesDirectory)),
			packages: contributors.reduce((total, contributor) => total + contributor.instances, 0)
		};
		console.log(`\n${scenario.name}:`);
		console.log(
			`  Production install contains ${formatCount(installed.packages)} packages and ${formatCount(installed.files)} files totaling ${formatMiB(installed.bytes)} (${formatCount(installed.bytes)} bytes).`
		);
		console.log(
			`  Budget: ${formatMiB(scenario.budget.maxBytes)} (${formatCount(scenario.budget.maxBytes)} bytes), ${formatCount(scenario.budget.maxFiles)} files, ${formatCount(scenario.budget.maxPackages)} packages.`
		);
		console.log(
			`  Top ${Math.min(TOP_CONTRIBUTOR_COUNT, contributors.length)} package contributors:`
		);
		for (const contributor of contributors.slice(0, TOP_CONTRIBUTOR_COUNT)) {
			const instanceSuffix =
				contributor.instances > 1 ? ` across ${contributor.instances} installs` : '';
			console.log(
				`    ${contributor.name}: ${formatMiB(contributor.bytes)}, ${contributor.files} files${instanceSuffix}.`
			);
		}
		try {
			assertInstallBudget(scenario, installed, contributors);
		} catch (error) {
			if (registryBefore) throw error;
			console.warn('Current registry footprint exceeds the qualified budget.');
			console.warn(error instanceof Error ? error.message : error);
		}
		console.log(
			scenario.browserImports
				? '  Import smoke checks and browser bundling passed.'
				: '  Import smoke checks passed.'
		);
	} finally {
		await rm(installDir, { recursive: true, force: true });
	}
}

async function main() {
	const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'wasm-idle-package-'));
	const tarballDir = path.join(tempRoot, 'tarballs');

	try {
		await run('pnpm', ['run', 'package'], REPO_ROOT);
		await mkdir(tarballDir, { recursive: true });

		const tarballs = new Map();
		const packedPackages = [];
		const projectLicense = await readFile(path.join(REPO_ROOT, 'LICENSE'));
		for (const [fileName, packageDir] of packages) {
			const packagePath = path.join(REPO_ROOT, packageDir);
			const manifest = JSON.parse(
				await readFile(path.join(packagePath, 'package.json'), 'utf8')
			);
			const dryRun = /** @type {NpmPackDryRun} */ (
				JSON.parse(
					await runCapture(
						'npm',
						['pack', '--dry-run', '--ignore-scripts', '--json'],
						packagePath,
						{ ...process.env, npm_config_ignore_scripts: 'true' }
					)
				)[0]
			);
			const packedPaths = dryRun.files.map(({ path: packedPath }) => packedPath);
			await assertFrameworkIndependentPackage(packagePath, manifest, packedPaths);
			const licensePath = packageDir === '.' ? 'LICENSE' : 'LICENSE.txt';
			if (
				!packedPaths.includes(licensePath) ||
				!(await readFile(path.join(packagePath, licensePath))).equals(projectLicense)
			) {
				throw new Error(`${manifest.name} must ship the full project MIT license at ${licensePath}`);
			}
			const allowedAssetPaths = new Set();
			if (manifest.name === 'wasm-idle') {
				const noticePath = 'static/THIRD_PARTY_NOTICES.md';
				if (!packedPaths.includes(noticePath))
					throw new Error(`Missing packaged third-party notices: ${noticePath}`);
				allowedAssetPaths.add(noticePath);
				// These small Wasm call adapters are part of the Ruby and R worker code.
				for (const file of ['conditional-fd-read.wasm', 'r-console.wasm']) {
					const bridge = `dist/playground/worker/${file}`;
					const actual = await readFile(path.join(packagePath, bridge));
					const source = await readFile(path.join(packagePath, 'src/lib/playground/worker', file));
					if (!packedPaths.includes(bridge) || !actual.equals(source))
						throw new Error(`Missing or changed packaged worker adapter: ${file}`);
					allowedAssetPaths.add(bridge);
				}
			}
			const forbiddenAssets = packedPaths.filter(
				(packedPath) =>
					!allowedAssetPaths.has(packedPath) &&
					/(^|\/)(?:assets?|artifacts?|static)(\/|$)|\.(?:a|bc|br|data|gz|o|pack|so|tar|tgz|wasm|zip|zst)$/iu.test(
						packedPath
					)
			);
			if (forbiddenAssets.length > 0) {
				throw new Error(
					`${manifest.name} contains static runtime assets: ${forbiddenAssets.join(', ')}`
				);
			}
			if (manifest.name === 'wasm-idle') {
				if (
					packedPaths.some((packedPath) =>
						packedPath.startsWith('dist/playground/container/')
					)
				) {
					throw new Error('wasm-idle contains website-only container entries');
				}
				const legacyPluginFiles = packedPaths.filter(
					(packedPath) =>
						packedPath.startsWith('dist/terminal/') ||
						packedPath.startsWith('dist/debug/') ||
						packedPath.startsWith('dist/lsp/') ||
						packedPath.startsWith('dist/utils/vscodeJsonrpcBrowser')
				);
				if (legacyPluginFiles.length > 0) {
					throw new Error(
						`wasm-idle contains legacy optional-plugin files: ${legacyPluginFiles.join(', ')}`
					);
				}
			}
			const tarballPath = path.join(tarballDir, `${fileName}.tgz`);
			await run(
				'pnpm',
				[
					'--dir',
					path.join(REPO_ROOT, packageDir),
					'--config.ignore-scripts=true',
					'pack',
					'--out',
					tarballPath
				],
				REPO_ROOT,
				{ ...process.env, npm_config_ignore_scripts: 'true' }
			);
			packedPackages.push({
				name: manifest.name,
				packedBytes: (await stat(tarballPath)).size,
				unpackedBytes: dryRun.unpackedSize
			});
			tarballs.set(manifest.name, tarballPath);
		}

		console.log('\nPacked public package tarballs:');
		for (const packageReport of packedPackages) {
			console.log(
				`  ${packageReport.name}: ${formatMiB(packageReport.packedBytes)} packed, ${formatMiB(packageReport.unpackedBytes)} unpacked.`
			);
		}

		for (const registryBefore of [INSTALL_BUDGET_REGISTRY_DATE, undefined]) {
			console.log(
				registryBefore
					? `\nChecking install budgets with registry versions available at ${registryBefore}.`
					: '\nChecking current npm consumer installs and reporting their sizes.'
			);
			for (const [index, scenario] of scenarios.entries()) {
				await verifyScenario(tempRoot, tarballs, scenario, index, registryBefore);
			}
		}
		console.log('\nPacked packages install, import and bundle successfully in every scenario.');
	} finally {
		await rm(tempRoot, { recursive: true, force: true });
	}
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	await main();
}
