// Read a sealed OPWRITE1 recording locally. Only the two signatures and the
// requested 256-row block are needed, even for very long sessions.
const HEADER = 32,
	STRIDE = 24,
	FOOTER = 16,
	ROWS = 256;

/** @param {Blob} file */
export async function openWriteFile(file) {
	const size = file.size;
	const count = (size - HEADER - FOOTER) / STRIDE;
	if (!Number.isSafeInteger(size) || count < 0 || !Number.isInteger(count))
		throw new Error('Invalid recording size');
	/** @param {number} start @param {number} length */
	async function read(start, length) {
		const bytes = await file.slice(start, start + length).arrayBuffer();
		if (bytes.byteLength !== length) throw new Error('Incomplete recording');
		return new DataView(bytes);
	}
	const [header, footer] = await Promise.all([read(0, HEADER), read(size - FOOTER, FOOTER)]);
	const pid = header.getUint32(16, true),
		tid = header.getUint32(20, true),
		kind = Number(header.getBigUint64(24, true));
	if (
		String.fromCharCode(...new Uint8Array(header.buffer, 0, 8)) !== 'OPWRITE1' ||
		header.getUint32(8, true) !== HEADER ||
		header.getUint32(12, true) !== STRIDE ||
		![0, 4, 5, 6].includes(kind) ||
		(kind === 6 ? pid !== 0 || tid !== 0 : !pid || !tid) ||
		String.fromCharCode(...new Uint8Array(footer.buffer, 0, 8)) !== 'OPEND001' ||
		footer.getBigUint64(8, true) !== BigInt(count)
	)
		throw new Error('Unknown or unsealed recording');
	let first = -1;
	/** @type {Promise<DataView> | undefined} */
	let block;
	/** @param {number} index Zero-based index in this producer's stream. */
	async function readAt(index) {
		if (!Number.isSafeInteger(index) || index < 0 || index >= count)
			throw new RangeError('Invalid recording index');
		const start = Math.floor(index / ROWS) * ROWS;
		if (!block || first !== start) {
			first = start;
			block = read(HEADER + start * STRIDE, Math.min(ROWS, count - start) * STRIDE);
		}
		const view = await block;
		const at = (index - start) * STRIDE;
		const offset = view.getBigUint64(at, true),
			bits = view.getBigUint64(at + 8, true);
		const width = view.getUint32(at + 16, true),
			evidence = view.getUint32(at + 20, true);
		if (
			![1, 2, 4, 8].includes(width) ||
			(kind ? evidence !== kind : ![1, 2, 3].includes(evidence)) ||
			offset + BigInt(width) > 0xffffffffffffffffn ||
			bits >> BigInt(8 * width)
		)
			throw new Error('Invalid write record');
		return { offset, bits, width, evidence };
	}
	return { pid, tid, kind, count, readAt };
}

