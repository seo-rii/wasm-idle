export function workspaceSqlError(path: string, cause: unknown) {
	return new Error(`${path}: ${cause instanceof Error ? cause.message : String(cause)}`, { cause });
}
