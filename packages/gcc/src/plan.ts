import type {
	CrossGccCompileRequest,
	CrossGccManifest,
	CrossGccTool,
	WasiGccCompileRequest
} from './types.js';

const encoder = new TextEncoder();
const maxWorkspaceBytes = 16 * 1024 * 1024;
const receivedWorkspaces = new WeakSet<object>();
const requestKeys = [
	'code',
	'language',
	'emit',
	'optimization',
	'standard',
	'preprocessed',
	'files',
	'sources',
	'defines'
];
const reservedNames = new Set([
	'main.c',
	'main.cpp',
	'main.i',
	'main.ii',
	'program.s',
	'program.o',
	'program.elf'
]);

// Linux PATH_MAX includes the terminating NUL. UTF-16 code units encode to at most three bytes each.
export function gccLinuxPathTooLong(path: string) {
	return path.length > 4095 || (path.length > 1365 && encoder.encode(path).length > 4095);
}

export function gccLinuxNameTooLong(name: string) {
	return name.length > 255 || (name.length > 85 && encoder.encode(name).length > 255);
}

export function gccRelativePath(value: unknown, linux = false): string {
	if (
		typeof value !== 'string' ||
		!value ||
		(linux ? gccLinuxPathTooLong(value) : value.length > 4096) ||
		/[\\\x00-\x1f]/u.test(value) ||
		value
			.split('/')
			.some(
				(part) =>
					!part || part === '.' || part === '..' || (linux && gccLinuxNameTooLong(part))
			)
	)
		throw new Error('Invalid GCC relative path');
	return value;
}

/** Only the dedicated worker calls this after the browser has cloned the message. */
export function markReceivedGccWorkspace(request: unknown) {
	if (request && typeof request === 'object') receivedWorkspaces.add(request);
}

function snapshotWorkspaceBytes(contents: Uint8Array, used?: Set<ArrayBuffer>) {
	const buffer = contents.buffer;
	if (
		used &&
		buffer instanceof ArrayBuffer &&
		contents.byteLength === buffer.byteLength &&
		!('resizable' in buffer && buffer.resizable) &&
		!used.has(buffer)
	) {
		// Keep each mounted file independent even when several inputs alias one buffer.
		used.add(buffer);
		return new Uint8Array(buffer);
	}
	return Uint8Array.from(contents);
}

/** Counts UTF-8 bytes without encoding. Once over the limit, a lower bound is sufficient. */
export function gccUtf8ByteLength(text: string, limit: number) {
	let bytes = text.length;
	if (bytes > limit) return bytes;
	const firstNonAscii = text.search(/[^\x00-\x7f]/u);
	if (firstNonAscii < 0) return bytes;
	for (let i = firstNonAscii; i < text.length; ++i) {
		const point = text.codePointAt(i)!;
		if (point < 0x80) continue;
		// Surrogate pairs already contribute two units. A lone surrogate encodes as U+FFFD.
		bytes += point < 0x800 ? 1 : 2;
		if (bytes > limit) break;
		if (point > 0xffff) ++i;
	}
	return bytes;
}

/** Check the complete workspace before encoding text, copying views or posting a request. */
export function gccWorkspaceInputs(request: CrossGccCompileRequest | WasiGccCompileRequest) {
	const code = request?.code;
	if (typeof code !== 'string') throw new Error('GCC requires source text');
	const limitError = 'GCC workspace exceeds its limit';
	const inputs = request.files;
	if (inputs != null && (!Array.isArray(inputs) || inputs.length > 1024))
		throw new Error(limitError);
	const strings = [code];
	let units = code.length;
	let binary = 0;
	const files = inputs?.map((file) => {
		const contents = file?.contents;
		if (typeof contents === 'string') {
			strings.push(contents);
			units += contents.length;
			return { path: file.path, contents };
		}
		if (
			!ArrayBuffer.isView(contents) ||
			Object.prototype.toString.call(contents) !== '[object Uint8Array]'
		)
			throw new Error('Invalid GCC workspace contents');
		// Pin the measured span before any later input can grow a shared backing store.
		const view = new Uint8Array(contents.buffer, contents.byteOffset, contents.byteLength);
		binary += view.byteLength;
		return { path: file.path, contents: view };
	});
	// UTF-8 needs one to three bytes per UTF-16 code unit. Scan text only when
	// these bounds straddle the limit, including surrogate pairs and lone surrogates.
	let bytes = binary + units;
	if (bytes > maxWorkspaceBytes) throw new Error(limitError);
	if (binary + units * 3 > maxWorkspaceBytes) {
		for (const string of strings) {
			const otherBytes = bytes - string.length;
			bytes = otherBytes + gccUtf8ByteLength(string, maxWorkspaceBytes - otherBytes);
			if (bytes > maxWorkspaceBytes) throw new Error(limitError);
		}
	}
	return { code, files };
}

