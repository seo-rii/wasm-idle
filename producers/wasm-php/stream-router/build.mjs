// Build against the configured PHP sources for the pinned non-ZTS PHP.wasm ABI.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const [source, configured, sysroot] = process.argv.slice(2);
if (!source || !configured || !sysroot) {
	throw new Error('Usage: node build.mjs PHP_SOURCE PHP_BUILD EMSCRIPTEN_SYSROOT');
}
const temp = mkdtempSync(join(tmpdir(), 'php-stream-router-'));
try {
	const includes = [configured, source].flatMap(dir =>
		['', 'main', 'Zend', 'TSRM'].map(child => '-I' + resolve(dir, child))
	);
	const object = join(temp, 'router.o');
	const library = join(temp, 'router.so');
	execFileSync(process.env.CLANG ?? 'clang-16', [
		'--target=wasm32-unknown-emscripten', '--sysroot=' + resolve(sysroot), '-fPIC', '-O2',
		'-D_GNU_SOURCE', '-DZEND_ENABLE_ZVAL_LONG64=1', ...includes, '-c', join(here, 'stream-router.c'), '-o', object
	], { stdio: 'inherit' });
	execFileSync(process.env.WASM_LD ?? 'wasm-ld-16', [
		'--shared', '--no-entry', '--export=get_module', '--allow-undefined', '--strip-all',
		'-o', library, object
	], { stdio: 'inherit' });
	const content = readFileSync(library).toString('base64');
	writeFileSync(resolve(here, '../../../src/lib/playground/worker/phpStreamRouter.generated.ts'),
		'// Generated from producers/wasm-php/stream-router/stream-router.c.\n' +
		"export const phpStreamRouter = '" + content + "';\n");
} finally {
	rmSync(temp, { recursive: true, force: true });
}
