// Local developer build. Never compiled on install or loaded in a browser.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.platform !== 'win32' || process.arch !== 'x64')
	throw new Error('This optional page observer needs Windows x64');
const root = dirname(fileURLToPath(import.meta.url));
const sdk = resolve(
	process.argv[2] ?? join(process.env.LOCALAPPDATA, 'node-gyp', 'Cache', process.versions.node)
);
const include = join(sdk, 'include', 'node');
const version = readFileSync(join(include, 'node_version.h'), 'utf8');
for (const [i, part] of ['MAJOR', 'MINOR', 'PATCH'].entries()) {
	const field = new RegExp('^#define NODE_' + part + '_VERSION\\s+(\\d+)', 'mu');
	if (field.exec(version)?.[1] !== process.versions.node.split('.')[i])
		throw new Error('Use headers for the running Node version');
}
const cwd = join(root, '..', 'node_modules', '.cache', 'operator-page-watch');
mkdirSync(cwd, { recursive: true });
const result = spawnSync(
	process.argv[3] ?? 'clang++',
	[
		'-std=c++20',
		'-O2',
		'-shared',
		'-DNODE_GYP_MODULE_NAME=operator_page_watch',
		'-I' + include,
		join(root, 'operator-page-watch.cc'),
		join(sdk, 'x64', 'node.lib'),
		'-o',
		'capture.node'
	],
	{ cwd, stdio: 'inherit', windowsHide: true }
);
if (result.error) throw result.error;
if (result.status) process.exit(result.status);
console.log(join(cwd, 'capture.node'));