function gccStandard(
	language: 'c' | 'cpp',
	selected: unknown,
	dialects: { c23?: boolean; cpp26?: boolean }
) {
	const standard = selected ?? (language === 'c' ? 'gnu17' : 'gnu++20');
	const standards =
		language === 'c'
			? [
					'c99',
					'gnu99',
					'c11',
					'gnu11',
					'c17',
					'gnu17',
					'c2x',
					'gnu2x',
					...(dialects.c23 ? ['c23', 'gnu23'] : [])
				]
			: [
					'c++11',
					'gnu++11',
					'c++14',
					'gnu++14',
					'c++17',
					'gnu++17',
					'c++20',
					'gnu++20',
					'c++23',
					'gnu++23',
					...(dialects.cpp26 ? ['c++26', 'gnu++26'] : [])
				];
	if (typeof standard !== 'string' || !standards.includes(standard))
		throw new Error('Unsupported GCC language standard');
	return standard;
}

/** Shared source validation for the two real GCC backends; it never edits source text. */
export function gccCompileInputs(
	request: CrossGccCompileRequest | WasiGccCompileRequest,
	targetKeys: readonly string[],
	additionalReservedNames: readonly string[] = [],
	dialects: { c23?: boolean; cpp26?: boolean; linux?: boolean } = {}
) {
	if (!request || typeof request !== 'object' || typeof request.code !== 'string')
		throw new Error('GCC requires source text');
	const supportedKeys = new Set([...requestKeys, ...targetKeys]);
	if (Object.keys(request).some((key) => !supportedKeys.has(key)))
		throw new Error('Unsupported GCC option; use the documented compile request fields');
	const language = request.language ?? 'cpp';
	const emit = request.emit ?? 'executable',
		optimization = request.optimization ?? '2';
	if (
		!['c', 'cpp'].includes(language) ||
		!['assembly', 'object', 'executable'].includes(emit) ||
		!['0', '1', '2', '3', 's'].includes(optimization)
	)
		throw new Error('Invalid GCC compilation profile');
	if (request.preprocessed !== undefined && typeof request.preprocessed !== 'boolean')
		throw new Error('Invalid GCC preprocessed option');
	if (
		request.defines !== undefined &&
		(!Array.isArray(request.defines) || request.defines.length > 256)
	)
		throw new Error('GCC supports at most 256 macro definitions');
	const definitions = (request.defines ?? []).map((definition) => {
		if (
			typeof definition !== 'string' ||
			definition.length > 4096 ||
			!/^[A-Za-z_][A-Za-z0-9_]*(?:=[^\x00-\x1f]*)?$/u.test(definition)
		)
			throw new Error('Invalid GCC macro definition; use NAME or NAME=value');
		return `-D${definition}`;
	});
	if (
		request.sources !== undefined &&
		(!Array.isArray(request.sources) || request.sources.length > 63)
	)
		throw new Error('GCC supports at most 63 additional translation units');
	const linux = dialects.linux === true;
	const sources = (request.sources ?? []).map((unit) => {
		if (linux && unit && typeof unit === 'object') {
			if (
				Object.keys(unit).some(
					(key) => !['path', 'language', 'preprocessed', 'standard'].includes(key)
				)
			)
				throw new Error('Unsupported GCC translation unit option');
			return gccRelativePath(unit.path, true);
		}
		return gccRelativePath(unit, linux);
	});
	if (
		request.preprocessed &&
		definitions.length &&
		!(
			linux &&
			request.sources?.some((unit) => typeof unit === 'object' && unit.preprocessed === false)
		)
	)
		throw new Error('GCC macro definitions require ordinary source, not preprocessed input');
	if (new Set(sources).size !== sources.length) throw new Error('Duplicate GCC translation unit');
	if (sources.length && emit !== 'executable')
		throw new Error('Additional GCC translation units require executable output');
	const reserved = new Set([...reservedNames, ...additionalReservedNames]);
	for (let i = 1; i <= sources.length; i++) {
		reserved.add(`program.${i}.s`);
		reserved.add(`program.${i}.o`);
	}
	const standard = gccStandard(language, request.standard, dialects);
	const main = request.preprocessed
		? language === 'c'
			? 'main.i'
			: 'main.ii'
		: language === 'c'
			? 'main.c'
			: 'main.cpp';
	const used = receivedWorkspaces.delete(request) ? new Set<ArrayBuffer>() : undefined;
	const workspace = gccWorkspaceInputs(request);
	const files = [{ path: `/workspace/${main}`, contents: encoder.encode(workspace.code) }];
	const paths = new Set<string>();
	for (const file of workspace.files ?? []) {
		const path = gccRelativePath(file.path, linux);
		if (reserved.has(path.split('/')[0])) throw new Error('GCC input/output path is reserved');
		if (paths.has(path)) throw new Error('Duplicate GCC workspace file');
		paths.add(path);
		const contents =
			typeof file.contents === 'string'
				? encoder.encode(file.contents)
				: snapshotWorkspaceBytes(file.contents, used);
		files.push({ path: `/workspace/${path}`, contents });
	}
	// Appending '/' makes a file sort immediately before its descendants, even
	// when sibling names contain punctuation that sorts before the separator.
	const ordered = Array.from(paths, (path) => path + '/').sort();
	for (let i = 1; i < ordered.length; ++i) {
		if (ordered[i].startsWith(ordered[i - 1]))
			throw new Error('GCC workspace file/directory collision');
	}
	for (const source of sources) {
		if (!paths.has(source)) throw new Error(`Missing GCC translation unit: ${source}`);
	}
	return { language, emit, optimization, standard, main, files, sources, definitions };
}

