// Preserve the public Clang entry point for existing consumers.
export {
	BufferedExecutionInput,
	getJspi,
	importsClockPoll,
	supportsJspi,
	suspendingWasiImports
} from '@wasm-idle/core/jspi';
