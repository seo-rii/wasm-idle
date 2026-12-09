#!/usr/bin/env node
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { basename, extname } from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';

const { values } = parseArgs({
	options: {
		rootfs: {
			type: 'string',
			default: fileURLToPath(
				new URL('../static/wasm-haskell/rootfs.tar.zst', import.meta.url)
			)
		},
		candidate: { type: 'string' },
		'rebuilt-wasm': { type: 'string' }
	}
});

async function verifyArchive(path, expected) {
	const hash = createHash('sha256');
	for await (const chunk of createReadStream(path)) hash.update(chunk);
	assert.equal(hash.digest('hex'), expected, `unexpected archive checksum: ${path}`);
}

function tar(...args) {
	return execFileSync('tar', args, {
		maxBuffer: 32 * 1024 * 1024,
		env: { ...process.env, LC_ALL: 'C' }
	});
}

// Both inputs go through the WebAssembly validator before any section is read.
function reader(bytes) {
	let offset = 0;
	return {
		remaining: () => bytes.length - offset,
		take(length) {
			assert.ok(length <= bytes.length - offset, 'truncated Wasm section');
			const result = bytes.subarray(offset, offset + length);
			offset += length;
			return result;
		},
		u32() {
			let value = 0;
			for (let shift = 0; shift <= 28 && offset < bytes.length; shift += 7) {
				const byte = bytes[offset++];
				value += (byte & 127) * 2 ** shift;
				if (byte < 128) return value;
			}
			throw new Error('invalid Wasm unsigned LEB128');
		}
	};
}

function sectionPayload(bytes, sectionId) {
	const stream = reader(bytes);
	while (stream.remaining()) {
		const id = stream.take(1)[0];
		const payload = stream.take(stream.u32());
		if (id === sectionId) return reader(payload);
	}
	throw new Error(`missing Wasm section ${sectionId}`);
}

function definedGmpFunctions(bytes, includeBodies) {
	const module = new WebAssembly.Module(bytes);
	const imported = WebAssembly.Module.imports(module).filter(
		(entry) => entry.kind === 'function'
	).length;
	const [nameSection] = WebAssembly.Module.customSections(module, 'name');
	assert.ok(nameSection, 'missing Wasm name section');
	const names = sectionPayload(Buffer.from(nameSection), 1);
	const functions = new Map();
	const count = names.u32();
	for (let i = 0; i < count; i++) {
		const index = names.u32();
		const name = names.take(names.u32()).toString('utf8');
		if (index >= imported && name.startsWith('__gmp')) functions.set(name, { index });
	}
	assert.equal(names.remaining(), 0);
	if (includeBodies) {
		const byIndex = new Map([...functions.values()].map((fn) => [fn.index, fn]));
		const code = sectionPayload(bytes.subarray(8), 10);
		const defined = code.u32();
		for (let i = 0; i < defined; i++) {
			const body = code.take(code.u32());
			const fn = byIndex.get(i + imported);
			if (fn) fn.body = body;
		}
		assert.equal(code.remaining(), 0);
	}
	return functions;
}

const rootfs = values.rootfs;
await verifyArchive(rootfs, '35f68f56fdb72111f150ba05ad31efed2f6fc77ee7026fb4b197ae7901a67adf');
const listing = tar('--zstd', '--numeric-owner', '-tvf', rootfs).toString();
const files = listing
	.split('\n')
	.filter((line) => line.startsWith('-'))
	.map((line) => {
		const entry = /^\S+\s+\S+\s+\d+\s+\S+\s+\S+\s+(.+)$/.exec(line);
		assert.ok(entry, 'unexpected GNU tar listing');
		return entry[1];
	});
function member(pattern) {
	const matches = files.filter((path) => pattern.test(basename(path)));
	assert.equal(matches.length, 1, `expected one ${pattern} member`);
	return tar('--zstd', '-xOf', rootfs, matches[0]);
}

