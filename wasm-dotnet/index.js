import { compileDotnet, createDotnetCompiler, parseDotnetDiagnostics } from './compiler.js';
import { executeBrowserDotnetArtifact } from './browser-execution.js';
import { loadDotnetCompilerRuntime, resetDotnetCompilerRuntimeForTests } from './runtime-loader.js';
export { connectMonoDebugAgent } from './debug-agent.js';
export { compileDotnet, createDotnetCompiler, executeBrowserDotnetArtifact, loadDotnetCompilerRuntime, parseDotnetDiagnostics, resetDotnetCompilerRuntimeForTests };
// The matching single-threaded language bundles include the managed terminal imports.
export const supportsInteractiveConsole = true;
export default createDotnetCompiler;
//# sourceMappingURL=index.js.map