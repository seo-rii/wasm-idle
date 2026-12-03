/** Match the compiler's workspace paths without loading the compiler runtime. */
export function normalizeClangWorkspacePath(path: string) {
	return path
		.replaceAll('\\', '/')
		.split('/')
		.filter((part) => part && part !== '.' && part !== '..')
		.join('/');
}

export function normalizeLldbWorkspacePath(path: string) {
	const normalized = normalizeClangWorkspacePath(path);
	return normalized.startsWith('workspace/') ? normalized.slice('workspace/'.length) : normalized;
}
