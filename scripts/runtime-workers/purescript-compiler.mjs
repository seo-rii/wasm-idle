import {
	ConsoleStdout,
	Directory,
	File,
	OpenFile,
	PreopenDirectory,
	WASI
} from '@bjorn3/browser_wasi_shim';

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });

function addFile(root, path, content) {
	const parts = path.split('/');
	if (parts.some((part) => !part || part === '.' || part === '..' || /[\\\0]/u.test(part)))
		throw new Error('Invalid PureScript workspace path');
	const name = parts.pop();
	let directory = root;
	for (const part of parts) {
		if (!directory.has(part)) directory.set(part, new Directory(new Map()));
		directory = directory.get(part).contents;
		if (!directory) throw new Error('PureScript workspace path is not a directory');
	}
	if (directory.has(name)) throw new Error('Conflicting PureScript workspace paths');
	directory.set(name, new File(content, { readonly: true }));
}

export async function compilePureScript(compiler, files) {
	const root = new Map();
	const args = ['purs-browser'];
	for (const [path, content] of files) {
		const bytes = path.endsWith('.cbor')
			? Uint8Array.from(atob(content), (char) => char.charCodeAt(0))
			: encoder.encode(content);
		addFile(root, path, bytes);
		if (path.endsWith('.purs')) args.push(path);
	}
	const diagnostics = [];
	let size = 0;
	const messages = new ConsoleStdout((bytes) => {
		if ((size += bytes.length) > 1024 ** 2) throw new Error('Too many PureScript diagnostics');
		diagnostics.push(bytes.slice());
	});
	const wasi = new WASI(
		args,
		['LANG=C.UTF-8'],
		[new OpenFile(new File([])), messages, messages, new PreopenDirectory('.', root)],
		{ debug: false }
	);
	const instance = await WebAssembly.instantiate(compiler, {
		wasi_snapshot_preview1: wasi.wasiImport
	});
	if (wasi.start(instance) !== 0) {
		return { error: (await new Blob(diagnostics).text()) || 'PureScript compilation failed\n' };
	}
	const modules = new Map();
	const externs = new Map();
	for (const [name, folder] of root.get('output')?.contents ?? []) {
		if (!(folder instanceof Directory)) continue;
		const cbor = folder.contents.get('externs.cbor');
		if (cbor instanceof File) externs.set(name + '/externs.cbor', cbor.data);
		for (const file of ['index.js', 'foreign.js']) {
			const js = folder.contents.get(file);
			if (js instanceof File) modules.set(name + '/' + file, decoder.decode(js.data));
		}
	}
	return { modules, externs };
}
