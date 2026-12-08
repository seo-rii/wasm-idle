import { createWasiHost } from '@wasm-idle/container/adapters/wasi';
import { createLlvmToolHost } from '@wasm-idle/llvm-core/tool-host';
import { createBashProfile } from './bash-profile';
import { createWebsiteToolchainConfiguration } from '../playground/container/release';

/** Lazily share the page container's verified compiler, linker and mounted libc/C++ sysroot. */
export async function loadPrivateShellClang(root: string) {
	const config = await createWebsiteToolchainConfiguration(root);
	const profile = await createBashProfile({ config });
	try {
		const signal = new AbortController().signal;
		const defaults = await profile.prepareClang('full', signal);
		const distribution = await profile.manager.prepare('llvm', { signal });
		const pkg = distribution.packages.find((p) => p.id === 'llvm')!;
		const clang = profile.manager.resolveCommand('clang')!;
		const binaries = pkg.files.filter((f) => f.path === 'bin/llvm' || f.path === 'bin/wasm-ld');
		const fs = profile.container.fs;
		fs.mountReadonly(pkg.mount, [
			{ path: 'bin', type: 'directory', mode: 0o555 },
			...binaries.map((f) => ({
				path: f.path,
				type: 'file' as const,
				mode: 0o555,
				data: f.bytes
			}))
		]);
		const binary = (path: string) => binaries.find((file) => file.path === path)!.bytes;
		let stdio: NonNullable<Parameters<typeof createWasiHost>[0]['stdio']> | undefined;
		const tool = await createLlvmToolHost({
			allowClangCc1: true,
			compilerPaths: [pkg.mount + '/bin/llvm'],
			linkerPaths: [pkg.mount + '/bin/wasm-ld'],
			tools: {
				clang: { bytes: binary('bin/llvm'), sha256: config.clangSha256 },
				'wasm-ld': { bytes: binary('bin/wasm-ld'), sha256: config.linkerSha256 }
			},
			createBindings({ argv, cwd, env }) {
				const host = createWasiHost({
					fs,
					args: argv,
					cwd,
					env,
					stdio: stdio!,
					stdin: new Uint8Array(),
					maxOutputBytes: 16 * 1024 * 1024
				});
				return {
					imports: {
						wasi_snapshot_preview1: host.imports,
						wasm_idle_process_v1: host.processImports
					},
					run: host.run,
					dispose: host.dispose
				};
			}
		});
		return {
			fs,
			run(
				args: string[],
				cwd: string,
				env: Record<string, string>,
				io: NonNullable<typeof stdio>
			) {
				stdio = io;
				try {
					return tool.run({
						executable: 'clang',
						argv: [clang.argv0, ...clang.prefixArgs, ...defaults, ...args],
						cwd,
						env
					}).code;
				} finally {
					stdio = undefined;
				}
			}
		};
	} catch (error) {
		await profile.dispose();
		throw error;
	}
}
