import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import { BUSYBOX_SHELL_COMMANDS } from '../runtimes/wasm-busybox/commands.mjs';
import { addBrowserTestCookies } from './browser-test-cookies.mjs';
import { resolveChromiumExecutable } from './rust-browser-probe-lib.mjs';

const root = new URL('../', import.meta.url),
	dir = fileURLToPath(root);
const bundle = async (options) =>
	(
		await build({
			absWorkingDir: dir,
			bundle: true,
			format: 'esm',
			target: 'es2022',
			write: false,
			...options
		})
	).outputFiles[0].contents;
const [host, worker] = await Promise.all([
	bundle({
		stdin: {
			contents: `import {MemoryFileSystem} from '@wasm-idle/container'; import {PrivateContainerShell} from './src/lib/container/private-shell.ts'; export {MemoryFileSystem, PrivateContainerShell}; export { createWebsiteToolchainConfiguration } from './src/lib/playground/container/release.ts';`,
			resolveDir: dir
		}
	}),
	bundle({ entryPoints: ['src/lib/container/private-shell-worker.ts'] })
]);
const server = createServer(async (req, res) => {
	try {
		const path = new URL(req.url, 'http://localhost').pathname;
		if (path === '/') {
			res.setHeader('Content-Type', 'text/html');
			res.end('<!doctype html><title>GNU Bash terminal</title>');
		} else if (path === '/start.js' || path === '/private-shell-worker.js') {
			res.setHeader('Content-Type', 'text/javascript');
			res.end(path === '/start.js' ? host : worker);
		} else if (
			/^\/(wasm-bash-private\/[a-z.]+|container-app\/objects\/[a-f0-9]{64}\/[a-z0-9.-]+)$/.test(
				path
			)
		) {
			res.setHeader('Content-Type', 'application/octet-stream');
			res.end(await readFile(new URL('static' + path, root)));
		} else {
			res.writeHead(404);
			res.end();
		}
	} catch (e) {
		res.writeHead(500);
		res.end(String(e));
	}
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const origin = 'http://127.0.0.1:' + server.address().port;
let browser;
try {
	browser = await chromium.launch({
		executablePath: await resolveChromiumExecutable(),
		headless: true
	});
	const context = await browser.newContext({ serviceWorkers: 'block' });
	await addBrowserTestCookies(context, origin);
	const page = await context.newPage();
	await page.goto(origin);
	const result = await page.evaluate(async (commands) => {
		if (crossOriginIsolated || typeof SharedArrayBuffer !== 'undefined')
			throw new Error('Probe needs ordinary memory');
		const { PrivateContainerShell, MemoryFileSystem, createWebsiteToolchainConfiguration } =
			await import('/start.js');
		const fs = new MemoryFileSystem(),
			encoder = new TextEncoder(),
			decoder = new TextDecoder();
		fs.mkdir('/workspace/C', { recursive: true });
		fs.writeFile('/workspace/C/edit.txt', encoder.encode('from-editor\n'));
		let output = '';
		const createShell = () =>
			new PrivateContainerShell({
				root: location.href,
				loadToolchain: () => createWebsiteToolchainConfiguration(location.href),
				fs,
				commands,
				languages: ['C', 'RUST'],
				output: (_s, b) => (output += decoder.decode(b, { stream: true }))
			});
		let shell = createShell();
		const wait = async (regex, timeout = 15000) => {
			const until = Date.now() + timeout;
			while (!regex.test(output)) {
				if (Date.now() > until)
					throw new Error(regex + ': ' + JSON.stringify(output.slice(-3000)));
				await new Promise((r) => setTimeout(r, 15));
			}
		};
		const call = (method, args = []) => shell.call(method, args, AbortSignal.timeout(10000));
		try {
			await call('shellStart', [{ cwd: '/workspace/C', env: { PS1: 'term$ ' } }]);
			await call('shellWrite', ['e']);
			await wait(/term\$ e$/);
			await call('shellWrite', ['cho typo']);
			await wait(/echo typo$/);
			await call('shellWrite', ['\x7f']);
			await call('shellWrite', ['e\n']);
			await wait(/\ntype\r?\n/);
			await call('shellWrite', [
				'if read -t 0; then echo unexpected-input; else echo tty-empty; fi; ' +
					'if read -t 0 < edit.txt; then echo file-ready; fi\n'
			]);
			await wait(/\ntty-empty\r?\nfile-ready\r?\n/);
			await call('shellWrite', [
				'if read -t 0; then read -r queued; echo "tty-ready=$queued"; fi\npasted\n'
			]);
			await wait(/\ntty-ready=pasted\r?\n/);
			await call('shellWrite', [
				'name=first; printf \'SHELL:%s:%s\\n\' "$BASH_VERSION" "$name"\n'
			]);
			await wait(/SHELL:5\.3[^:\n]*:first/);
			await call('shellWrite', ['cat edit.txt | tr a-z A-Z > from-shell; cat from-shell\n']);
			await wait(/FROM-EDITOR\r?\n/);
			await call('shellWrite', ['printf \'keep:%s:%s\\n\' "$name" ']);
			await call('shellSetDirectory', ['RUST']);
			await call('shellWrite', ['"$PWD"\n']);
			await wait(/keep:first:\/workspace\/RUST/);
			fs.writeFile('/workspace/RUST/fresh', encoder.encode('fresh-editor\n'));
			await call('shellWrite', [
				"printf 'seen=%s\\n' \"$(<fresh)\"; printf 'stdin> '; IFS= read -r x; printf 'got=%s\\n' \"$x\"\n"
			]);
			await wait(/seen=fresh-editor/);
			await call('shellWrite', ['안녕\n']);
			await wait(/got=안녕/);
			await call('shellResize', [91, 37]);
			await call('shellSuspend');
			await call('shellResume');
			await call('shellWrite', ['printf \'geometry-%s-%s\\n\' "$COLUMNS" "$LINES"\n']);
			await wait(/geometry-91-37/);
			fs.writeFile('/workspace/RUST/race', encoder.encode('initial'));
			await call('shellWrite', [
				"printf pending > race; printf 'conflict-ready\\n'; IFS= read -r answer\n"
			]);
			await wait(/\nconflict-ready\r?\n/);
			fs.writeFile('/workspace/RUST/race', encoder.encode('newer-editor'));
			await call('shellWrite', ['done\n']);
			await call('shellWrite', ['printf \'resolved-%s\\n\' "$(<race)"\n']);
			await wait(/resolved-newer-editor/);
			fs.writeFile(
				'/workspace/RUST/demo.c',
				encoder.encode(
					'#include <stdio.h>\nint main(int argc, char **argv) { printf("program-%s\\n", argv[1]); return 0; }\n'
				)
			);
			await call('shellWrite', [
				'clang demo.c -o demo && ./demo direct && wasm-run demo explicit\n'
			]);
			await wait(/program-direct\r?\n/, 90000);
			await wait(/program-explicit\r?\n/);
			await call('shellWrite', ['cat; printf \'interrupt=%s\\n\' "$?"\n']);
			await new Promise((r) => setTimeout(r, 150));
			await call('shellWrite', ['tool-input\n']);
			await wait(/tool-input/);
			await call('shellInterrupt');
			await wait(/interrupt=130/);
			await call('shellWrite', ["trap 'echo REAL-EXIT' EXIT; echo ready-for-eof\n"]);
			await wait(/\nready-for-eof\r?\n/);
			await call('shellWrite', ['echo unsafe > should-not-execute']);
			await call('shellEof');
			await wait(/Shell exited/);
			if (
				!output.includes('REAL-EXIT') ||
				fs.readdir('/workspace/RUST').includes('should-not-execute')
			)
				throw new Error('Readline EOF accepted an unfinished command');
			shell.dispose();
			shell = createShell();
			await call('shellStart', [{ cwd: '/workspace/C' }]);
			await call('shellWrite', ['echo compute-only; while :; do :; done\n']);
			await wait(/\ncompute-only\r?\n/);
			await call('shellInterrupt');
			await wait(/Shell interrupted; reload/);

			return {
				workspace: decoder.decode(fs.readFile('/workspace/C/from-shell')),
				closed: shell.inspect().closed
			};
		} catch (e) {
			throw new Error(String(e) + '\n' + output.slice(-3000));
		} finally {
			shell.dispose();
		}
	}, BUSYBOX_SHELL_COMMANDS);
	assert.deepEqual(result, { workspace: 'FROM-EDITOR\n', closed: true });
	console.log(
		'GNU Bash terminal JSPI, Readline, workspace, BusyBox pipeline, Clang, wasm-run, interrupt, Run handoff, concurrent edits and EOF passed'
	);
} finally {
	await browser?.close();
	await new Promise((r) => server.close(r));
}
