import { createCrossGccWorker } from '@wasm-idle/gcc';

const element = (id) => document.getElementById(id);
let executable, activeController, downloadUrl, compiler, loadedKey;
let preparedHeader, inputController;

function updateProfile() {
	const judge = element('compiler').value === 'aonohako';
	const settings = element('aonohako-settings');
	settings.hidden = settings.disabled = !judge;
	for (const id of ['cpu', 'emit', 'optimization']) element(id).closest('label').hidden = judge;
	const [cpp, c] = element('language').options;
	cpp.textContent = judge ? 'C++17' : 'GNU C++20';
	c.textContent = judge ? 'C11' : 'GNU C17';
}

element('compiler').addEventListener('change', () => {
	releaseCompiler();
	clearDownload();
	updateProfile();
	element('diagnostics').hidden = true;
	element('status').textContent = 'Ready to load a verified GCC bundle.';
});
updateProfile();

function releaseCompiler() {
	compiler?.dispose();
	compiler = undefined;
	preparedHeader = undefined;
}

async function prepareHeader({ cpu, optimization, reference, standard }, signal) {
	const status = element('status');
	if (!compiler.manifest.capabilities.precompiledHeaders) {
		status.textContent = 'This GCC bundle does not support precompiled headers.';
		return;
	}
	const profile = reference ? { reference, standard } : { cpu, optimization };
	const key = JSON.stringify(profile);
	if (preparedHeader === key) {
		status.textContent = 'The header is already prepared for these settings.';
		return;
	}
	preparedHeader = undefined;
	status.textContent = 'Precompiling bits/stdc++.h…';
	const result = await compiler.precompileHeader(profile, { signal });
	if (result.exitCode !== 0)
		throw new Error(result.stderr || result.stdout || 'Header preparation failed.');
	preparedHeader = key;
	status.textContent = reference
		? 'Header ready for Aonohako C++17.'
		: `Header ready for C++20, ${cpu}, -O${optimization}.`;
}

function updateHeaderButton() {
	element('compiler').disabled = Boolean(activeController);
	const button = element('prepare-header');
	button.hidden = element('language').value !== 'cpp';
	button.disabled = Boolean(activeController);
}
element('language').addEventListener('change', updateHeaderButton);
updateHeaderButton();

function clearDownload() {
	executable = undefined;
	element('execution').hidden = true;
	element('run').disabled = true;
	clearRunOutput();
	if (downloadUrl) URL.revokeObjectURL(downloadUrl);
	downloadUrl = undefined;
	element('download').hidden = true;
	element('download').removeAttribute('href');
}

function clearRunOutput() {
	for (const id of ['run-status', 'stdout', 'stderr']) element(id).textContent = '';
	element('output').hidden = true;
}

element('send-input').addEventListener('click', () => {
	if (!inputController) return;
	const field = element('stdin');
	inputController.enqueue(field.value.endsWith('\n') ? field.value : field.value + '\n');
	field.value = '';
	element('send-input').disabled = true;
	field.focus();
});

element('end-input').addEventListener('click', () => {
	inputController?.close();
	inputController = undefined;
	element('send-input').disabled = true;
	element('end-input').disabled = true;
});

function showOutput(id, text) {
	element(id).append(text);
	element('output').hidden = false;
}

element('run').addEventListener('click', async () => {
	if (activeController || !executable) return;
	const controller = new AbortController();
	const program = executable;
	const interactive = element('interactive').checked;
	const input = interactive
		? new ReadableStream(
				{
					start(controller) {
						inputController = controller;
					},
					pull() {
						element('send-input').disabled = false;
					}
				},
				{ highWaterMark: 0 }
			)
		: element('stdin').value;
	element('interactive').disabled = true;
	element('send-input').hidden = !interactive;
	element('send-input').disabled = true;
	element('end-input').hidden = !interactive;
	element('end-input').disabled = false;
	activeController = controller;
	updateHeaderButton();
	element('run').disabled = true;
	element('compile').disabled = true;
	element('cancel').disabled = false;
	clearRunOutput();
	element('run-status').textContent = 'Starting a fresh Linux guest…';
	try {
		const { runElf } = await import('./run-elf.js');
		const result = await runElf(program.bytes, input, {
			aonohako: program.aonohako,
			signal: controller.signal,
			onStdout: (text) => showOutput('stdout', text),
			onStderr: (text) => showOutput('stderr', text),
			onStarted: () => {
				element('run-status').textContent = 'Running the executable…';
			}
		});
		element('output').hidden = false;
		element('run-status').textContent =
			result.exitCode === null
				? `Terminated by signal ${result.signal}.`
				: `Exited with code ${result.exitCode}.`;
	} catch (error) {
		element('run-status').textContent = controller.signal.aborted
			? 'Execution cancelled.'
			: `Execution failed: ${error?.message || error}`;
	} finally {
		inputController = undefined;
		element('interactive').disabled = false;
		element('send-input').hidden = true;
		element('end-input').hidden = true;
		activeController = undefined;
		updateHeaderButton();
		element('run').disabled = !executable;
		element('compile').disabled = false;
		element('cancel').disabled = true;
	}
});

