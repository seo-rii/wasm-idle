// @vitest-environment node
import { chromium, type Browser } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addBrowserTestCookies } from '../../../scripts/browser-test-cookies.mjs';
import { disableBrowserPrewarm } from '../../../scripts/browser-test-prewarm.mjs';
import { startBrowserPreviewServer } from '../../../scripts/browser-preview-server.mjs';
import { resolveChromiumExecutable } from '../../../scripts/rust-browser-probe-lib.mjs';
import { isStdinEditorReady } from '../../../scripts/stdin-browser-probe-lib.mjs';

const enabled = process.env.WASM_IDLE_RUN_JSPI_BROWSER === '1';
describe.skipIf(!enabled)('interactive stdin on ordinary pages', () => {
	let server: { browserUrl: string; close: () => Promise<void> };
	let browser: Browser;
	beforeAll(async () => {
		server = process.env.WASM_IDLE_BROWSER_URL
			? { browserUrl: process.env.WASM_IDLE_BROWSER_URL, close: async () => {} }
			: await startBrowserPreviewServer({
					origin: 'http://127.0.0.1:48694',
					isolated: false
				});
		browser = await chromium.launch({
			executablePath: await resolveChromiumExecutable(
				process.env.WASM_IDLE_CHROMIUM_EXECUTABLE || ''
			)
		});
	}, 180_000);
	afterAll(async () => {
		await browser?.close();
		await server?.close();
	});

	it.each([
		{
			language: 'ELIXIR',
			filename: 'main.exs',
			content: String.raw`line = IO.gets("wasm-idle-guest-ready\n")
IO.puts("echo[#{String.trim(line)}]")
if IO.gets("") == :eof, do: IO.puts("done")`
		},
		{
			language: 'ERLANG',
			filename: 'main.erl',
			content: String.raw`Line = io:get_line("wasm-idle-guest-ready\n"),
io:format("echo[~ts]~n", [lists:delete(10, Line)]),
case io:get_line("") of eof -> io:format("done~n"); _ -> ok end.`
		},
		{
			language: 'R',
			filename: 'main.R',
			content: String.raw`cat("wasm-idle-guest-ready\n")
line <- readLines(stdin(), n = 1L)
cat(sprintf("echo[%s]\n", line))
if (!length(readLines(stdin(), n = 1L))) cat("done\n")`
		},
		{ language: 'GOLFSCRIPT', filename: 'main.gs', content: String.raw`'guest:'\+` },
		{
			language: 'RUBY',
			filename: 'main.rb',
			content: `puts "wasm-idle-guest-ready"
line = STDIN.gets
puts "echo[#{line.chomp}]"
puts "done" if STDIN.gets.nil?`
		},
		{
			language: 'RUST',
			filename: 'main.rs',
			content: `use std::io::{self, BufRead, Write};
fn main() {
    println!("wasm-idle-guest-ready");
    io::stdout().flush().unwrap();
    let mut input = io::stdin().lock().lines();
    println!("echo[{}]", input.next().unwrap().unwrap());
    if input.next().is_none() { println!("done"); }
}`
		},
		{
			language: 'D',
			filename: 'main.d',
			content: `import std.stdio;
import std.string;
void main() {
    writeln("wasm-idle-guest-ready");
    stdout.flush();
    auto line = stdin.readln();
    writeln("echo[", line.chomp(), "]");
    stdout.flush();
    if (stdin.readln().length == 0) writeln("done");
}`
		},
		{
			language: 'COBOL',
			filename: 'main.cob',
			content: `identification division.
program-id. terminal-input.
data division.
working-storage section.
01 reply pic x(80).
procedure division.
    display "wasm-idle-guest-ready"
    accept reply
    display "echo[" function trim(reply trailing) "]"
    accept reply
    if reply = spaces display "done" end-if
    stop run.
`
		},
		{
			language: 'V',
			filename: 'main.v',
			content: `import os
fn main() {
	println('wasm-idle-guest-ready')
	line := os.get_line().trim_space()
	println('echo[' + line + ']')
	if os.get_line() == '' { println('done') }
}`
		},
		{
			language: 'ZIG',
			filename: 'main.zig',
			content: String.raw`const std = @import("std");
pub fn main(init: std.process.Init) !void {
    var in_buf: [256]u8 = undefined;
    var out_buf: [256]u8 = undefined;
    var input = std.Io.File.stdin().readerStreaming(init.io, &in_buf);
    var output = std.Io.File.stdout().writerStreaming(init.io, &out_buf);
    try output.interface.writeAll("wasm-idle-guest-ready\n");
    try output.interface.flush();
    const line = (try input.interface.takeDelimiter('\n')) orelse return;
    try output.interface.print("echo[{s}]\n", .{line});
    try output.interface.flush();
    if (try input.interface.takeDelimiter('\n') == null) {
        try output.interface.writeAll("done\n");
        try output.interface.flush();
    }
}`
		},
		{
			language: 'DART',
			filename: 'main.dart',
			content:
				"import 'dart:io'; void main() { print('wasm-idle-guest-ready'); print('echo[${stdin.readLineSync()}]'); if (stdin.readLineSync() == null) print('done'); }"
		},
		{
			language: 'AWK',
			filename: 'main.awk',
			content:
				'BEGIN { print "wasm-idle-guest-ready"; fflush() } { print "echo[" $0 "]"; fflush() } END { print "done" }'
		},
		{
			language: 'JAVASCRIPT',
			filename: 'main.js',
			content:
				"console.log('wasm-idle-guest-ready'); const input = require('fs').readFileSync(0, 'utf8'); console.log('echo[' + input.trim() + ']'); console.log('done');"
		}
	])(
		'runs real $language, reads delayed UTF-8 and exits on EOF',
		async ({ language, filename, content }) => {
			const messageOnly = [
				'V',
				'ZIG',
				'COBOL',
				'D',
				'ELIXIR',
				'ERLANG',
				'RUST',
				'RUBY',
				'GOLFSCRIPT',
				'AWK',
				'R'
			].includes(language);
			const context = await browser.newContext({
				serviceWorkers: messageOnly ? 'block' : 'allow'
			});
			try {
				await addBrowserTestCookies(context, server.browserUrl);
				await disableBrowserPrewarm(context);
				await context.addInitScript(
					({ language, filename, content }) => {
						localStorage.setItem(
							'wasm-idle:example-workspace:v3',
							JSON.stringify({
								version: 6,
								language,
								activePath: filename,
								files: [{ path: filename, content }],
								lspEnabled: false
							})
						);
					},
					{ language, filename, content }
				);
				const page = await context.newPage();
				await page.goto(server.browserUrl, { waitUntil: 'domcontentloaded' });
				await page.waitForFunction(isStdinEditorReady, language, { timeout: 90_000 });
				await page.waitForFunction(
					(blocked) =>
						(navigator.serviceWorker.controller === null) === blocked &&
						!document.querySelector('[aria-label="Preloaded stdin"]'),
					messageOnly
				);
				expect(
					await page.evaluate(() => [crossOriginIsolated, typeof SharedArrayBuffer])
				).toEqual([false, 'undefined']);
				await page.locator('button.action-button--run').click();
				const transcript = page.getByTestId('terminal-debug-output');
				const waitOutput = async (text: string, timeout = 90_000) => {
					await page.waitForFunction(
						(expected) => {
							const state = (window as any).__wasmIdleDebug.getExecutionState();
							return (
								document
									.querySelector('[data-testid="terminal-debug-output"]')
									?.textContent?.includes(expected) || state.endedAt !== null
							);
						},
						text,
						{ timeout }
					);
					const output = await transcript.textContent();
					if (!output?.includes(text)) {
						const failure = await page.evaluate(() => {
							const { status, stage, error } = (window as any).__wasmIdleDebug.getExecutionState();
							return [status, stage, error].filter(Boolean).join(' • ');
						});
						throw new Error(`Missing ${JSON.stringify(text)} (${failure})\n${output}`);
					}
				};
				// The GolfScript interpreter initializes its stack at EOF.
				if (language === 'GOLFSCRIPT') {
					await page.waitForFunction(
						() => {
							const state = (window as any).__wasmIdleDebug.getExecutionState();
							return ['running', 'waiting-input'].includes(state.status) || state.endedAt !== null;
						},
						undefined,
						{ timeout: 210_000 }
					);
					await page.evaluate(() => (window as any).__wasmIdleDebug.writeTerminalInput('한글🙂', false));
				} else {
					await waitOutput('wasm-idle-guest-ready', messageOnly ? 210_000 : 90_000);
					await page.evaluate(() => (window as any).__wasmIdleDebug.writeTerminalInput('한글🙂\n', false));
					if (language !== 'JAVASCRIPT') await waitOutput('echo[한글🙂]');
				}
				await page.evaluate(() => (window as any).__wasmIdleDebug.writeTerminalInput('', true));
				if (language === 'GOLFSCRIPT') {
					await waitOutput('guest:한글🙂');
				} else {
					await waitOutput('done');
					expect(await transcript.textContent()).toContain('echo[한글🙂]');
				}
				await page.waitForFunction(
					() => (window as any).__wasmIdleDebug.getExecutionState().status === 'completed'
				);
			} finally {
				await context.close();
			}
		},
		360_000
	);
});
