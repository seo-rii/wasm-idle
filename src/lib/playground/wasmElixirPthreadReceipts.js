/**
 * Pinned pthread build of AtomVM, copied from `@swmansion/popcorn@0.3.3`. The Elixir worker checks
 * downloads against it, and `scripts/sync-wasm-elixir.mjs` checks the copied files.
 */
export const WASM_ELIXIR_PTHREAD_RECEIPTS = Object.freeze({
	'AtomVM.mjs': Object.freeze({
		bytes: 74151,
		sha256: 'c68474b30b58043be0b70b729bb2dbbe56ff5594b58357f72dac669e11f49c60',
		uncompressedBytes: 304708,
		uncompressedSha256: '5562f7bca73575cc965d2e8f36bec19ba75b56fb85ff7277713af3ecfb08e409'
	}),
	'AtomVM.wasm': Object.freeze({
		bytes: 1434358,
		sha256: 'c2bf951ccae72d562f920b24f1ba944c773a4395e311909dfeae6e127b9fd518',
		uncompressedBytes: 4234209,
		uncompressedSha256: '55658601a27822079eaa8280e1082a7fda1f85436966e56636bb54fb3bcaf03c'
	})
});
