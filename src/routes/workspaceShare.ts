import { sameWorkspaceFiles, type WorkspaceFile } from '../lib/container/workspace';

/**
 * Keep the projects that a share link has to carry. The receiver opens every missing language
 * with its default files, so an untouched project only makes the link longer.
 */
export function customizedWorkspaces<
	Language extends string,
	Workspace extends { files: readonly WorkspaceFile[] }
>(
	workspaces: Readonly<Record<Language, Workspace>>,
	active: Language,
	createDefault: (language: Language) => Workspace
) {
	return Object.fromEntries(
		(Object.entries(workspaces) as [Language, Workspace][]).filter(
			([language, { files }]) =>
				language === active || !sameWorkspaceFiles(files, createDefault(language).files)
		)
	) as Partial<Record<Language, Workspace>>;
}

// Chromium's navigation URL limit includes the scheme, origin, path and fragment.
export function isNavigableWorkspaceShare(url: string) {
	return url.length <= 2 * 1024 * 1024;
}

/** A share is copied only after the browser's clipboard write actually succeeds. */
export async function copyWorkspaceShare(
	url: string,
	clipboard: Pick<Clipboard, 'writeText'> | undefined
) {
	try {
		if (typeof clipboard?.writeText !== 'function') return false;
		await clipboard.writeText(url);
		return true;
	} catch {
		return false;
	}
}
