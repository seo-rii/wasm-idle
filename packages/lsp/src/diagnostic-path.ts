import {
	positionAt,
	uriToPath,
	type LspDiagnostic,
	type LspDocument,
	type LspDocumentContext
} from './lsp.js';

/** Match a compiler location to a workspace file without conflating sibling basenames. */
export function matchesDiagnosticPath(
	reported: string,
	active: string,
	files: readonly { path: string }[]
) {
	if (reported.includes('/')) return reported === active;
	const suffix = '/' + reported;
	if (reported !== active && !active.endsWith(suffix)) return false;
	return !files.some(
		({ path }) => path !== active && (path === reported || path.endsWith(suffix))
	);
}

/** A single entry compiles against all open sources. Route each error to its owner. */
export function createEntryDiagnostics<D extends { fileName?: string | null }>(
	source: 'haskell' | 'zig',
	normalize: (path: string) => string,
	convert: (diagnostic: D) => LspDiagnostic,
	compile: (
		document: LspDocument,
		context: LspDocumentContext,
		activePath: string,
		workspaceFiles: { path: string; content: string }[]
	) => Promise<
		{ success: boolean; diagnostics?: D[]; stderr?: string; stdout?: string } | undefined
	>
) {
	let cached:
		{ entry: string; files: LspDocument[]; reports: Map<string, LspDiagnostic[]> } | undefined;
	const diagnosticsByUri = async (document: LspDocument, context: LspDocumentContext) => {
		const reports = new Map<string, LspDiagnostic[]>();
		if (!document.text.trim()) return reports;
		const sources = new Map<string, LspDocument>();
		for (const file of context.documents.values()) {
			const path = normalize(uriToPath(file.uri));
			if (source === 'haskell' && !/\.l?hs$/u.test(path)) continue;
			sources.set(path, file);
		}
		const activePath = normalize(uriToPath(document.uri));
		sources.set(activePath, document);
		const files = [...sources.values()];
		if (
			cached?.entry === document.uri &&
			files.length === cached.files.length &&
			files.every(
				(file, i) =>
					file.uri === cached!.files[i].uri && file.text === cached!.files[i].text
			)
		)
			return cached.reports;
		const workspaceFiles = Array.from(sources, ([path, file]) => ({
			path,
			content: file.text
		})).sort((a, b) => a.path.localeCompare(b.path));
		const snapshot = files.map((file) => ({ ...file }));
		const result = await compile(document, context, activePath, workspaceFiles);
		if (!result) return reports;
		for (const item of result.diagnostics ?? []) {
			let owner = document.uri;
			if (item.fileName && !item.fileName.startsWith('<')) {
				const reported = normalize(item.fileName);
				const match = workspaceFiles.find(({ path }) =>
					matchesDiagnosticPath(reported, path, workspaceFiles)
				);
				if (!match) continue;
				owner = sources.get(match.path)!.uri;
			}
			const current = reports.get(owner) ?? [];
			current.push(convert(item));
			reports.set(owner, current);
		}
		if (!result.success && !result.diagnostics?.length) {
			reports.set(document.uri, [
				{
					range: {
						start: positionAt(document.text, 0),
						end: positionAt(document.text, 1)
					},
					severity: 1,
					source,
					message:
						result.stderr ||
						result.stdout ||
						(source === 'zig' ? 'Zig' : 'Haskell') + ' compilation failed'
				}
			]);
		}
		cached = { entry: document.uri, files: snapshot, reports };
		return reports;
	};
	return {
		clear() {
			cached = undefined;
		},
		diagnosticsByUri,
		async diagnostics(document: LspDocument, context: LspDocumentContext) {
			return (await diagnosticsByUri(document, context)).get(document.uri) ?? [];
		}
	};
}