/** @param {HTMLElement} node @param {string} [language] */
export function attachWriteFile(node, language = 'en') {
	const ko = language === 'ko';
	/** @param {string} en @param {string} kr */
	const tr = (en, kr) => (ko ? kr : en);
	/** @template {keyof HTMLElementTagNameMap} T @param {T} tag @param {string} [label] */
	function el(tag, label = '') {
		const element = document.createElement(tag);
		if (label) element.setAttribute('aria-label', label);
		return element;
	}
	const picker = el('input', tr('Open local write logs', '로컬 쓰기 기록 열기'));
	picker.type = 'file';
	picker.multiple = true;
	picker.accept = '.opwrites';
	const list = el('select', tr('Writer file', '쓰기 파일 선택'));
	const hint = el('p'),
		status = el('p'),
		meta = el('p'),
		result = el('output');
	hint.textContent = tr(
		'Open local .opwrites files. Each file has its own timeline.',
		'내 컴퓨터의 .opwrites 파일을 엽니다. 기록 순서는 파일별로 표시합니다.'
	);
	const controls = el('div'),
		row = el('div');
	row.className = 'write-navigation';
	const previous = el('button', tr('Previous write', '이전 쓰기'));
	const next = el('button', tr('Next write', '다음 쓰기'));
	const clear = el('button');
	previous.type = next.type = clear.type = 'button';
	previous.textContent = '←';
	next.textContent = '→';
	clear.textContent = tr('Close', '닫기');
	const number = el('input', tr('Write number', '쓰기 순번'));
	number.type = 'number';
	const slider = el('input', tr('Writer timeline', '스레드 쓰기 순서'));
	slider.type = 'range';
	number.min = slider.min = '1';
	number.step = slider.step = '1';
	const total = el('span');
	row.append(previous, number, total, next, clear);
	controls.append(row, slider, meta, result);
	status.setAttribute('role', 'status');
	list.hidden = controls.hidden = true;
	node.replaceChildren(hint, picker, list, status, controls);
	// Keep keyboard stepping in this timeline independent of the main replay.
	/** @param {KeyboardEvent} e */
	function key(e) {
		e.stopPropagation();
	}
	node.addEventListener('keydown', key);
	/** @type {Awaited<ReturnType<typeof openWriteFile>> | undefined} */
	let log;
	let revision = 0,
		current = 1;
	/** @type {Map<number, number>} */
	const positions = new Map();
	/** @param {number} wanted */
	async function show(wanted) {
		if (!log || !log.count) return;
		const id = ++revision;
		if (Number.isSafeInteger(wanted)) current = Math.min(log.count, Math.max(1, wanted));
		positions.set(list.selectedIndex, current);
		number.value = slider.value = String(current);
		previous.disabled = current === 1;
		next.disabled = current === log.count;
		result.textContent = '';
		status.textContent = '';
		try {
			const { offset, bits, width, evidence } = await log.readAt(current - 1);
			if (id !== revision) return;
			const source = [
				'',
				tr('Stored operand', '저장 피연산자'),
				tr('After page write', '페이지 쓰기 직후'),
				tr('After watchpoint', '주소 쓰기 직후'),
				tr('Observed change', '관측된 변화'),
				tr('Published value', '기존 이력 값'),
				tr('Browser event', '브라우저 이벤트')
			][evidence];
			const hex = bits.toString(16).padStart(width * 2, '0');
			result.textContent =
				source +
				' · ' +
				tr('Byte ', '바이트 ') +
				offset +
				' · ' +
				width +
				' B · ' +
				bits +
				' (0x' +
				hex +
				')';
		} catch {
			if (id === revision)
				status.textContent = tr(
					'Cannot read this record.',
					'이 순번의 기록을 읽을 수 없습니다.'
				);
		}
	}
	async function select() {
		const file = picker.files?.[list.selectedIndex];
		const id = ++revision;
		log = undefined;
		controls.hidden = true;
		status.textContent = '';
		if (!file) return;
		try {
			const loaded = await openWriteFile(file);
			if (id !== revision) return;
			log = loaded;
			const ids = 'PID ' + log.pid + ' · TID ' + log.tid;
			const sample = tr(
				'Some changes may be missed.',
				'중간에 사라진 값은 빠질 수 있습니다.'
			);
			meta.textContent =
				log.kind === 6
					? tr('Browser events. ', '브라우저 이벤트에서 관측했습니다. ') + sample
					: log.kind === 4
						? tr('Observer ', '관측자 ') + ids + ' · ' + sample
						: log.kind === 5
							? tr('Existing history · Reader ', '기존 이력 · 읽은 쪽 ') + ids
							: ids;
			total.textContent = '/ ' + log.count.toLocaleString(ko ? 'ko-KR' : 'en-US');
			number.max = slider.max = String(Math.max(1, log.count));
			controls.hidden = false;
			number.disabled = slider.disabled = next.disabled = previous.disabled = !log.count;
			if (!log.count) {
				result.textContent = tr('No entries', '기록이 없습니다');
				slider.value = '1';
				number.value = '';
				return;
			}
			await show(positions.get(list.selectedIndex) ?? 1);
		} catch {
			if (id === revision)
				status.textContent = tr(
					'Invalid or incomplete .opwrites file.',
					'완료되지 않았거나 올바르지 않은 .opwrites 파일입니다.'
				);
		}
	}
	function load() {
		positions.clear();
		list.replaceChildren();
		for (const file of Array.from(picker.files ?? [])) {
			const option = el('option');
			option.textContent = file.name;
			list.append(option);
		}
		list.hidden = list.length < 2;
		void select();
	}
	picker.onchange = load;
	clear.onclick = () => {
		picker.value = '';
		load();
		picker.focus();
	};
	list.onchange = () => void select();
	number.onchange = () => void show(number.valueAsNumber);
	number.onkeydown = (e) => {
		if (e.key === 'Enter') {
			e.preventDefault();
			void show(number.valueAsNumber);
		}
	};
	slider.oninput = () => void show(slider.valueAsNumber);
	next.onclick = () => void show(current + 1);
	previous.onclick = () => void show(current - 1);
	return {
		destroy() {
			revision++;
			log = undefined;
			node.removeEventListener('keydown', key);
			node.replaceChildren();
		}
	};
}
