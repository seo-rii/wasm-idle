// @vitest-environment node

import { afterAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { expectPinnedContainerClangAssets } from '../../../scripts/container-clang-browser-assertions.mjs';

import {
	runBrowserPreparationScripts,
	runWithBrowserProbeSessionLock,
	shouldReuseProvidedBrowserUrl,
	startBrowserPreviewServer
} from '../../../scripts/browser-preview-server.mjs';
import { runStdinBrowserProbe } from '../../../scripts/stdin-browser-probe-lib.mjs';
import { editorDefaults } from '../../routes/editor-defaults';
import zigStdinSource from '../test-fixtures/zig-stdin.zig?raw';

const pythonStdinSource = `line = input()
print(f"main={int(line.strip()) + 5}")`;

const javaStdinSource = `import java.util.Scanner;

public class Main {
    public static void main(String[] args) {
        Scanner scanner = new Scanner(System.in);
        int n = scanner.hasNextInt() ? scanner.nextInt() : 0;
        System.out.println("main=" + (n + 5) + " " + scanner.next());
    }
}`;

const javaBufferedStdioSource = `import java.io.*;
import java.util.StringTokenizer;

public class Main {
    public static void main(String[] args) throws IOException {
        BufferedReader br = new BufferedReader(new InputStreamReader(System.in));
        BufferedWriter bw = new BufferedWriter(new OutputStreamWriter(System.out));
        StringTokenizer st = new StringTokenizer(br.readLine());
        int a = Integer.parseInt(st.nextToken());
        int b = Integer.parseInt(st.nextToken());
        bw.write("main=" + (a + b));
        bw.newLine();
        bw.flush();
        bw.close();
    }
}`;

const javaFormatterStdinSource = `import java.util.Scanner;

public class Main {
    public static void main(String[] args) {
        Scanner scanner = new Scanner(System.in);
        int a = scanner.nextInt();
        int b = scanner.nextInt();
        System.out.printf("main=%.2f%n", (a + b) / 2.0 * 2);
    }
}`;

const elixirStdinSource = `line = IO.gets("") || "0"
{n, _} = Integer.parse(String.trim(line))
IO.puts("main=#{n + 5}")`;

const assemblyScriptStdinSource = `@external("env", "readLine")
declare function readLine(): string | null;

export function main(): string {
  const line = readLine();
  return line == null ? "EOF" : line;
}`;

const watStdinSource = `(module
  (import "env" "readByte" (func $readByte (result i32)))
  (func (export "main") (result i32)
    call $readByte
  )
)`;

const wasmStdinSource =
	'AGFzbQEAAAABBQFgAAF/AhABA2VudghyZWFkQnl0ZQAAAwIBAAcIAQRtYWluAAEKBgEEABAACw==';

const rubyStdinSource = `line = STDIN.gets&.strip || ""
puts "main=#{line}"`;

const haskellStdinSource = `main :: IO ()
main = do
  line <- getLine
  let n = read line :: Int
  putStrLn ("main=" ++ show (n + 5))`;

const rStdinSource = `line <- readLines(stdin(), n = 1, warn = FALSE)
cat(sprintf("main=%s\\n", trimws(line[[1]])))`;

const sqliteOutputSource = `SELECT 'main=73' AS result;`;

// These MAP entries have identical physical Arrow bytes. The browser runtime
// must preserve their distinct DuckDB types, including under duplicate names.
const duckdbOutputSource = `CREATE SEQUENCE steps START 41;
SELECT MAP(['k'], [UUID '01000000-0000-0000-0000-000000000000']) AS repeated,
       MAP(['k'], [1::UHUGEINT]) AS repeated,
       count(*) AS rows
FROM range(nextval('steps'));`;

const postgresqlStdinSource = `CREATE TABLE input_numbers (n integer);
COPY input_numbers FROM '/dev/blob';
SELECT 'main=' || (sum(n) + 5)::text AS result FROM input_numbers;
SELECT 'engine=' || split_part(version(), ' ', 1) AS engine;`;

const phpStdinSource = `<?php namespace WasmIdleProbe;
if (__LINE__ !== 2) throw new \\RuntimeException("Source line changed");
function count($value) { throw new \\RuntimeException("Unexpected namespace count"); }
$output = fopen('php://output', 'wb');
$temp = fopen('php://temp', 'w+b');
if (stream_get_meta_data($output)['seekable'] || stream_get_meta_data($temp)['stream_type'] !== 'TEMP')
    throw new \\RuntimeException("Incorrect native PHP stream metadata");
$input = trim(require __DIR__ . '/reader.php');
echo "main=", $input, "\\n";`;

const phpWorkspaceInput = {
	sendEof: true, // file_get_contents reads the live stream to EOF.
	workspaceFiles: [
		{ path: 'reader.php', content: '<?php return file_get_contents("php://input");' },
		{ path: 'word.txt', content: 'file-only=42' }
	],
	followUpRuns: [
		{
			source: '<?php // STDIN is unused\necho file_get_contents(__DIR__ . "/word.txt");',
			stdinText: '',
			expectedOutput: 'file-only=42'
		}
	]
};

const csharpStdinSource = `using System;

class Program {
    static void Main() {
        Console.WriteLine("value?");
        var line = Console.ReadLine();
        Console.WriteLine($"main={line}");
    }
}`;

const fsharpStdinSource = `open System

printfn "value?"
let line = Console.ReadLine()
printfn "main=%s" line`;

const vbnetStdinSource = `Imports System

Module Program
    Sub Main()
        Console.WriteLine("value?")
        Dim line = Console.ReadLine()
        Console.WriteLine("main={0}", line)
    End Sub
End Module`;

const javascriptStdinSource = `const fs = require('fs');
const line = fs.readLineSync(0);
console.log(\`main=\${Number(line.trim()) + 5}\`);`;

const typescriptStdinSource = `import fs from 'node:fs';

const line: string = (fs as any).readLineSync(0);
console.log(\`main=\${Number(line.trim()) + 5}\`);`;

const fennelStdinSource = `(macro add-five [x] \`(+ ,x 5))
(let [line (or (io.read) "0")
      n (tonumber line)]
  (print (.. "main=" (add-five n))))`;

const luaStdinSource = `local line = io.read("*l") or "0"
print("main=" .. tostring((tonumber(line) or 0) + 5))`;

const schemeStdinSource = `(display "main=")
(display (read-char (current-input-port)))
(newline)`;

const cStdinSource = `#include <stdio.h>

int main(void) {
    int n = 0;
    if (scanf("%d", &n) != 1) {
        n = 0;
    }
    printf("main=%d\\n", n + 5);
    return 0;
}`;

const cppStdinSource = `#include <iostream>

int main() {
    int n = 0;
    std::cin >> n;
    std::cout << "main=" << (n + 5) << "\\n";
    return 0;
}`;

const cppUnicodeStdinSource = `#include<bits/stdc++.h>
using namespace std;
int main() {
    string s;
    cin>>s;
    cout<<s;
}`;

const objectiveCStdinSource = `#include <stdio.h>
#include <objc/runtime.h>
#include "Reader.h"

int main(void) {
    id reader = class_createInstance(objc_getClass("Reader"), 0);
    printf("main=%d\\n", [reader value]);
    return 0;
}`;

const objectiveCReaderHeaderSource = `#include <objc/runtime.h>

__attribute__((objc_root_class))
@interface Reader {
    Class isa;
}
- (int)value;
@end`;

const objectiveCReaderImplementationSource = `#include <stdio.h>
#include "Reader.h"

@implementation Reader
- (int)value {
    int n = 0;
    if (scanf("%d", &n) != 1) {
        n = 0;
    }
    return n + 5;
}
@end`;

const objectiveCFoundationStdinSource = `#include <stdio.h>
#import <Foundation/NSString.h>

int main(void) {
    int n = 0;
    if (scanf("%d", &n) != 1) {
        n = 0;
    }
    int value = n + 5;
    char buffer[] = "main=00";
    buffer[5] = (char)('0' + (value / 10) % 10);
    buffer[6] = (char)('0' + value % 10);
    NSString *line = [[NSString alloc] initWithUTF8String:buffer];
    printf("%s\\n", [line UTF8String]);
    [line release];
    return 0;
}`;

const objectiveCFoundationNSObjectStdinSource = `#include <stdio.h>
#include <objc/runtime.h>
#import <Foundation/NSObject.h>

int main(void) {
    int n = 0;
    if (scanf("%d", &n) != 1) {
        n = 0;
    }
    NSObject *object = [[NSObject alloc] init];
    printf("main=%d class=%s\\n", n + 5, object_getClassName(object));
    [object release];
    return 0;
}`;

const objectiveCFoundationConstantStringStdinSource = `#include <stdio.h>
#import <Foundation/NSString.h>

int main(void) {
    int n = 0;
    if (scanf("%d", &n) != 1) {
        n = 0;
    }
    NSString *line = @"main";
    printf("%s=%d\\n", [line UTF8String], n + 5);
    return 0;
}`;

const fortranStdinSource = `      PROGRAM MAIN
      INTEGER N
      READ *, N
      PRINT *, 'main=', N + 5
      END`;

const vStdinSource = `import os

struct Reply {
	value int
}

fn parse(line string) !int {
	return line.trim_space().int()
}

fn main() {
	reply := &Reply{
		value: parse(os.get_line()) or { 0 } + 5
	}
	println('main=\${reply.value}')
}`;

const vInvalidSource = `fn main() {
	x := 1 +
}`;

const cobolStdinSource = `identification division.
program-id. main.
data division.
working-storage section.
01 input-value pic x(20).
procedure division.
accept input-value.
display "main=" input-value.
stop run.`;

const configuredStdinRunTimeoutMs = Number(process.env.WASM_IDLE_STDIN_RUN_TIMEOUT_MS || '0') || 0;
const browserStdinTestTimeoutMs = Math.max(700_000, configuredStdinRunTimeoutMs + 120_000);
const runAllStdinBrowserCases = process.env.WASM_IDLE_RUN_REAL_BROWSER_STDIN === '1';
const runLispStdinBrowserCase = process.env.WASM_IDLE_RUN_REAL_BROWSER_LISP === '1';
const runFennelStdinBrowserCase = process.env.WASM_IDLE_RUN_REAL_BROWSER_FENNEL === '1';
const runRubyStdinBrowserCase = process.env.WASM_IDLE_RUN_REAL_BROWSER_RUBY === '1';
const selectedStdinBrowserLanguages = new Set<string>([
	...(runLispStdinBrowserCase ? ['LISP'] : []),
	...(runFennelStdinBrowserCase ? ['FENNEL'] : []),
	...(runRubyStdinBrowserCase ? ['RUBY'] : [])
]);
const skipSharedStdinBrowserCase = (language: string) =>
	(!runSharedStdinBrowserCases && selectedStdinBrowserLanguages.size === 0) ||
	(selectedStdinBrowserLanguages.size > 0 &&
		!runAllStdinBrowserCases &&
		!selectedStdinBrowserLanguages.has(language));
const runDotnetBrowserCases = process.env.WASM_IDLE_RUN_REAL_BROWSER_DOTNET === '1';
const runSharedStdinBrowserCases =
	runAllStdinBrowserCases || process.env.WASM_IDLE_RUN_REAL_BROWSER_STDIN_SHARED_ONLY === '1';
const sharedStdinBrowserCases = [
	{
		language: 'PYTHON',
		source: pythonStdinSource,
		stdinText: '68\n',
		expectedOutput: 'main=73',
		defaultRunTimeoutMs: 300_000
	},
	{
		language: 'JAVA',
		source: javaStdinSource,
		stdinText: '68 한글🙂\n',
		expectedOutput: 'main=73 한글🙂',
		defaultRunTimeoutMs: 300_000
	},
	{
		name: 'JAVA BufferedReader/BufferedWriter',
		language: 'JAVA',
		source: javaBufferedStdioSource,
		stdinText: '68 5\n',
		expectedOutput: 'main=73',
		defaultRunTimeoutMs: 300_000
	},
	{
		name: 'JAVA Formatter',
		language: 'JAVA',
		source: javaFormatterStdinSource,
		stdinText: '68 5\n',
		expectedOutput: 'main=73.00',
		defaultRunTimeoutMs: 300_000
	},
	{
		language: 'ELIXIR',
		source: elixirStdinSource,
		stdinText: '68\n',
		expectedOutput: 'main=73',
		defaultRunTimeoutMs: 300_000
	},
	{
		language: 'ASSEMBLYSCRIPT',
		source: assemblyScriptStdinSource,
		stdinText: '73\n',
		expectedOutput: 'main=73',
		defaultRunTimeoutMs: 180_000
	},
	{
		language: 'WAT',
		source: watStdinSource,
		stdinText: 'K\n',
		expectedOutput: 'main=75',
		defaultRunTimeoutMs: 180_000
	},
	{
		language: 'WASM',
		source: wasmStdinSource,
		stdinText: 'K\n',
		expectedOutput: 'main=75',
		defaultRunTimeoutMs: 180_000
	},
	{
		language: 'RUBY',
		source: rubyStdinSource,
		stdinText: '73\n',
		expectedOutput: 'main=73',
		defaultRunTimeoutMs: 300_000
	},
	{
		language: 'HASKELL',
		source: haskellStdinSource,
		stdinText: '68\n',
		expectedOutput: 'main=73',
		defaultRunTimeoutMs: 420_000
	},
	{
		language: 'R',
		source: rStdinSource,
		stdinText: '73\n',
		expectedOutput: 'main=73',
		defaultRunTimeoutMs: 300_000
	},
	{
		language: 'SQLITE',
		source: sqliteOutputSource,
		stdinText: '',
		expectedOutput: 'main=73',
		defaultRunTimeoutMs: 180_000
	},
	{
		language: 'DUCKDB',
		source: duckdbOutputSource,
		stdinText: '',
		expectedOutput: '{k=01000000-0000-0000-0000-000000000000}\t{k=1}\t41',
		defaultRunTimeoutMs: 180_000
	},
	{
		language: 'PHP',
		source: phpStdinSource,
		stdinText: '73\n',
		expectedOutput: 'main=73',
		defaultRunTimeoutMs: 300_000
	},
	{
		language: 'JAVASCRIPT',
		source: javascriptStdinSource,
		stdinText: '68\n',
		expectedOutput: 'main=73',
		defaultRunTimeoutMs: 240_000
	},
	{
		language: 'TYPESCRIPT',
		source: typescriptStdinSource,
		stdinText: '68\n',
		expectedOutput: 'main=73',
		defaultRunTimeoutMs: 240_000
	},
	{
		language: 'LUA',
		source: luaStdinSource,
		stdinText: '68\n',
		expectedOutput: 'main=73',
		defaultRunTimeoutMs: 240_000
	},
	{
		language: 'FENNEL',
		source: fennelStdinSource,
		stdinText: '68\n',
		expectedOutput: 'main=73',
		defaultRunTimeoutMs: 240_000
	},
	{
		language: 'LISP',
		source: schemeStdinSource,
		stdinText: 'K\n',
		expectedOutput: 'main=K',
		defaultRunTimeoutMs: 300_000
	},
	{
		language: 'ZIG',
		source: zigStdinSource,
		stdinText: '68\n',
		expectedOutput: 'main=73',
		defaultRunTimeoutMs: 300_000
	}
] as const;
// These runtimes pass stdin to the program in one batch, so the program starts at EOF.
const batchStdinBrowserLanguages = new Set<string>(['R']);
const clangStdinBrowserCases = [
	...(['C', 'CPP'] as const).map((language) => ({
		name: `${language} Wasm SIMD`,
		language,
		requiresCxxLayer: language === 'CPP',
		source: readFileSync(
			new URL('../../../scripts/fixtures/clang-simd.c', import.meta.url),
			'utf8'
		),
		stdinText: '17\n',
		expectedOutput: 'simd=17 sse=22 avx2=96 wasm=20'
	})),
	...(['C', 'CPP'] as const).map((language) => ({
		name: `${language} scalar SIMD override`,
		language,
		// Explicit compiler flags conservatively select the full sysroot, including for C.
		requiresCxxLayer: true,
		source: readFileSync(
			new URL('../../../scripts/fixtures/clang-simd-target.c', import.meta.url),
			'utf8'
		),
		argsInput: '-mno-simd128',
		stdinText: '17\n',
		expectedOutput: 'path=scalar value=22'
	})),
	{
		name: 'C',
		language: 'C',
		requiresCxxLayer: false,
		source: cStdinSource,
		stdinText: '68\n',
		expectedOutput: 'main=73'
	},
	{
		name: 'CPP',
		language: 'CPP',
		requiresCxxLayer: true,
		source: cppStdinSource,
		stdinText: '68\n',
		expectedOutput: 'main=73'
	},
	{
		name: 'CPP Unicode',
		language: 'CPP',
		requiresCxxLayer: true,
		source: cppUnicodeStdinSource,
		stdinText: '안녕\n',
		expectedOutput: '안녕'
	}
] as const;

let previewBuildReady: Promise<void> | null = null;
let previewServerPromise: ReturnType<typeof startBrowserPreviewServer> | null = null;

afterAll(async () => {
	const previewServer = await previewServerPromise?.catch(() => null);
	await previewServer?.close();
});

async function withBrowserPreview(action: (browserUrl: string) => Promise<void>) {
	await runWithBrowserProbeSessionLock(async () => {
		previewServerPromise ??= (async () => {
			const configuredBrowserUrl = process.env.WASM_IDLE_BROWSER_URL || '';
			const serverMode =
				process.env.WASM_IDLE_BROWSER_SERVER_MODE === 'dev' ? 'dev' : 'preview';
			const reuseProvidedBrowserUrl = shouldReuseProvidedBrowserUrl(configuredBrowserUrl);
			if (!reuseProvidedBrowserUrl && serverMode === 'preview') {
				previewBuildReady ??= runBrowserPreparationScripts(['build:preview'], {
					timeoutMs: 900_000
				});
				await previewBuildReady;
			}
			return reuseProvidedBrowserUrl
				? {
						origin: new URL(configuredBrowserUrl).origin,
						browserUrl: configuredBrowserUrl,
						close: async () => {}
					}
				: await startBrowserPreviewServer(
						configuredBrowserUrl
							? {
									origin: new URL(configuredBrowserUrl).origin,
									basePath: new URL(configuredBrowserUrl).pathname,
									serverMode
								}
							: { origin: 'http://localhost:4573', serverMode }
					);
		})();
		const previewServer = await previewServerPromise;
		await action(previewServer.browserUrl);
	});
}

describe('wasm-idle browser stdin connection', () => {
	for (const {
		defaultRunTimeoutMs,
		expectedOutput,
		language,
		source,
		stdinText,
		...label
	} of sharedStdinBrowserCases)
		it(
			`passes ${'name' in label ? label.name : language} input and output through its real browser runtime path`,
			{
				skip: skipSharedStdinBrowserCase(language),
				meta: {
					browser: true,
					requiredBrowser: !skipSharedStdinBrowserCase(language)
				},
				timeout: browserStdinTestTimeoutMs
			},
			async () => {
				expect.hasAssertions();

				await withBrowserPreview(async (browserUrl) => {
					const summary = await runStdinBrowserProbe({
						browserUrl,
						expectedOutput,
						language,
						runTimeoutMs: Number(
							process.env.WASM_IDLE_STDIN_RUN_TIMEOUT_MS || defaultRunTimeoutMs
						),
						sendEof: batchStdinBrowserLanguages.has(language),
						...(language === 'PHP' ? phpWorkspaceInput : {}),
						source,
						stdinText
					});
					expect(summary.transcript).toContain(expectedOutput);
				});
			}
		);

	function expectOnlySelectedDotnetRuntime(
		requests: string[],
		selectedLanguage: 'csharp' | 'fsharp' | 'vbnet'
	) {
		const paths = requests.map((request) => new URL(request).pathname);
		expect(
			paths.some(
				(path) =>
					path.includes(`/wasm-dotnet/runtime/${selectedLanguage}-single/`) ||
					path.includes(`/wasm-dotnet/runtime/layers/${selectedLanguage}-single-`)
			)
		).toBe(true);
		for (const language of ['csharp', 'fsharp', 'vbnet'] as const) {
			if (language === selectedLanguage) continue;
			expect(
				paths.some(
					(path) =>
						path.includes(`/wasm-dotnet/runtime/${language}`) ||
						path.includes(`/wasm-dotnet/runtime/layers/${language}-`)
				)
			).toBe(false);
		}
	}

	it(
		'passes C# stdin through a fresh dotnet browser runtime path',
		{
			skip: !runSharedStdinBrowserCases && !runDotnetBrowserCases,
			meta: {
				browser: true,
				requiredBrowser: runSharedStdinBrowserCases || runDotnetBrowserCases
			},
			timeout: browserStdinTestTimeoutMs
		},
		async () => {
			expect.hasAssertions();

			await withBrowserPreview(async (browserUrl) => {
				const summary = await runStdinBrowserProbe({
					browserUrl,
					expectedOutput: 'main=73',
					language: 'CSHARP',
					runTimeoutMs: Number(process.env.WASM_IDLE_STDIN_RUN_TIMEOUT_MS || '600000'),
					sendEof: true,
					waitForOutputBeforeStdin: 'value?',
					source: csharpStdinSource,
					stdinText: '73\n'
				});
				expect(summary.transcript).toContain('main=73');
				expect(summary.transcript).not.toContain('IO failure on output stream');
				expect(summary.transcript).not.toContain('unreachable');
				expectOnlySelectedDotnetRuntime(summary.runtimeRequests, 'csharp');
			});
		}
	);

	const csharpOutputStart = '[wasm-idle-csharp-output]';
	const csharpOutputEnd = '[/wasm-idle-csharp-output]';
	it.each([
		{
			name: 'Array.ConvertAll method-group delegates without a final input newline',
			source: `using System; class MainClass { static void Main() { var values = Array.ConvertAll(Console.ReadLine()!.Split(), int.Parse); Console.Write("${csharpOutputStart}"); Console.WriteLine(values[0] + values[1]); Console.Write("${csharpOutputEnd}"); } }`,
			stdinText: '19 23',
			expectedOutput: '42\n'
		},
		{
			name: 'top-level Array and Console with implicit System and no output newline',
			source: `var values = Array.ConvertAll(Console.ReadLine()!.Split(), int.Parse); Console.Write("${csharpOutputStart}"); Console.Write(values[0] + values[1]); Console.Write("${csharpOutputEnd}");`,
			stdinText: '19 23\n',
			expectedOutput: '42'
		},
		{
			name: 'class entry points and Array methods with implicit System',
			source: `class MainClass { static void Main() { Console.Write("${csharpOutputStart}"); var values = new[] { 20, 2, 10 }; Array.Sort(values); Array.Reverse(values); Console.WriteLine(string.Join(",", values)); Console.Write("${csharpOutputEnd}"); } }`,
			stdinText: '',
			expectedOutput: '20,10,2\n'
		},
		{
			name: 'repeated EOF after the final line without an input newline',
			source: `var result = Console.ReadLine() + ";" + (Console.ReadLine() is null) + ";" + (Console.ReadLine() is null) + ";" + Console.In.Read() + ";" + Console.In.Peek(); Console.Write("${csharpOutputStart}"); Console.Write(result); Console.Write("${csharpOutputEnd}");`,
			stdinText: '73',
			expectedOutput: '73;True;True;-1;-1'
		}
	])(
		'executes C# $name through the public browser runtime path',
		{
			skip: !runSharedStdinBrowserCases && !runDotnetBrowserCases,
			meta: {
				browser: true,
				requiredBrowser: runSharedStdinBrowserCases || runDotnetBrowserCases
			},
			timeout: browserStdinTestTimeoutMs
		},
		async ({ source, stdinText, expectedOutput }) => {
			expect.hasAssertions();
			await withBrowserPreview(async (browserUrl) => {
				const summary = await runStdinBrowserProbe({
					browserUrl,
					expectedOutput: `${csharpOutputStart}${expectedOutput.replaceAll('\n', '\r\n')}${csharpOutputEnd}`,
					language: 'CSHARP',
					sendEof: !!stdinText,
					runTimeoutMs: Number(process.env.WASM_IDLE_STDIN_RUN_TIMEOUT_MS || '600000'),
					source,
					stdinText
				});
				expect(summary.execution?.state).toMatchObject({
					language: 'CSHARP',
					status: 'completed',
					exitCode: 0
				});
				// Program-owned boundaries exclude Bash prompt/redraw traffic while
				// retaining the exact Console.Write versus Console.WriteLine bytes.
				const started = summary.transcript.split(csharpOutputStart);
				expect(started, summary.transcript).toHaveLength(2);
				const output = started[1].split(csharpOutputEnd);
				expect(output, summary.transcript).toHaveLength(2);
				expect(output[0].replaceAll('\r\n', '\n')).toBe(expectedOutput);
				expectOnlySelectedDotnetRuntime(summary.runtimeRequests, 'csharp');
			});
		}
	);

	it(
		'passes F# stdin through a fresh dotnet browser runtime path',
		{
			skip: !runSharedStdinBrowserCases && !runDotnetBrowserCases,
			meta: {
				browser: true,
				requiredBrowser: runSharedStdinBrowserCases || runDotnetBrowserCases
			},
			timeout: browserStdinTestTimeoutMs
		},
		async () => {
			expect.hasAssertions();

			await withBrowserPreview(async (browserUrl) => {
				const summary = await runStdinBrowserProbe({
					browserUrl,
					expectedOutput: 'main=73',
					language: 'FSHARP',
					runTimeoutMs: Number(process.env.WASM_IDLE_STDIN_RUN_TIMEOUT_MS || '600000'),
					sendEof: true,
					waitForOutputBeforeStdin: 'value?',
					source: fsharpStdinSource,
					stdinText: '73\n'
				});
				expect(summary.transcript).toContain('main=73');
				expect(summary.transcript).not.toContain('unreachable');
				expectOnlySelectedDotnetRuntime(summary.runtimeRequests, 'fsharp');
			});
		}
	);

	it.each(clangStdinBrowserCases)(
		'passes $name stdin through the browser wasm-clang runtime path',
		{
			skip:
				!runAllStdinBrowserCases &&
				process.env.WASM_IDLE_RUN_REAL_BROWSER_CLANG_STDIN !== '1',
			meta: {
				browser: true,
				requiredBrowser: !(
					!runAllStdinBrowserCases &&
					process.env.WASM_IDLE_RUN_REAL_BROWSER_CLANG_STDIN !== '1'
				)
			},
			timeout: browserStdinTestTimeoutMs
		},
		async (testCase) => {
			const { expectedOutput, language, source, stdinText } = testCase;
			expect.hasAssertions();

			await withBrowserPreview(async (browserUrl) => {
				const summary = await runStdinBrowserProbe({
					argsInput: 'argsInput' in testCase ? testCase.argsInput : '',
					browserUrl,
					expectedOutput,
					language,
					requireSharedArrayBuffer: false,
					runTimeoutMs: Number(process.env.WASM_IDLE_STDIN_RUN_TIMEOUT_MS || '420000'),
					source,
					stdinText
				});
				expect(summary.transcript).toContain(expectedOutput);
				await expectPinnedContainerClangAssets(browserUrl, summary.runtimeRequests, {
					cxx: testCase.requiresCxxLayer
				});
			});
		}
	);

	it(
		'reuses a precompiled <bits/stdc++.h> for later C++ stdin runs in the real browser',
		{
			skip:
				!runAllStdinBrowserCases &&
				process.env.WASM_IDLE_RUN_REAL_BROWSER_CLANG_STDIN !== '1',
			meta: {
				browser: true,
				requiredBrowser: !(
					!runAllStdinBrowserCases &&
					process.env.WASM_IDLE_RUN_REAL_BROWSER_CLANG_STDIN !== '1'
				)
			},
			timeout: browserStdinTestTimeoutMs
		},
		async () => {
			expect.hasAssertions();
			const stdcppSource = (offset: number) => `// precompiled header probe
#include <bits/stdc++.h>
using namespace std;
int main() {
	long long n;
	cin >> n;
	vector<long long> values{n, n + ${offset}};
	cout << "pch=" << accumulate(values.begin(), values.end(), 0LL) << endl;
}`;
			// The header is built in the background after the first compile, so later runs
			// keep editing the source until one compile reports that it used the header.
			const followUpRuns = [1, 2, 3, 4, 5].map((offset) => ({
				source: stdcppSource(offset),
				stdinText: '40\n',
				expectedOutput: `pch=${80 + offset}`
			}));

			await withBrowserPreview(async (browserUrl) => {
				const summary = await runStdinBrowserProbe({
					browserUrl,
					expectedOutput: 'pch=80',
					language: 'CPP',
					runTimeoutMs: Number(process.env.WASM_IDLE_STDIN_RUN_TIMEOUT_MS || '420000'),
					source: stdcppSource(0),
					stdinText: '40\n',
					followUpRuns
				});
				expect(summary.transcript).toContain('pch=80');
				expect(summary.followUpRuns.map((run) => run.output)).toEqual(
					followUpRuns.map((run) => expect.stringContaining(run.expectedOutput))
				);
				expect(
					summary.followUpRuns.some((run) =>
						run.progressLabels.includes('Compiled with precompiled <bits/stdc++.h>')
					)
				).toBe(true);
			});
		}
	);

	it(
		'remembers early C++ output after each run fills the terminal history',
		{
			skip:
				!runAllStdinBrowserCases &&
				process.env.WASM_IDLE_RUN_REAL_BROWSER_CLANG_STDIN !== '1',
			meta: {
				browser: true,
				requiredBrowser:
					runAllStdinBrowserCases ||
					process.env.WASM_IDLE_RUN_REAL_BROWSER_CLANG_STDIN === '1'
			},
			timeout: browserStdinTestTimeoutMs
		},
		async () => {
			await withBrowserPreview(async (browserUrl) => {
				const source = (marker: string) => `#include <stdio.h>
int main() {
	puts("${marker}");
	fflush(stdout);
	char input[8];
	if (!fgets(input, sizeof(input), stdin)) return 1;
	for (int i = 0; i < 1100; ++i)
		puts("0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef");
	puts("output complete");
}`;
				const result = await runStdinBrowserProbe({
					browserUrl,
					language: 'CPP',
					source: source('first marker'),
					expectedOutput: 'first marker',
					waitForOutputBeforeStdin: 'first marker',
					stdinText: 'go\n',
					followUpRuns: [
						{
							source: source('second marker'),
							expectedOutput: 'second marker',
							stdinText: 'go\n'
						}
					]
				});
				expect(result.expectedOutputObserved).toBe(true);
				expect(result.followUpRuns[0].expectedOutputObserved).toBe(true);
				for (const tail of [result.transcript, result.followUpRuns[0].output]) {
					expect(tail).toHaveLength(64 * 1024);
					expect(tail).toContain('output complete');
					expect(tail).not.toContain('marker');
				}
			});
		}
	);

	it(
		'reports the failing C++ edit and its compiler diagnostics',
		{
			skip:
				!runAllStdinBrowserCases &&
				process.env.WASM_IDLE_RUN_REAL_BROWSER_CLANG_STDIN !== '1',
			meta: {
				browser: true,
				requiredBrowser:
					runAllStdinBrowserCases ||
					process.env.WASM_IDLE_RUN_REAL_BROWSER_CLANG_STDIN === '1'
			},
			timeout: browserStdinTestTimeoutMs
		},
		async () => {
			await withBrowserPreview(async (browserUrl) => {
				const program = (marker: string) =>
					`extern "C" int puts(const char *); int main() { puts("${marker}"); }`;
				const error = await runStdinBrowserProbe({
					browserUrl,
					language: 'CPP',
					source: program('initial-ok'),
					stdinText: '',
					expectedOutput: 'initial-ok',
					followUpRuns: [
						{
							source: program('first-edit-ok'),
							stdinText: '',
							expectedOutput: 'first-edit-ok'
						},
						{
							source: '#error invalid_followup_source',
							stdinText: '',
							expectedOutput: 'second-edit-ok'
						}
					]
				}).then(
					() => expect.unreachable('the C++ compiler should reject the second edit'),
					(error: Error) => error
				);

				expect(error.message).toMatch(/^CPP follow-up 2:/u);
				expect(error.cause).toBeInstanceOf(Error);
				expect((error.cause as Error).message).toContain('follow-up run failed');
				const summary = JSON.parse(
					error.message.slice(error.message.lastIndexOf('\n{\n') + 1)
				);
				expect(summary).toMatchObject({
					expectedOutput: 'second-edit-ok',
					execution: {
						state: {
							id: expect.any(Number),
							language: 'CPP',
							status: 'failed',
							exitCode: null
						}
					},
					pageErrors: expect.any(Array),
					transcript: expect.stringContaining('invalid_followup_source')
				});
			});
		}
	);

	it(
		'links a C-selected response-file C++ program in the real browser',
		{
			skip:
				!runAllStdinBrowserCases &&
				process.env.WASM_IDLE_RUN_REAL_BROWSER_CLANG_STDIN !== '1',
			meta: {
				browser: true,
				requiredBrowser:
					runAllStdinBrowserCases ||
					process.env.WASM_IDLE_RUN_REAL_BROWSER_CLANG_STDIN === '1'
			},
			timeout: browserStdinTestTimeoutMs
		},
		async () => {
			expect.hasAssertions();

			await withBrowserPreview(async (browserUrl) => {
				const summary = await runStdinBrowserProbe({
					activePath: 'main.c',
					argsInput: '@flags.rsp',
					browserUrl,
					expectedOutput: 'main=73',
					language: 'C',
					requireSharedArrayBuffer: false,
					runTimeoutMs: Number(process.env.WASM_IDLE_STDIN_RUN_TIMEOUT_MS || '420000'),
					source: `extern "C" int printf(const char *, ...);

int main() {
    int *values = new int[3]{70, 1, 2};
    printf("main=%d\\n", values[0] + values[1] + values[2]);
    delete[] values;
    return 0;
}`,
					stdinText: '',
					workspaceFiles: [{ path: 'flags.rsp', content: '-x c++ -std=c++20' }]
				});
				expect(summary.transcript).toContain('main=73');
				// The response file selects -x c++ even though the editor language is C.
				await expectPinnedContainerClangAssets(browserUrl, summary.runtimeRequests, {
					cxx: true
				});
			});
		}
	);

	it(
		'passes Objective-C stdin through the browser wasm-clang and libobjc2 runtime path',
		{
			skip:
				!runAllStdinBrowserCases &&
				process.env.WASM_IDLE_RUN_REAL_BROWSER_OBJECTIVEC !== '1',
			meta: {
				browser: true,
				requiredBrowser: !(
					!runAllStdinBrowserCases &&
					process.env.WASM_IDLE_RUN_REAL_BROWSER_OBJECTIVEC !== '1'
				)
			},
			timeout: browserStdinTestTimeoutMs
		},
		async () => {
			expect.hasAssertions();

			await withBrowserPreview(async (browserUrl) => {
				const summary = await runStdinBrowserProbe({
					activePath: 'main.m',
					browserUrl,
					expectedOutput: 'main=73',
					language: 'OBJC',
					requireSharedArrayBuffer: false,
					runTimeoutMs: Number(process.env.WASM_IDLE_STDIN_RUN_TIMEOUT_MS || '420000'),
					source: objectiveCStdinSource,
					stdinText: '68\n',
					workspaceFiles: [
						{ path: 'Reader.h', content: objectiveCReaderHeaderSource },
						{ path: 'Reader.m', content: objectiveCReaderImplementationSource }
					]
				});
				expect(summary.transcript).toContain('main=73');
			});
		}
	);

	it(
		'passes Objective-C Foundation stdin through the browser wasm-clang and GNUstep runtime path',
		{
			skip:
				!runAllStdinBrowserCases &&
				process.env.WASM_IDLE_RUN_REAL_BROWSER_OBJECTIVEC !== '1' &&
				process.env.WASM_IDLE_RUN_REAL_BROWSER_OBJECTIVEC_FOUNDATION_INIT !== '1',
			meta: {
				browser: true,
				requiredBrowser: !(
					!runAllStdinBrowserCases &&
					process.env.WASM_IDLE_RUN_REAL_BROWSER_OBJECTIVEC !== '1' &&
					process.env.WASM_IDLE_RUN_REAL_BROWSER_OBJECTIVEC_FOUNDATION_INIT !== '1'
				)
			},
			timeout: browserStdinTestTimeoutMs
		},
		async () => {
			expect.hasAssertions();

			await withBrowserPreview(async (browserUrl) => {
				const summary = await runStdinBrowserProbe({
					activePath: 'main.m',
					browserUrl,
					expectedOutput: 'main=73',
					language: 'OBJC',
					requireSharedArrayBuffer: false,
					runTimeoutMs: Number(process.env.WASM_IDLE_STDIN_RUN_TIMEOUT_MS || '420000'),
					source: objectiveCFoundationStdinSource,
					stdinText: '68\n'
				});
				expect(summary.transcript).toContain('main=73');
			});
		}
	);

	it(
		'passes Objective-C Foundation NSObject stdin through the browser GNUstep runtime path',
		{
			skip:
				!runAllStdinBrowserCases &&
				process.env.WASM_IDLE_RUN_REAL_BROWSER_OBJECTIVEC !== '1',
			meta: {
				browser: true,
				requiredBrowser: !(
					!runAllStdinBrowserCases &&
					process.env.WASM_IDLE_RUN_REAL_BROWSER_OBJECTIVEC !== '1'
				)
			},
			timeout: browserStdinTestTimeoutMs
		},
		async () => {
			expect.hasAssertions();

			await withBrowserPreview(async (browserUrl) => {
				const summary = await runStdinBrowserProbe({
					activePath: 'main.m',
					browserUrl,
					expectedOutput: 'main=73',
					language: 'OBJC',
					requireSharedArrayBuffer: false,
					runTimeoutMs: Number(process.env.WASM_IDLE_STDIN_RUN_TIMEOUT_MS || '420000'),
					source: objectiveCFoundationNSObjectStdinSource,
					stdinText: '68\n'
				});
				expect(summary.transcript).toContain('main=73');
			});
		}
	);

	it(
		'passes Objective-C Foundation constant NSString stdin through the browser GNUstep runtime path',
		{
			skip:
				!runAllStdinBrowserCases &&
				process.env.WASM_IDLE_RUN_REAL_BROWSER_OBJECTIVEC !== '1',
			meta: {
				browser: true,
				requiredBrowser: !(
					!runAllStdinBrowserCases &&
					process.env.WASM_IDLE_RUN_REAL_BROWSER_OBJECTIVEC !== '1'
				)
			},
			timeout: browserStdinTestTimeoutMs
		},
		async () => {
			expect.hasAssertions();

			await withBrowserPreview(async (browserUrl) => {
				const summary = await runStdinBrowserProbe({
					activePath: 'main.m',
					browserUrl,
					expectedOutput: 'main=73',
					language: 'OBJC',
					requireSharedArrayBuffer: false,
					runTimeoutMs: Number(process.env.WASM_IDLE_STDIN_RUN_TIMEOUT_MS || '420000'),
					source: objectiveCFoundationConstantStringStdinSource,
					stdinText: '68\n'
				});
				expect(summary.transcript).toContain('main=73');
			});
		}
	);

	it(
		'passes Fortran stdin through the browser f2c and wasm-clang runtime path',
		{
			skip:
				!runAllStdinBrowserCases && process.env.WASM_IDLE_RUN_REAL_BROWSER_FORTRAN !== '1',
			meta: {
				browser: true,
				requiredBrowser: !(
					!runAllStdinBrowserCases &&
					process.env.WASM_IDLE_RUN_REAL_BROWSER_FORTRAN !== '1'
				)
			},
			timeout: browserStdinTestTimeoutMs
		},
		async () => {
			expect.hasAssertions();

			await withBrowserPreview(async (browserUrl) => {
				const summary = await runStdinBrowserProbe({
					browserUrl,
					expectedOutput: 'main=',
					language: 'FORTRAN',
					requireSharedArrayBuffer: false,
					runTimeoutMs: Number(process.env.WASM_IDLE_STDIN_RUN_TIMEOUT_MS || '420000'),
					source: fortranStdinSource,
					stdinText: '68\n'
				});
				expect(summary.transcript).toContain('main=');
				expect(summary.transcript).toContain('73');
			});
		}
	);

	it(
		'passes PostgreSQL preloaded stdin through the browser PGlite runtime path',
		{
			skip:
				!runAllStdinBrowserCases &&
				process.env.WASM_IDLE_RUN_REAL_BROWSER_POSTGRESQL !== '1',
			meta: {
				browser: true,
				requiredBrowser: !(
					!runAllStdinBrowserCases &&
					process.env.WASM_IDLE_RUN_REAL_BROWSER_POSTGRESQL !== '1'
				)
			},
			timeout: browserStdinTestTimeoutMs
		},
		async () => {
			expect.hasAssertions();

			await withBrowserPreview(async (browserUrl) => {
				const summary = await runStdinBrowserProbe({
					activePath: 'main.sql',
					browserUrl,
					expectedOutput: 'engine=PostgreSQL',
					language: 'POSTGRESQL',
					preloadStdin: true,
					requireSharedArrayBuffer: false,
					runTimeoutMs: Number(process.env.WASM_IDLE_STDIN_RUN_TIMEOUT_MS || '420000'),
					source: postgresqlStdinSource,
					stdinText: '30\n38\n'
				});
				expect(summary.transcript).toMatch(/result\s+main=73/);
				expect(summary.transcript).toMatch(/engine\s+engine=PostgreSQL/);
				expect(
					summary.runtimeRequests.some((request) =>
						new URL(request).pathname.includes('/wasm-postgresql/assets/pglite-')
					)
				).toBe(true);
			});
		}
	);

	it(
		'passes COBOL stdin through the browser GnuCOBOL and llvm-core runtime path',
		{
			skip: !runAllStdinBrowserCases && process.env.WASM_IDLE_RUN_REAL_BROWSER_COBOL !== '1',
			meta: {
				browser: true,
				requiredBrowser: !(
					!runAllStdinBrowserCases && process.env.WASM_IDLE_RUN_REAL_BROWSER_COBOL !== '1'
				)
			},
			timeout: browserStdinTestTimeoutMs
		},
		async () => {
			expect.hasAssertions();

			await withBrowserPreview(async (browserUrl) => {
				const summary = await runStdinBrowserProbe({
					activePath: 'main.cob',
					browserUrl,
					expectedOutput: 'main=73',
					language: 'COBOL',
					requireSharedArrayBuffer: false,
					runTimeoutMs: Number(process.env.WASM_IDLE_STDIN_RUN_TIMEOUT_MS || '420000'),
					source: cobolStdinSource,
					stdinText: '73\n'
				});
				expect(summary.transcript).toContain('main=73');
			});
		}
	);

	const runVBrowserCases =
		runAllStdinBrowserCases || process.env.WASM_IDLE_RUN_REAL_BROWSER_V === '1';

	it(
		'passes V stdin through the browser V compiler and llvm-core runtime path',
		{
			skip: !runVBrowserCases,
			meta: { browser: true, requiredBrowser: runVBrowserCases },
			timeout: browserStdinTestTimeoutMs
		},
		async () => {
			expect.hasAssertions();

			await withBrowserPreview(async (browserUrl) => {
				const summary = await runStdinBrowserProbe({
					activePath: 'main.v',
					browserUrl,
					expectedOutput: 'main=73',
					language: 'V',
					requireSharedArrayBuffer: false,
					runTimeoutMs: Number(process.env.WASM_IDLE_STDIN_RUN_TIMEOUT_MS || '420000'),
					source: vStdinSource,
					stdinText: '68\n'
				});
				expect(summary.transcript).toContain('main=73');
			});
		}
	);

	it(
		'runs the default V editor sample with terminal stdin in the browser',
		{
			skip: !runVBrowserCases,
			meta: { browser: true, requiredBrowser: runVBrowserCases },
			timeout: browserStdinTestTimeoutMs
		},
		async () => {
			expect.hasAssertions();

			await withBrowserPreview(async (browserUrl) => {
				const summary = await runStdinBrowserProbe({
					activePath: 'main.v',
					browserUrl,
					expectedOutput: 'fibonacci=89',
					language: 'V',
					requireSharedArrayBuffer: false,
					runTimeoutMs: Number(process.env.WASM_IDLE_STDIN_RUN_TIMEOUT_MS || '420000'),
					source: editorDefaults.v,
					stdinText: '10\n'
				});
				expect(summary.transcript).toContain('fibonacci=89');
			});
		}
	);

	it(
		'reports V compiler diagnostics from the browser V compiler',
		{
			skip: !runVBrowserCases,
			meta: { browser: true, requiredBrowser: runVBrowserCases },
			timeout: browserStdinTestTimeoutMs
		},
		async () => {
			expect.hasAssertions();

			await withBrowserPreview(async (browserUrl) => {
				// The failed compilation ends the run, so the probe rejects with the transcript.
				await expect(
					runStdinBrowserProbe({
						activePath: 'main.v',
						browserUrl,
						expectedOutput: 'invalid expression: unexpected token',
						language: 'V',
						requireSharedArrayBuffer: false,
						runTimeoutMs: Number(
							process.env.WASM_IDLE_STDIN_RUN_TIMEOUT_MS || '420000'
						),
						source: vInvalidSource,
						stdinText: ''
					})
				).rejects.toThrow(
					/"status": "failed"[\s\S]*main\.v:3:1:[\s\S]*invalid expression: unexpected token/
				);
			});
		}
	);

	it(
		'passes VB.NET stdin through a fresh dotnet browser runtime path',
		{
			skip: !runSharedStdinBrowserCases && !runDotnetBrowserCases,
			meta: {
				browser: true,
				requiredBrowser: runSharedStdinBrowserCases || runDotnetBrowserCases
			},
			timeout: browserStdinTestTimeoutMs
		},
		async () => {
			expect.hasAssertions();

			await withBrowserPreview(async (browserUrl) => {
				const summary = await runStdinBrowserProbe({
					browserUrl,
					expectedOutput: 'main=73',
					language: 'VBNET',
					runTimeoutMs: Number(process.env.WASM_IDLE_STDIN_RUN_TIMEOUT_MS || '600000'),
					sendEof: true,
					waitForOutputBeforeStdin: 'value?',
					source: vbnetStdinSource,
					stdinText: '73\n'
				});
				expect(summary.transcript).toContain('main=73');
				expectOnlySelectedDotnetRuntime(summary.runtimeRequests, 'vbnet');
			});
		}
	);
});
