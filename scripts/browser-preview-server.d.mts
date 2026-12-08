export const DEFAULT_BROWSER_BASE_PATH: string;
/**
 * @param {string} browserUrl
 */
export function shouldReuseProvidedBrowserUrl(browserUrl: string): boolean;
/**
 * @param {string[]} scriptNames
 * @param {{ timeoutMs?: number }} options
 */
export function runBrowserPreparationScripts(scriptNames: string[], { timeoutMs }?: {
    timeoutMs?: number;
}): Promise<void>;
/**
 * @param {() => Promise<unknown>} action
 * @param {{ timeoutMs?: number }} options
 */
export function runWithBrowserProbeSessionLock<T>(action: () => Promise<T>, { timeoutMs }?: {
    timeoutMs?: number;
}): Promise<T>;
/**
 * @param {{ origin?: string; basePath?: string; timeoutMs?: number; serverMode?: 'dev' | 'preview'; isolated?: boolean }} options
 */
export function startBrowserPreviewServer({ origin, basePath, timeoutMs, serverMode, isolated }?: {
    origin?: string;
    basePath?: string;
    timeoutMs?: number;
    serverMode?: 'dev' | 'preview';
    isolated?: boolean;
}): Promise<{
    origin: string;
    browserUrl: string;
    close: () => Promise<void>;
}>;
