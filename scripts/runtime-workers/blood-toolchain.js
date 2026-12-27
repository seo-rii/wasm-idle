// Runs the Blood toolchain on one in-memory file system. The Worker and producers/wasm-blood share it.
import { executeBrowserClangArtifact } from '@wasm-idle/llvm-core/clang';

/**
 * Run one WASI tool to completion. `root` maps each top-level directory name to a Directory, so
 * files that a tool writes there are visible to the next tool.
 */
export async function runTool(module, programName, args, root, env = {}) {
	let output = '';
	const collect = (text) => {
		output += text;
	};
	const { exitCode } = await executeBrowserClangArtifact(
		{
			bytes: new Uint8Array(),
			wasm: module,
			target: 'wasm32-wasi',
			format: 'wasi-core-wasm',
			fileName: programName
		},
		{
			args,
			env,
			captureOutput: false,
			stdout: collect,
			stderr: collect,
			extraImports({ host }) {
				for (const [name, directory] of Object.entries(root))
					host.rootDirectory.contents.set(name, directory);
				return {};
			}
		}
	);
	return { exitCode, output };
}

/** `BLOOD_TOOLCHAIN=local` keeps the compiler from looking for another release to run. */
export function runBlood(module, args, root, cwd) {
	return runTool(module, 'blood', args, root, {
		BLOOD_CACHE_DIR: '/cache',
		BLOOD_STD_STORE: '/std-store',
		BLOOD_TOOLCHAIN: 'local',
		HOME: '/tmp',
		PATH: '',
		PWD: cwd
	});
}

/** Write the program's LLVM IR as numbered `.ll` files and a manifest into /work/out. */
export const emitIrArgs = [
	'--db',
	'/tmp/db',
	'build',
	'--emit',
	'ir',
	'--target',
	'wasm32-wasip1',
	'--release',
	'-o',
	'/work/out'
];