/** No fork/exec and no source rewriting: the Worker explicitly schedules these real GNU tools. */
export function gccCompilePlan(
	request: CrossGccCompileRequest,
	manifest: CrossGccManifest,
	sysroot?: ReadonlyMap<string, Uint8Array>
) {
	const gcc16 = manifest.compiler?.version === '16.2.0';
	const dialects = { c23: gcc16, cpp26: gcc16, linux: true };
	const { language, emit, optimization, standard, main, files, sources, definitions } =
		gccCompileInputs(
			request,
			['cpu', 'traceIncludes', 'includePaths', 'reference'],
			[],
			dialects
		);
	if (request.reference !== undefined && request.reference !== false)
		throw new Error('Invalid GCC reference option');
	if (
		request.includePaths !== undefined &&
		(!Array.isArray(request.includePaths) || request.includePaths.length > 64)
	)
		throw new Error('GCC supports at most 64 project include directories');
	const includePaths = (request.includePaths ?? []).map((dir) =>
		dir === '.' ? '/workspace' : '/workspace/' + gccRelativePath(dir, true)
	);
	if (request.traceIncludes !== undefined && typeof request.traceIncludes !== 'boolean')
		throw new Error('Invalid GCC traceIncludes option');
	const cpu = request.cpu ?? 'x86-64';
	// AVX2 without FMA is a subset of the existing producer v1 capability.
	if (!manifest.cpuProfiles.includes(cpu === 'avx2' ? 'avx2-fma' : cpu))
		throw new Error('Invalid GCC compilation profile');
	function frontendFlags(language: 'c' | 'cpp', standard: string, preprocessed: boolean) {
		const cc = [
			'-quiet',
			'-m64',
			'-march=x86-64',
			'-mtune=generic',
			`-O${optimization}`,
			`-std=${standard}`,
			'-fno-pie',
			'-fasynchronous-unwind-tables',
			'-fdiagnostics-color=never',
			...(preprocessed ? [] : definitions)
		];
		if (cpu === 'avx2') cc.push('-mavx2', '-mno-fma');
		else if (cpu === 'avx2-fma') cc.push('-mavx2', '-mfma');
		if (language === 'cpp') cc.push('-fexceptions');
		if (preprocessed) cc.push('-fpreprocessed');
		else {
			// GCC's implicit glibc preinclude preserves PCH eligibility. An explicit
			// -include or -imacros would disable PCH before the first source include.
			if (!sysroot?.has('/sysroot/usr/include/stdc-predef.h')) cc.push('-nostdinc');
			cc.push('-isysroot', manifest.sysrootPath);
			for (const dir of includePaths) cc.push('-I', dir);
			const includes = [];
			if (language === 'cpp') {
				if (
					!definitions.some(
						(flag) => flag === '-D_GNU_SOURCE' || flag.startsWith('-D_GNU_SOURCE=')
					)
				)
					cc.push('-D_GNU_SOURCE');
				const major = manifest.compiler.version.split('.')[0];
				includes.push(
					`/sysroot/usr/include/c++/${major}`,
					`/sysroot/usr/include/x86_64-linux-gnu/c++/${major}`,
					`/sysroot/usr/include/c++/${major}/backward`
				);
			}
			includes.push(
				manifest.resourceDir,
				`${manifest.gccInstallation}/include-fixed`,
				'/sysroot/usr/include/x86_64-linux-gnu',
				'/sysroot/usr/include'
			);
			for (const include of includes) cc.push('-isystem', include);
		}
		return cc;
	}
	const frontEndFlags = frontendFlags(language, standard, request.preprocessed ?? false);
	let linkCpp = language === 'cpp';
	const stages: {
		tool: CrossGccTool;
		argv: string[];
		output: string;
		frontEndFlags?: string[];
	}[] = [];
	const objects: string[] = [];
	for (const [index, source] of [main, ...sources].entries()) {
		const stem = index === 0 ? 'program' : `program.${index}`;
		const assembly = `/tmp/${stem}.s`;
		const unit = index > 0 ? request.sources![index - 1] : undefined;
		let unitLanguage = language;
		let flags = frontEndFlags;
		if (unit && typeof unit === 'object') {
			unitLanguage = unit.language ?? language;
			if (
				!['c', 'cpp'].includes(unitLanguage) ||
				(unit.preprocessed !== undefined && typeof unit.preprocessed !== 'boolean')
			)
				throw new Error('Invalid GCC translation unit profile');
			const unitStandard = gccStandard(
				unitLanguage,
				unit.standard ?? (unitLanguage === language ? standard : undefined),
				dialects
			);
			flags = frontendFlags(
				unitLanguage,
				unitStandard,
				unit.preprocessed ?? request.preprocessed ?? false
			);
		}
		if (unitLanguage === 'cpp') linkCpp = true;
		stages.push({
			tool: unitLanguage === 'c' ? 'cc1' : 'cc1plus',
			frontEndFlags: flags,
			argv: [
				...flags,
				...(request.traceIncludes ? ['-H'] : []),
				`/workspace/${source}`,
				'-o',
				assembly
			],
			output: assembly
		});
		if (emit !== 'assembly') {
			const object = `/tmp/${stem}.o`;
			stages.push({
				tool: 'as',
				argv: [
					'--64',
					...includePaths.flatMap((dir) => ['-I', dir]),
					'-o',
					object,
					assembly
				],
				output: object
			});
			objects.push(object);
		}
	}
	if (emit === 'executable') {
		const gcc = manifest.gccInstallation,
			lib = '/sysroot/usr/lib/x86_64-linux-gnu';
		stages.push({
			tool: 'ld',
			argv: [
				'-m',
				'elf_x86_64',
				'--sysroot=/sysroot',
				'-static',
				'-o',
				'/tmp/program.elf',
				`${lib}/crt1.o`,
				`${lib}/crti.o`,
				`${gcc}/crtbeginT.o`,
				`-L${gcc}`,
				`-L${lib}`,
				'-L/sysroot/lib/x86_64-linux-gnu',
				...objects,
				'--start-group',
				...(linkCpp
					? [
							'-lstdc++',
							...(sysroot?.has(`${gcc}/libstdc++exp.a`) ? ['-lstdc++exp'] : []),
							...(sysroot?.has(`${gcc}/libstdc++fs.a`) ? ['-lstdc++fs'] : [])
						]
					: []),
				'-lm',
				...([lib, '/sysroot/lib/x86_64-linux-gnu'].some((dir) =>
					sysroot?.has(`${dir}/libresolv.a`)
				)
					? ['-lresolv']
					: []),
				// The v1 bundle contract permits sysroots without GNU libatomic.
				...(sysroot?.has(`${gcc}/libatomic.a`) ? ['-latomic'] : []),
				'-lgcc',
				'-lgcc_eh',
				'-lc',
				'--end-group',
				`${gcc}/crtend.o`,
				`${lib}/crtn.o`
			],
			output: '/tmp/program.elf'
		});
	}
	return {
		files,
		stages,
		cpu,
		emit,
		fileName: stages.at(-1)!.output.split('/').at(-1)!,
		// A precompiled header is valid only for these exact front-end flags.
		frontEndFlags,
		includePaths
	};
}

