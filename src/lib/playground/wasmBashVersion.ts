export const WASM_BASH_RUNTIME_PROFILE = Object.freeze({
	profileId: 'bash-1.0.25-wasmer-sdk-0.10.0-fc809648-raw-stdin',
	bashPackageVersion: '1.0.25',
	bashSourceRevision: 'fc8096485478055f4fcf31402004fdd8ff6b72b7',
	wasmerSdkVersion: '0.10.0',
	wasmerSdkPackageIntegrity:
		'sha512-YQ+s5tGag6P/I8kp9BTH+XhjoS9UFvWiZJvnWEEovClHffhYToKhprWr4UJG7wLP7c/2HQpGkF7ZrjoUvKjdmA==',
	manifestFingerprint: 'ec0a531fc524f9cd15fd62ac8e6102423643ca7380d308b14580ccda1df56860',
	manifestReceipt: Object.freeze({
		bytes: 4886,
		sha256: '24c3053c8cd76c9ce4770eb1c13b1616a5cc8658773e37d7309a25a67f48d0d3'
	}),
	sdkJavaScriptReceipt: Object.freeze({
		bytes: 102800,
		sha256: '4b650b6e4623306143830fff7855833ae80b72c334caf33e47ae94b69541918a'
	}),
	wasmerWasmReceipt: Object.freeze({
		bytes: 2923314,
		sha256: 'f00d440f1338167917b35aa4ff35386337bc93ff8d2be05e5c5ace47f8998f8b',
		uncompressedBytes: 9246938,
		uncompressedSha256: '522a8c74c286f6b69256b537a0d3d8a2c17130f4b855ace9605d7434e3414bce'
	}),
	webcReceipt: Object.freeze({
		bytes: 648807,
		sha256: '6f5be27b3c2e685e3ee823a6ff7380c5143e9c7e353975e39e4dbf297a3ea577',
		uncompressedBytes: 1808682,
		uncompressedSha256: '73e34672254faf20f54fa0e7f8ffa8a6117017e8779aaa75c80682c00e6d8468'
	})
});

export const WASM_BASH_RUNTIME_BUNDLE = Object.freeze({
	profile: WASM_BASH_RUNTIME_PROFILE
});

export const WASM_BASH_ASSET_VERSION = WASM_BASH_RUNTIME_PROFILE.manifestFingerprint;

export const WASM_BASH_WEBC_RECEIPT = Object.freeze({
	bytes: WASM_BASH_RUNTIME_PROFILE.webcReceipt.uncompressedBytes,
	sha256: WASM_BASH_RUNTIME_PROFILE.webcReceipt.uncompressedSha256
});