const header = member(/^ghc-gmp\.h$/).toString();
const ghcConfig = member(/^HsIntegerGmp\.h$/).toString();
function define(source, name) {
	const match = new RegExp(`^#define ${name}\\s+(.+)$`, 'm').exec(source);
	assert.ok(match, `missing ${name}`);
	return match[1].trim();
}
const gmpNames = definedGmpFunctions(
	member(/^libHSghc-internal-[\w.-]+\.so$/),
	Boolean(values['rebuilt-wasm'])
);
const versionMarkers = Object.fromEntries(
	['__gmpn_mulmod_bknp1', '__gmpn_sqrmod_bknp1'].map((name) => {
		assert.ok(gmpNames.has(name), `expected defined function ${name}`);
		return [name, gmpNames.get(name).index];
	})
);
const suffixes = {};
for (const path of files) {
	const suffix = extname(path) || '(none)';
	suffixes[suffix] = (suffixes[suffix] ?? 0) + 1;
}
const report = {
	regularFiles: files.length,
	fileSuffixCounts: suffixes,
	standaloneGmpLibraries: files.filter((path) =>
		/^libgmp\.(?:a|so)(?:\.|$)/.test(basename(path))
	),
	relinkInputs: files.filter((path) => /\.(?:a|o|dyn_o|bc)$/.test(path)),
	gmpHeaderVersion: ['__GNU_MP_VERSION', '__GNU_MP_VERSION_MINOR', '__GNU_MP_VERSION_PATCHLEVEL']
		.map((key) => define(header, key))
		.join('.'),
	ghcInTreeGmp: define(ghcConfig, 'GHC_GMP_INTREE'),
	ghcConfigVersion: ['MJ', 'MI', 'PL']
		.map((suffix) => define(ghcConfig, `GHC_GMP_VERSION_${suffix}`))
		.join('.'),
	limbBits: define(header, 'GMP_LIMB_BITS'),
	nailBits: define(header, 'GMP_NAIL_BITS'),
	compiler: JSON.parse(define(header, '__GMP_CC')),
	cFlags: JSON.parse(define(header, '__GMP_CFLAGS')),
	definedGmpFunctions: gmpNames.size,
	gmp63FunctionIndices: versionMarkers
};

if (values.candidate) {
	await verifyArchive(
		values.candidate,
		'5312838fe855512acfea6ea24197b8620643a823fe309dc6faceb3eee214f4f0'
	);
	const template = tar('-xJOf', values.candidate, 'gmp-6.3.0/gmp-h.in').toString();
	const substitutions = {
		HAVE_HOST_CPU_FAMILY_power: define(header, '__GMP_HAVE_HOST_CPU_FAMILY_power'),
		HAVE_HOST_CPU_FAMILY_powerpc: define(header, '__GMP_HAVE_HOST_CPU_FAMILY_powerpc'),
		GMP_LIMB_BITS: report.limbBits,
		GMP_NAIL_BITS: report.nailBits,
		DEFN_LONG_LONG_LIMB: '/* #undef _LONG_LONG_LIMB */',
		LIBGMP_DLL: define(header, '__GMP_LIBGMP_DLL'),
		CC: report.compiler,
		CFLAGS: report.cFlags
	};
	const generated = template.replace(/@(\w+)@/g, (_, key) => {
		assert.ok(Object.hasOwn(substitutions, key), `unknown configure variable ${key}`);
		return substitutions[key];
	});
	assert.ok(generated === header, 'the regenerated GNU MP header differs');
	report.candidateHeaderMatch = {
		bytes: Buffer.byteLength(header),
		sha256: createHash('sha256').update(header).digest('hex')
	};
}

if (values['rebuilt-wasm']) {
	const rebuilt = definedGmpFunctions(await readFile(values['rebuilt-wasm']), true);
	const sharedNames = [...gmpNames.keys()].filter((name) => rebuilt.has(name));
	const identicalBodies = sharedNames.filter((name) =>
		gmpNames.get(name).body.equals(rebuilt.get(name).body)
	);
	report.rebuiltCodeComparison = {
		sharedNames: sharedNames.length,
		historicalNamesAbsentFromRebuild: [...gmpNames.keys()].filter((name) => !rebuilt.has(name)),
		byteIdenticalFunctions: identicalBodies.sort()
	};
}

process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
