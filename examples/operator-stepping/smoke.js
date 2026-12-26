const status = document.getElementById('result');
const input = '4\n';
function check(condition, message) {
	if (!condition) throw new Error(message);
}

function record(language, code) {
	const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
	let timeout;
	return new Promise((resolve, reject) => {
		timeout = setTimeout(() => reject(new Error('Worker timeout')), 45000);
		worker.onerror = (e) => reject(new Error(e.message));
		worker.onmessage = ({ data }) =>
			data.error ? reject(new Error(data.error)) : resolve(data.result);
		worker.postMessage({ language, code, stdin: input });
	}).finally(() => {
		clearTimeout(timeout);
		worker.terminate();
	});
}

function program(language) {
	if (language === 'PY')
		return '# 계산 🧮\nn=int(input())\nx=2+3*n\nold=x\nx+=1\nok=False and 1/0\nprint(x,old,ok)\n';
	const cpp = language === 'CPP';
	return [
		'// 계산 🧮',
		cpp ? '#include <iostream>' : '#include <stdio.h>',
		'int main(){ int n;',
		cpp ? 'std::cin >> n;' : 'scanf("%d",&n);',
		'int x=2+3*n,old=x++; int ok=0 && ++old;',
		cpp
			? 'std::cout << x << " " << old << " " << ok << "\\n";'
			: 'printf("%d %d %d\\n", x,old,ok);',
		'return 0; }'
	].join('\n');
}

async function test(language) {
	const code = program(language);
	const py = language === 'PY';
	const { events, exitCode, truncated, stdout, stderr } = await record(language, code);
	check(exitCode === 0 && !truncated, 'incomplete run ' + stderr);
	check(stdout.trim() === (py ? '15 14 False' : '15 14 0'), 'unexpected output ' + stdout);
	const parts = events.map((e) => code.slice(e.start, e.end));
	const product = parts.indexOf('3*n');
	check(
		product >= 0 && String(events[product].value) === '12',
		'wrong multiplication or Unicode offsets'
	);
	check(String(events[product].locals.n) === '4', 'missing stdin value');
	check(parts.indexOf('2+3*n') > product, 'evaluation order');
	const increment = parts.indexOf(py ? 'x+=1' : 'x++');
	check(
		increment > 0 && String(events[increment].value) === (py ? '15' : '14'),
		'increment result'
	);
	check(String(events[increment].locals.x) === '15', 'updated value');
	check(String(events[increment - 1].locals.x) === '14', 'previous snapshot');
	check(!parts.includes(py ? '1/0' : '++old'), 'short-circuit');
	status.textContent +=
		'\nPASS ' + language + ' · ' + events.length + ' steps · ' + stdout.trim();
}

for (const language of ['C', 'CPP', 'PY']) {
	try {
		await test(language);
	} catch (error) {
		status.textContent += '\nFAIL ' + language + ' · ' + String(error);
		throw error;
	}
}
status.textContent += '\nALL PASS';