element('cancel').addEventListener('click', () => activeController?.abort());
element('form').addEventListener('submit', async (event) => {
	event.preventDefault();
	if (activeController) return;
	const preparingHeader = event.submitter === element('prepare-header');
	const manifestInput = element('manifest').value.trim();
	const manifestSha256 = element('sha256').value.trim();
	const code = element('source').value;
	const language = element('language').value;
	const aonohako =
		element('compiler').value === 'aonohako'
			? {
					workRoot: element('work-root').value,
					compileId: element('compile-id').valueAsNumber,
					epochSeconds: element('epoch').valueAsNumber
				}
			: undefined;
	if (aonohako) {
		if (Number.isNaN(aonohako.compileId)) delete aonohako.compileId;
		if (Number.isNaN(aonohako.epochSeconds)) delete aonohako.epochSeconds;
	}
	const request = aonohako
		? { code, language, reference: true, standard: language === 'c' ? 'c11' : 'c++17' }
		: {
				code,
				language,
				cpu: element('cpu').value,
				emit: element('emit').value,
				optimization: element('optimization').value
			};
	if (preparingHeader) element('run').disabled = true;
	else clearDownload();
	element('diagnostics').hidden = true;
	element('diagnostics').textContent = '';
	element('compile').disabled = true;
	element('cancel').disabled = false;
	activeController = new AbortController();
	updateHeaderButton();
	const started = performance.now();
	try {
		const manifestUrl = new URL(manifestInput, document.baseURI).href;
		const key = JSON.stringify([manifestUrl, manifestSha256, aonohako]);
		if (!compiler || loadedKey !== key) {
			releaseCompiler();
			element('status').textContent = 'Verifying and loading the GCC bundle…';
			compiler = await createCrossGccWorker({
				manifestUrl,
				manifestSha256,
				aonohako,
				lazyTools: true,
				signal: activeController.signal
			});
			loadedKey = key;
		}
		if (preparingHeader) {
			await prepareHeader(request, activeController.signal);
			return;
		}
		element('status').textContent =
			`Compiling with GCC ${compiler.identity.compilerVersion} (${compiler.manifest.qualification.status} producer qualification)…`;
		const result = await compiler.compile(request, { signal: activeController.signal });
		element('diagnostics').textContent = [
			result.stdout,
			result.stderr,
			...result.stages.map(
				(stage) =>
					`${stage.tool}: exit ${stage.exitCode}, ${stage.milliseconds.toFixed(0)} ms, ${(stage.peakMemoryBytes / 1048576).toFixed(1)} MiB Wasm memory`
			)
		]
			.filter(Boolean)
			.join('\n');
		element('diagnostics').hidden = false;
		if (result.exitCode !== 0 || !result.artifact) {
			element('status').textContent = `Compilation failed (exit ${result.exitCode}).`;
			return;
		}
		const artifact = result.artifact;
		downloadUrl = URL.createObjectURL(
			new Blob([artifact.bytes], {
				type: artifact.format === 'assembly' ? 'text/plain' : 'application/octet-stream'
			})
		);
		const download = element('download');
		download.href = downloadUrl;
		download.download = artifact.fileName;
		download.textContent = `Download ${artifact.fileName}`;
		download.hidden = false;
		if (artifact.format === 'elf-executable') {
			executable = {
				bytes: artifact.bytes,
				aonohako: aonohako && { workRoot: aonohako.workRoot }
			};
			element('execution').hidden = false;
			element('run').disabled = false;
		}
		element('status').textContent =
			`${artifact.format} · ${artifact.bytes.length.toLocaleString()} bytes · ${((performance.now() - started) / 1000).toFixed(1)} seconds including bundle loading.`;
	} catch (error) {
		releaseCompiler();
		if (!preparingHeader) clearDownload();
		const operation = preparingHeader ? 'Header preparation' : 'Compilation';
		element('status').textContent =
			error?.name === 'AbortError'
				? `${operation} cancelled; the Worker was terminated.`
				: `${operation} failed: ${error?.message || error}`;
	} finally {
		activeController = undefined;
		updateHeaderButton();
		if (preparingHeader) element('run').disabled = !executable;
		element('compile').disabled = false;
		element('cancel').disabled = true;
	}
});

window.addEventListener('beforeunload', () => {
	activeController?.abort();
	releaseCompiler();
	clearDownload();
});
