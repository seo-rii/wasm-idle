import { loadDotnetCompilerRuntime } from './runtime-loader.js';
export async function executeBrowserDotnetArtifact(artifact, options = {}) {
    if (artifact.format !== 'dotnet-browser-assembly') {
        throw new Error(`Unsupported .NET artifact format: ${artifact.format}`);
    }
    const runtime = options.runtime ||
        (await loadDotnetCompilerRuntime({ ...options, language: artifact.language }));
    const terminal = options.readStdin
        ? { read: options.readStdin, stdout: options.stdout, stderr: options.stderr }
        : undefined;
    const response = await runtime.run({
        assemblyId: artifact.assemblyId,
        args: options.args || [],
        env: options.env || {},
        stdin: options.stdin || '',
        ...(options.maxOutputBytes === undefined
            ? {}
            : { maxOutputBytes: options.maxOutputBytes })
    }, terminal);
    if (response.error) {
        throw new Error(response.error);
    }
    if (!terminal && response.stdout)
        options.stdout?.(response.stdout);
    if (!terminal && response.stderr)
        options.stderr?.(response.stderr);
    return {
        exitCode: typeof response.exitCode === 'number' ? response.exitCode : 0,
        stdout: response.stdout || '',
        stderr: response.stderr || ''
    };
}
//# sourceMappingURL=browser-execution.js.map