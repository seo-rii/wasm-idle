const $ = (id) => document.getElementById(id);
const samples = {
	C: '#include <stdio.h>\n\nint main(void) {\n    int n;\n    scanf("%d", &n);\n    int x = 2 + 3 * n;\n    int old = x++;\n    int ok = x < 10 && ++n;\n    printf("%d %d %d\\n", x, old, ok);\n    return 0;\n}\n',
	CPP: '#include <iostream>\n\nint main() {\n    int n;\n    std::cin >> n;\n    int sum = 0;\n    for (int i = 1; i <= n; ++i) {\n        sum += i * 2;\n    }\n    std::cout << sum << "\\n";\n    return 0;\n}\n',
	PY: 'n = int(input())\ntotal = 0\nfor i in range(1, n + 1):\n    total += i * 2\nprint(total)\n'
};
let steps = [],
	index = 0,
	worker,
	timeout,
	language = 'C';
const src = $('source');
src.value = samples.C;
function paint(current) {
	const view = $('paint');
	if (current) {
		const mark = document.createElement('mark');
		mark.textContent = src.value.slice(current.start, current.end);
		view.replaceChildren(
			src.value.slice(0, current.start),
			mark,
			src.value.slice(current.end) + '\n'
		);
		const x = mark.offsetLeft;
		if (x < src.scrollLeft || x > src.scrollLeft + src.clientWidth - 60)
			src.scrollLeft = Math.max(0, x - 40);
	} else view.textContent = src.value + '\n';
	view.scrollTop = src.scrollTop;
	view.scrollLeft = src.scrollLeft;
}
src.onscroll = () => {
	$('paint').scrollTop = src.scrollTop;
	$('paint').scrollLeft = src.scrollLeft;
};
paint();
function display(i) {
	index = i;
	const current = steps[i];
	$('prev').disabled = !i;
	$('next').disabled = i + 1 >= steps.length;
	$('position').disabled = steps.length < 2;
	$('position').max = Math.max(0, steps.length - 1);
	$('position').value = i;
	$('count').textContent = (current ? i + 1 : 0) + ' / ' + steps.length;
	$('values').replaceChildren();
	if (!current) {
		paint();
		$('step').textContent = 'Expression';
		$('operation').textContent = 'Select Record to begin.';
		return;
	}
	const { start, end, value, operator, locals } = current;
	const line = src.value.slice(0, start).split('\n').length;
	$('step').textContent = 'Line ' + line + ' · ' + operator;
	$('operation').textContent = src.value.slice(start, end) + ' → ' + value;
	const before = steps[i - 1]?.locals || {};
	for (const [name, v] of Object.entries(locals)) {
		const row = $('values').insertRow();
		row.insertCell().textContent = name;
		const changed = !Object.hasOwn(before, name) || before[name] !== v;
		if (changed) row.className = 'changed';
		row.insertCell().textContent =
			changed && Object.hasOwn(before, name) ? before[name] + ' → ' + v : String(v);
	}
	src.scrollTop = Math.max(
		0,
		(line - 1) * parseFloat(getComputedStyle(src).lineHeight) - src.clientHeight / 3
	);
	paint(current);
}
function reset() {
	steps = [];
	display(0);
	$('output').textContent = '';
	$('status').textContent = 'Ready to record.';
}
function finish(message) {
	clearTimeout(timeout);
	worker?.terminate();
	worker = undefined;
	$('run').disabled = $('language').disabled = src.readOnly = $('input').readOnly = false;
	$('stop').disabled = true;
	$('status').textContent = message;
}
$('language').onchange = () => {
	samples[language] = src.value;
	language = $('language').value;
	src.value = samples[language];
	reset();
};
src.oninput = $('input').oninput = reset;
$('prev').onclick = () => display(index - 1);
$('next').onclick = () => display(index + 1);
$('position').oninput = () => display(Number($('position').value));
$('stop').onclick = () => finish('Stopped.');
$('run').onclick = () => {
	reset();
	$('run').disabled = $('language').disabled = src.readOnly = $('input').readOnly = true;
	$('stop').disabled = false;
	$('status').textContent = 'Loading runtime and recording…';
	try {
		worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
		timeout = setTimeout(() => finish('Stopped after 45 seconds.'), 45000);
		worker.onerror = (e) => finish(e.message || 'Worker failed');
		worker.onmessage = ({ data }) => {
			if (data.error) return finish(data.error);
			const { events, stdout, stderr, truncated, exitCode } = data.result;
			steps = events;
			$('output').textContent = stdout + stderr;
			finish(
				'Exit ' +
					exitCode +
					' · ' +
					events.length +
					' steps' +
					(truncated ? ' (truncated)' : '')
			);
			display(0);
			if (!events.length)
				$('operation').textContent = 'No supported expression was recorded.';
		};
		worker.postMessage({ language, code: src.value, stdin: $('input').value });
	} catch (e) {
		finish(String(e));
	}
};
