import { patchGlue } from '../private-profile.js';
import { NIM_LSP_PROFILE } from './profile.js';

// Nim 2.2.4 links pthread libc, but this server has no pthread_create
// import or worker pool. Change only the pinned env.memory limits flag.
export function usePrivateNimMemory(wasm: Uint8Array) {
	if (
		NIM_LSP_PROFILE.assets['nimlsp.wasm.gz.bin'].sha256 !==
			'a3ab5634f00fafc25f94b73bc5e25f0ad0d0e0aa6aefe01548231e122de6b2bb' ||
		NIM_LSP_PROFILE.assets['nimlsp.mjs.gz.bin'].sha256 !==
			'a3afea44fc3a1669f3a0e361a4a58194e3875f70908c9f5c831c116977ceb57a' ||
		wasm[759] !== 3
	)
		throw new Error('Unsupported private-memory Nim LSP artifact profile');
	wasm[759] = 1;
}

export function privateNimSource(js: string, jspi: boolean) {
	const source = patchGlue(js, [
		['"shared": true', '"shared": false'],
		[/var waitAsyncPolyfilled = [^;]+;/, 'var waitAsyncPolyfilled = true;']
	]);
	if (!jspi) return source;
	return patchGlue(source, [
		[
			'fd_read: _fd_read,',
			'fd_read: new WebAssembly.Suspending((fd,...args)=>fd===0 ? Module.waitForStdin().then(()=>_fd_read(fd,...args)) : _fd_read(fd,...args)),'
		],
		['var entryFunction = _main;', 'var entryFunction = WebAssembly.promising(_main);'],
		[
			'exitJS(ret, /* implicit = */ true);',
			'return ret.then(code=>exitJS(code,true)).catch(handleException);'
		]
	]);
}
