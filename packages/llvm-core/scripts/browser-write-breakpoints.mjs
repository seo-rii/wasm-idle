// Optional Chromium debugging helper. The caller owns a fresh, dedicated
// DevTools session for its own lesson. No remote connection or page script
// evaluation is performed here. Only debugger locations in one file are used.
export async function installWriteBreakpoints(session, scriptURL, options = {}) {
	const url = new URL(scriptURL);
	if (
		(!['http:', 'https:'].includes(url.protocol) && !(url.protocol === 'file:' && !url.host)) ||
		url.username ||
		url.password
	)
		throw new TypeError('Expected a lesson script URL');
	const { name = '__operatorCheckpoint', startLine = 0, endLine, indexName } = options;
	if (
		(indexName !== undefined &&
			(typeof indexName !== 'string' || !/^[a-zA-Z_$][\w$]*$/u.test(indexName))) ||
		typeof name !== 'string' ||
		!/^[a-zA-Z_$][\w$]*$/u.test(name) ||
		!Number.isSafeInteger(startLine) ||
		startLine < 0 ||
		(endLine !== undefined && (!Number.isSafeInteger(endLine) || endLine <= startLine))
	)
		throw new RangeError('Invalid checkpoint name or source lines');
	// An optional single identifier, never an expression. Its current
	// numeric value stays in the same realm as the observer.
	const local = indexName
		? 'typeof ' + indexName + ' === "number" ? ' + indexName + ' : void 0'
		: '';
	const condition = '(globalThis.' + name + '?.(' + local + '), false)';
	const scripts = new Map();
	const onScript = (script) => {
		if (
			script.url === url.href &&
			!script.hasSourceURL &&
			script.scriptLanguage !== 'WebAssembly'
		)
			scripts.set(script.scriptId, script);
	};
	session.on('Debugger.scriptParsed', onScript);
	try {
		await session.send('Debugger.enable');
	} finally {
		session.off('Debugger.scriptParsed', onScript);
	}
	if (scripts.size !== 1)
		throw new Error('Expected one already loaded lesson script at this URL');
	const [script] = scripts.values();
	const { scriptId } = script;
	const first = Math.max(script.startLine, startLine);
	if (first > script.endLine || (endLine !== undefined && endLine <= script.startLine))
		throw new RangeError('No executable locations in the requested range');
	const start = {
		scriptId,
		lineNumber: first,
		columnNumber: first === script.startLine ? script.startColumn : 0
	};
	const end =
		endLine === undefined || endLine > script.endLine
			? { scriptId, lineNumber: script.endLine, columnNumber: script.endColumn }
			: { scriptId, lineNumber: endLine, columnNumber: 0 };
	const { locations } = await session.send('Debugger.getPossibleBreakpoints', { start, end });
	const ids = new Set();
	async function remove() {
		const failures = [];
		for (const breakpointId of ids) {
			try {
				await session.send('Debugger.removeBreakpoint', { breakpointId });
				ids.delete(breakpointId);
			} catch (error) {
				failures.push(error);
			}
		}
		if (failures.length)
			throw new AggregateError(failures, 'Could not remove all write breakpoints');
	}
	try {
		const points = new Set();
		for (const { lineNumber, columnNumber } of locations) {
			if (lineNumber < first || (endLine !== undefined && lineNumber >= endLine)) continue;
			const key = lineNumber + ':' + columnNumber;
			if (points.has(key)) continue;
			points.add(key);
			const { breakpointId } = await session.send('Debugger.setBreakpoint', {
				location: { scriptId, lineNumber, columnNumber },
				condition
			});
			ids.add(breakpointId);
		}
		if (!ids.size) throw new Error('No executable locations in the requested range');
		return { count: ids.size, remove };
	} catch (error) {
		await remove();
		throw error;
	}
}
