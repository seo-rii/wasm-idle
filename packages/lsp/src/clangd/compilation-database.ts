import { CLANGD_WORKSPACE_PATH } from './config.js';
import type { ClangdWorkspaceFile } from './workspace.js';

export interface ClangdCompileCommand {
	workingDirectory: string;
	compilationCommand: string[];
}

// The JSON compilation database's command spelling uses shell quoting; it never needs a shell.
function splitCommand(command: string): string[] {
	const args: string[] = [];
	let word = '',
		quote = '',
		started = false;
	for (let i = 0; i < command.length; i++) {
		const c = command[i]!;
		if (c === '\\' && quote !== "'") {
			const next = command[++i];
			if (next === undefined) return [];
			if (quote === '"' && !['"', '\\', '$', '`', '\n'].includes(next)) word += '\\';
			if (next !== '\n') word += next;
		} else if (quote) {
			if (c === quote) quote = '';
			else word += c;
		} else if (c === "'" || c === '"') quote = c;
		else if (/\s/u.test(c)) {
			if (started) args.push(word);
			word = '';
			started = false;
			continue;
		} else word += c;
		started = true;
	}
	if (quote) return [];
	if (started) args.push(word);
	return args;
}

function resolvePath(base: string, path: string): string {
	const parts: string[] = [];
	for (const part of (path.startsWith('/') ? path : base + '/' + path).split('/')) {
		if (part === '..') parts.pop();
		else if (part && part !== '.') parts.push(part);
	}
	return '/' + parts.join('/');
}

export function readClangdCompileCommands(files: readonly ClangdWorkspaceFile[]) {
	const commands = new Map<string, ClangdCompileCommand>();
	const databases = files.filter(({ path }) => /(?:^|\/)compile_commands\.json$/u.test(path));
	// Prefer nested databases and the first command for duplicate entries.
	databases.sort((left, right) => right.path.split('/').length - left.path.split('/').length);
	for (const database of databases) {
		let entries: unknown;
		try {
			entries = JSON.parse(database.content);
		} catch {
			continue;
		}
		if (!Array.isArray(entries)) continue;
		const directory = resolvePath(CLANGD_WORKSPACE_PATH, database.path).replace(
			/\/[^/]+$/u,
			''
		);
		for (const entry of entries) {
			if (!entry || typeof entry.file !== 'string' || typeof entry.directory !== 'string')
				continue;
			const workingDirectory = resolvePath(directory, entry.directory);
			const path = resolvePath(workingDirectory, entry.file);
			if (!path.startsWith(CLANGD_WORKSPACE_PATH + '/') || commands.has(path)) continue;
			const args =
				entry.arguments ??
				(typeof entry.command === 'string' ? splitCommand(entry.command) : undefined);
			if (
				!Array.isArray(args) ||
				!args.length ||
				args.some((value) => typeof value !== 'string' || value.includes('\0'))
			)
				continue;
			commands.set(path, { workingDirectory, compilationCommand: [...args] });
		}
	}
	return commands;
}
