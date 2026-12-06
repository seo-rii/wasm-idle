import { createCrossGccWorker } from '@wasm-idle/gcc';

const element = (id) => document.getElementById(id);
let executable, activeController, downloadUrl, compiler, loadedUrl, loadedDigest;
let preparedHeader;

function releaseCompiler() {
	compiler?.dispose();
	compiler = undefined;
	preparedHeader = undefined;
}

async function prepareHeader({ cpu, optimization }, signal) {
	const status = element('status');
	if (!compiler.manifest.capabilities.precompiledHeaders) {
		status.textContent = 'This GCC bundle does not support precompiled headers.';
		return;
	}
	if (preparedHeader?.cpu === cpu && preparedHeader.optimization === optimization) {
		status.textContent = 'The header is already prepared for these settings.';
		return;
	}
	preparedHeader = undefined;
	status.textContent = 'Precompiling bits/stdc++.h…';
	const result = await compiler.precompileHeader({ cpu, optimization }, { signal });
	if (result.exitCode !== 0)
		throw new Error(result.stderr || result.stdout || 'Header preparation failed.');
	preparedHeader = { cpu, optimization };
	status.textContent = `Header ready for C++20, ${cpu}, -O${optimization}.`;
}

function updateHeaderButton() {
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

element('run').addEventListener('click', async () => {
	if (activeController || !executable) return;
	const controller = new AbortController();
	const program = executable;
	const input = element('stdin').value;
	activeController = controller;
	updateHeaderButton();
	element('run').disabled = true;
	element('compile').disabled = true;
	element('cancel').disabled = false;
	clearRunOutput();
	element('run-status').textContent = 'Starting a fresh Linux guest…';
	try {
		const { runElf } = await import('./run-elf.js');
		const result = await runElf(program, input, {
			signal: controller.signal,
			onStarted: () => {
				element('run-status').textContent = 'Running the executable…';
			}
		});
		element('stdout').textContent = result.stdout;
		element('stderr').textContent = result.stderr;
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
	const request = {
		code: element('source').value,
		language: element('language').value,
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
		if (!compiler || loadedUrl !== manifestUrl || loadedDigest !== manifestSha256) {
			releaseCompiler();
			element('status').textContent = 'Verifying and loading the GCC bundle…';
			compiler = await createCrossGccWorker({
				manifestUrl,
				manifestSha256,
				lazyTools: true,
				signal: activeController.signal
			});
			loadedUrl = manifestUrl;
			loadedDigest = manifestSha256;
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
			executable = artifact.bytes;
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
