import { Directory, File, type PreopenDirectory } from '@bjorn3/browser_wasi_shim';

const encoder = new TextEncoder();
const workspaceRootName = 'wasm-idle-workspace';
const workspaceRootPath = `/tmp/${workspaceRootName}`;

type WorkspaceTree = {
	directories: Map<string, WorkspaceTree>;
	files: Map<string, Uint8Array>;
};

function createWorkspaceTree(): WorkspaceTree {
	return { directories: new Map(), files: new Map() };
}

function encodeWorkspacePath(path: string) {
	return path
		.split('/')
		.map((segment) => encodeURIComponent(segment))
		.join('/');
}

function addWorkspaceFile(tree: WorkspaceTree, encodedPath: string, content: string) {
	const pathParts = encodedPath.split('/');
	const fileName = pathParts.pop();
	if (!fileName) throw new Error(`Invalid Haskell workspace path: ${encodedPath}`);
	let directory = tree;
	for (const pathPart of pathParts) {
		if (directory.files.has(pathPart)) {
			throw new Error(`Haskell workspace path collides with a file: ${encodedPath}`);
		}
		let child = directory.directories.get(pathPart);
		if (!child) {
			child = createWorkspaceTree();
			directory.directories.set(pathPart, child);
		}
		directory = child;
	}
	if (directory.directories.has(fileName)) {
		throw new Error(`Haskell workspace path collides with a directory: ${encodedPath}`);
	}
	directory.files.set(fileName, encoder.encode(content));
}

function materializeWorkspaceTree(tree: WorkspaceTree): Directory {
	const contents: [string, File | Directory][] = [];
	for (const [name, directory] of tree.directories) {
		contents.push([name, materializeWorkspaceTree(directory)]);
	}
	for (const [name, content] of tree.files) {
		contents.push([name, new File(content, { readonly: true })]);
	}
	return new Directory(contents);
}

function addImportRoot(importRoots: string[], seen: Set<string>, encodedDirectory: string) {
	const root = encodedDirectory ? `${workspaceRootPath}/${encodedDirectory}` : workspaceRootPath;
	if (seen.has(root)) return;
	seen.add(root);
	importRoots.push(root);
}

function addFileImportRoots(importRoots: string[], seen: Set<string>, encodedPath: string) {
	const directoryParts = encodedPath.split('/').slice(0, -1);
	for (let length = directoryParts.length; length >= 0; length -= 1) {
		addImportRoot(importRoots, seen, directoryParts.slice(0, length).join('/'));
	}
}

export function mountWorkspace(
	rootfs: PreopenDirectory,
	code: string,
	activePath: string,
	workspaceFiles: readonly { path: string; content: string }[]
) {
	const sourceFiles = new Map<string, string>();
	for (const file of workspaceFiles) {
		if (file.path !== activePath) sourceFiles.set(file.path, file.content);
	}
	sourceFiles.set(activePath, code);

	const tree = createWorkspaceTree();
	const diagnosticPaths = new Map<string, string>([
		['/tmp/Main.hs', activePath],
		['tmp/Main.hs', activePath],
		['Main.hs', activePath]
	]);
	const encodedPaths = new Map<string, string>();
	for (const [path, content] of sourceFiles) {
		const encodedPath = encodeWorkspacePath(path);
		encodedPaths.set(path, encodedPath);
		addWorkspaceFile(tree, encodedPath, content);
		const absolutePath = `${workspaceRootPath}/${encodedPath}`;
		diagnosticPaths.set(absolutePath, path);
		diagnosticPaths.set(absolutePath.slice(1), path);
	}

	let tmp = rootfs.dir.contents.get('tmp');
	if (tmp === undefined) {
		tmp = new Directory(new Map());
		rootfs.dir.contents.set('tmp', tmp);
	}
	if (!(tmp instanceof Directory)) {
		throw new Error('Haskell runtime rootfs /tmp entry is not a directory');
	}
	tmp.contents.set(workspaceRootName, materializeWorkspaceTree(tree));

	const importRoots: string[] = [];
	const seenImportRoots = new Set<string>();
	const encodedActivePath = encodedPaths.get(activePath);
	if (encodedActivePath) {
		addFileImportRoots(importRoots, seenImportRoots, encodedActivePath);
	}
	for (const [path, encodedPath] of encodedPaths) {
		if (path !== activePath) addFileImportRoots(importRoots, seenImportRoots, encodedPath);
	}

	return {
		diagnosticPaths,
		importRoots,
		hasAuxiliaryFiles: sourceFiles.size > 1
	};
}

export function appendWorkspaceCompilerArgs(
	ghcArgs: string,
	workspace: ReturnType<typeof mountWorkspace>
) {
	if (!workspace.hasAuxiliaryFiles) return ghcArgs;
	const internalArgs = ['-fforce-recomp', `-i${workspace.importRoots.join(':')}`];
	return [...internalArgs, ghcArgs].filter(Boolean).join(' ');
}