/**
 * The reference system's own commands for this source. Nothing is chosen here:
 * the bundle's captured driver output supplies every argument, and the request
 * only selects the language and one of the standards that system accepts.
 */
export function gccReferencePlan(
	request: CrossGccCompileRequest,
	manifest: CrossGccManifest,
	jobDirectory?: string
) {
	const driver = manifest.referenceDriver;
	const workDirectory = jobDirectory ?? driver?.workDirectory;
	if (!driver || !workDirectory)
		throw new Error('This GCC bundle does not reproduce a reference system');
	if (!request || typeof request !== 'object' || typeof request.code !== 'string')
		throw new Error('GCC requires source text');
	if (
		Object.keys(request).some(
			(key) => !['code', 'language', 'standard', 'reference'].includes(key)
		)
	)
		throw new Error('A GCC reference compilation accepts only code, language and standard');
	const language = request.language ?? 'cpp';
	const entry = language === 'c' || language === 'cpp' ? driver.languages[language] : undefined;
	if (!entry) throw new Error('Invalid GCC compilation profile');
	const standard = request.standard;
	if (typeof standard !== 'string' || !Object.hasOwn(entry.standards, standard))
		throw new Error('Unsupported GCC language standard');
	if (gccUtf8ByteLength(request.code, maxWorkspaceBytes) > maxWorkspaceBytes)
		throw new Error('GCC workspace exceeds its limit');
	// GCC creates private intermediates in the job's TMPDIR. A predictable
	// /tmp/program.s would be observable via __has_include during compilation.
	const temporary = () => `${workDirectory}/.tmp/cc${crypto.randomUUID().slice(0, 6)}`;
	const values: Record<string, string> = {
		'{source}': `${workDirectory}/${entry.source}`,
		'{standard}': entry.standards[standard],
		'{assembly}': jobDirectory ? temporary() + '.s' : '/tmp/program.s',
		'{object}': jobDirectory ? temporary() + '.o' : '/tmp/program.o',
		'{output}': jobDirectory ? workDirectory + '/Main' : '/tmp/program.elf'
	};
	const outputs = [values['{assembly}'], values['{object}'], values['{output}']];
	return {
		files: [{ path: values['{source}'], contents: encoder.encode(request.code) }],
		stages: entry.stages.map(({ tool, argv }, index) => ({
			tool,
			argv: argv.map((argument) => values[argument] ?? argument),
			output: outputs[index],
			reference: { workDirectory },
			// The input and output paths vary per request. Only flags affect PCH reuse.
			...(tool === 'cc1plus'
				? {
						frontEndFlags: argv
							.filter(
								(argument) => argument !== '{source}' && argument !== '{assembly}'
							)
							.map((argument) => values[argument] ?? argument)
					}
				: {})
		})),
		cpu: 'x86-64' as const,
		emit: 'executable' as const,
		fileName: 'program.elf'
	};
}
