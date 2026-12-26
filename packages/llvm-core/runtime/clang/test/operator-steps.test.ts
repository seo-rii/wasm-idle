import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { expect, it } from 'vitest';
import Runtime from '../src/artifact-runtime.js';
import { executeBrowserClangArtifact } from '../src/browser-execution.js';
import { recordClangOperators } from '../src/debug/operator-steps.js';

const base = new URL('../../../../../static/clang/', import.meta.url);
const runtimeBaseUrl = 'https://example.invalid/clang/';
const fetchImpl: typeof fetch = async (input) => {
	const url = new URL(input instanceof Request ? input.url : String(input));
	if (!url.href.startsWith(runtimeBaseUrl)) throw new Error('Unexpected asset ' + url.href);
	const file = new URL(url.pathname.slice('/clang/'.length), base);
	return new Response(Uint8Array.from(await readFile(file)));
};
const assets = ['bin/clang.wasm.gz', 'bin/lld.wasm.gz', 'bin/memfs.wasm.gz', 'bin/sysroot.tar.gz'];
const available = assets.every((path) => existsSync(new URL(path, base)));

it('rejects an invalid bound before starting the compiler', async () => {
	await expect(
		recordClangOperators(
			{ runtimeBaseUrl, fetchImpl },
			{ code: '', language: 'C', maxSteps: 0 }
		)
	).rejects.toThrow('maxSteps');
});

// Use the staged browser toolchain where available. The npm package contains no binaries.
for (const language of ['C', 'CPP'] as const) {
	it.skipIf(!available)(
		language + ' records recursion, void helpers and independent caller state',
		async () => {
			const cpp = language === 'CPP';
			const code = [
				'// 계산 🧮',
				cpp ? '#include <iostream>' : '#include <stdio.h>',
				'int f(int n){if(n<=1)return 1;int x=n;return x*f(n-1);}',
				'void g(int n){int x=n+2; x++;}',
				cpp ? 'struct Calc { int twice(int a) const {return a*2;} };' : '',
				'int main(){int n;',
				cpp ? 'std::cin>>n;' : 'scanf("%d",&n);',
				cpp ? 'Calc c; int result=c.twice(n);' : '',
				'int x=f(n);g(n);int old=x++;int ok=0 && ++old;',
				cpp ? 'std::cout<<x<<" "<<old;' : 'printf("%d %d",x,old);',
				'return 0;}'
			].join('\n');
			const manifest = JSON.parse(
				await readFile(new URL('runtime-manifest.v1.json', base), 'utf8')
			);
			const result = await recordClangOperators(
				{ runtimeBaseUrl, manifest, fetchImpl },
				{ code, language, stdin: '4\n' }
			);
			expect(result.stdout).toBe('25 24');
			expect(result.exitCode).toBe(0);
			const { events } = result;
			const expressions = events.map((e) => code.slice(e.start, e.end));
			const deepest = events.find((e) => e.frames.length === 5)!;
			expect(deepest.frames.map((f) => f.functionName)).toEqual(['f', 'f', 'f', 'f', 'main']);
			expect(deepest.frames.map((f) => f.locals.n)).toEqual([1, 2, 3, 4, 4]);
			expect(new Set(deepest.frames.map((f) => f.id)).size).toBe(5);
			expect(events[expressions.lastIndexOf('x*f(n-1)')].value).toBe(24);
			expect(events[expressions.indexOf('n+2')].frames[0].functionName).toBe('g');
			if (cpp) {
				expect(events[expressions.indexOf('a*2')].frames[0].functionName).toBe('twice');
				expect(events[expressions.indexOf('c.twice(n)')].value).toBe(8);
			}
			const increment = expressions.lastIndexOf('x++');
			expect(events[increment - 1].operator).toBe('void call');
			expect(events[increment - 1].locals.x).toBe(24);
			expect(events[increment]).toMatchObject({ value: 24, locals: { x: 25 } });
			expect(expressions).not.toContain('++old');
		},
		60000
	);
}

async function compareWithOriginal(code: string, cppVersion = '17') {
	const manifest = JSON.parse(await readFile(new URL('runtime-manifest.v1.json', base), 'utf8'));
	const options = { runtimeBaseUrl, manifest, fetchImpl };
	const settings = { language: 'CPP' as const, cppVersion, fileName: 'main.cpp' };
	const runtime = new Runtime(options);
	await runtime.ready;
	const artifact = await runtime.compileArtifact(code, { ...settings, compileArgs: ['-O0'] });
	const original = await executeBrowserClangArtifact(artifact, {});
	const recorded = await recordClangOperators(options, { ...settings, code });
	expect(recorded).toMatchObject({ ...original, truncated: false });
	expect(recorded.exitCode).toBe(0);
	const events = recorded.events;
	return {
		events,
		stdout: recorded.stdout,
		at: (text: string) => events.find((e) => code.slice(e.start, e.end) === text)
	};
}

it.skipIf(!available)(
	'records noncopyable results, overloaded stores and destruction in execution order',
	async () => {
		const { events, stdout, at } = await compareWithOriginal(
			[
				'#include <stdio.h>',
				'class Box {',
				'  int x;',
				'public:',
				'  Box(int v): x(v) { printf("+%d ", x); }',
				'  Box(const Box&) = delete;',
				'  Box(Box&&) = delete;',
				'  ~Box() { printf("-%d ", x); }',
				'  Box operator+(const Box& b) const { return Box(x+b.x); }',
				'  Box& operator+=(const Box& b) { x+=b.x; return *this; }',
				'  int& operator[](int i) { return x; }',
				'  friend bool operator==(const Box& a, const Box& b) { return a.x==b.x; }',
				'  Box* operator&() = delete;',
				'};',
				'Box make(int n) { return Box(n); }',
				'int main() {',
				'  Box a(2); auto b=make(3); Box c=a+b;',
				'  c+=b; bool same=c==b; c[0]=4;',
				'  return same;',
				'}'
			].join('\n')
		);
		expect(stdout).toBe('+2 +3 +5 -4 -3 -2 ');
		const created = events.filter((e) => e.operator === 'construct');
		expect(created.map((e) => e.value)).toEqual(['Box#1 {x=2}', 'Box#2 {x=3}', 'Box#3 {x=5}']);
		expect(created[2].frames.map((f) => f.functionName)).toEqual(['Box', 'operator+', 'main']);
		expect(at('make(3)')).toMatchObject({ operator: 'call', value: created[1].value });
		expect(at('b=make(3)')?.locals.b).toBe(created[1].value);
		expect(at('a+b')).toMatchObject({ operator: 'operator+', value: created[2].value });
		expect(at('x+b.x')?.locals).toMatchObject({ this: created[0].value, b: created[1].value });
		expect(at('c+=b')).toMatchObject({ operator: 'operator+=', value: 'Box#3 {x=8}' });
		expect(at('c==b')).toMatchObject({ operator: 'operator==', value: 0 });
		expect(at('c[0]')).toMatchObject({
			operator: 'operator[]',
			value: 'int&',
			locals: { c: 'Box#3 {x=8}' }
		});
		expect(at('c[0]=4')?.locals.c).toBe('Box#3 {x=4}');
		const destroyed = events.filter((e) => e.operator === 'destroy');
		expect(destroyed[0].frames[1].locals.c).toBe('Box#3 {x=4}');
		expect(destroyed[1].frames[1].locals).not.toHaveProperty('c');
		expect(destroyed.map((e) => e.locals.this)).toEqual([
			'Box#3 {x=4}',
			created[1].value,
			created[0].value
		]);
	},
	60000
);

it.skipIf(!available)(
	'preserves named return elision, explicit copy and move operations and aggregate values',
	async () => {
		const { events, stdout, at } = await compareWithOriginal(
			[
				'#include <stdio.h>',
				'struct Value {',
				'  int n;',
				'  Value(int x);',
				'  Value(const Value& v): n(v.n) { printf("copy "); }',
				'  Value(Value&& v): n(v.n) { printf("move "); v.n=0; }',
				'  ~Value();',
				'  static Value make(int x);',
				'  int operator()(int y) const { return n*y; }',
				'};',
				'Value::Value(int x): n(x) {}',
				'Value::~Value() { printf("end%d ", n); }',
				'Value Value::make(int x) { Value result(x); return result; }',
				'struct Point { int x, y; };',
				'Point pairOf(int v) { return {v,v+1}; }',
				'int main() {',
				'  auto a=Value::make(3);',
				'  Value b(a); Value c(static_cast<Value&&>(b));',
				'  Point p=pairOf(c(2));',
				'  printf("%d ",p.y);',
				'}'
			].join('\n')
		);
		expect(stdout).toBe('copy move 7 end3 end0 end3 ');
		expect(events.filter((e) => e.operator === 'construct')).toHaveLength(3);
		expect(at('Value::make(3)')?.value).toBe('Value#1 {n=3}');
		expect(at('c(2)')).toMatchObject({
			operator: 'operator()',
			value: 6,
			locals: { b: 'Value#2 {n=0}' }
		});
		expect(at('pairOf(c(2))')).toMatchObject({ operator: 'call', value: 'Point#4 {x=6, y=7}' });
		expect(at('p=pairOf(c(2))')?.locals.p).toBe('Point#4 {x=6, y=7}');
	},
	60000
);

it.skipIf(!available)(
	'matches overloaded calls by declaration and keeps temporaries alive until the full expression ends',
	async () => {
		const { events, at, stdout } = await compareWithOriginal(
			[
				'#include <stdio.h>',
				'struct V {',
				'  int x;',
				'  V(int n): x(n) {}',
				'  V(const V&) = delete;',
				'  V operator+(const V& rhs) const { return {x+rhs.x}; }',
				'  V operator+(int n) const { return V(x+n); }',
				'  V& operator++() { x++; return *this; }',
				'  int& operator[](int) { return x; }',
				'  ~V() { printf("%d ",x); }',
				'};',
				'V make(int n) { return V(n); }',
				'int main() {',
				'  V a=make(2)+make(3);',
				'  V b=a+4; ++b; int result=b[0];',
				'  return result!=10;',
				'}'
			].join('\n')
		);
		// C++ leaves the evaluation order of the operands of + unspecified.
		expect(stdout).toMatch(/^(2 3|3 2) 10 5 $/);
		expect(at('make(2)')?.value).toMatch(/^V#\d+ \{x=2\}$/);
		expect(at('make(3)')?.value).toMatch(/^V#\d+ \{x=3\}$/);
		expect(at('x+rhs.x')?.locals).toMatchObject({
			this: at('make(2)')?.value,
			rhs: at('make(3)')?.value
		});
		expect(events.filter((e) => e.operator === 'operator+').map((e) => e.value)).toEqual([
			'V#3 {x=5}',
			'V#4 {x=9}'
		]);
		expect(at('++b')).toMatchObject({ operator: 'operator++', value: 'V#4 {x=10}' });
		expect(at('b[0]')).toMatchObject({ operator: 'operator[]', value: 10 });
	},
	60000
);
it.skipIf(!available)(
	'keeps C++20 synthesized comparisons intact and observes stream overloads',
	async () => {
		const { at, stdout, events } = await compareWithOriginal(
			[
				'#include <iostream>',
				'struct Item {',
				'  int x;',
				'  bool operator==(const Item& b) const { return x==b.x; }',
				'  friend std::ostream& operator<<(std::ostream& os, const Item& a) { return os<<a.x; }',
				'};',
				'int main() { Item a{2}, b{3}; if (a!=b) std::cout<<a<<b; }'
			].join('\n'),
			'20'
		);
		expect(stdout).toBe('23');
		expect(at('a!=b')).toMatchObject({ operator: '!=', value: 1 });
		expect(at('x==b.x')?.frames[0].functionName).toBe('operator==');
		expect(events.filter((e) => e.operator === 'operator<<')).toHaveLength(2);
	},
	60000
);
it.skipIf(!available)(
	'selects template specializations and snapshots implicit object lifetimes',
	async () => {
		const { events, at } =
			await compareWithOriginal(`template<class T> T twice(T v) { return v*2; }
template<class T> struct Pair {
  T a,b;
  Pair(T first, T second): a(first),b(second) {}
  Pair operator+(const Pair& rhs) const {return {a+rhs.a,b+rhs.b};}
  T sum() const {return a+b;}
};
struct Point { int x=2,y=3; };
struct Center { Point p; int z=1; };
struct Shape { Center center; int tag=5; };
int main(){
 Shape s;
 Shape t=s;
 t.center.p.x+=4;
 int old=t.center.p.x++;
 Shape moved=static_cast<Shape&&>(t);
 Pair<int> a(1,2), b(3,4);
 auto c=a+b;
 Pair<double> d(1.25,3.5);
 int i=twice(c.sum());
 double n=twice(d.sum());
 return i==20 && n==9.5 && s.center.p.x==2 && moved.center.p.x==7 && old==6 ? 0:1;
}`);
		expect(
			events.filter((e) => e.operator.startsWith('implicit ')).map((e) => e.operator)
		).toEqual(['implicit default', 'implicit copy', 'implicit move']);
		const calculations = events.filter((e) => e.operator === '*');
		expect(calculations.map((e) => [e.frames[0].functionName, e.value])).toEqual([
			['twice<int>', 20],
			['twice<double>', 9.5]
		]);
		expect(at('d.sum()')?.value).toBe(4.75);
		expect(at('a+b')?.value).toContain('Pair<int>#');
		const pointX = (event: (typeof events)[number], key: string) =>
			event.frames[0].members?.[key]?.[0].children?.[0].children?.[0];
		const copy = at('t=s')!,
			changed = at('t.center.p.x+=4')!;
		expect(pointX(copy, 't')).toEqual({ name: 'x', value: 2 });
		expect(pointX(changed, 't')).toEqual({ name: 'x', value: 6 });
		expect(pointX(changed, 's')).toEqual({ name: 'x', value: 2 });
		expect(at('t.center.p.x++')?.value).toBe(6);
		expect(pointX(at('moved=static_cast<Shape&&>(t)')!, 'moved')).toEqual({
			name: 'x',
			value: 7
		});
	},
	60000
);
it.skipIf(!available)(
	'records bounded STL snapshots and key-based edits without re-evaluating indices',
	async () => {
		const { events, stdout, at } = await compareWithOriginal(`#include <vector>
#include <map>
#include <string>
#include <iostream>
using namespace std;

void bump(vector<int>& xs) { xs[1]++; }
int main() {
    vector<int> v{1, 2};
    v[0] += 4;
    v.push_back(7);
    bump(v);
    v.erase(v.begin());
    map<string, int> scores{{"a", 10}};
    scores["b"] = 42;
    scores["a"]++;
    scores.erase("b");
    string s = "cat";
    s[0] = 'b';
    s += "!";
    s.pop_back();
    vector<vector<int>> grid{{1,2},{3,4}};
    grid[1][0] = 99;
    map<string, vector<int>> groups;
    groups["g"].push_back(8);
    vector<int> many(100,7);
    int index=0;
    many[index++] = 5;
    vector<bool> bits{false,true};
    bits[0]=true;
    string utf="한";
    map<int,string> labels{{9,"nine"}};
    labels[9]="changed";
    vector<long long> ids{9007199254740993LL};
    if(index!=1 || many[0]!=5) return 1;
    std::cout << v[0] << ' ' << scores.at("a") << ' ' << s << ' ' << grid[1][0] << ' ' << groups["g"][0];
}`);
		expect(stdout).toBe('3 11 bat 99 8');
		const fields = (expr: string, name: string) => at(expr)!.frames[0].members![name];
		expect(at('v[0] += 4')?.elementChanges).toEqual(['v[0] 1 → 5']);
		expect(at('v.push_back(7)')?.elementChanges).toEqual(['v[2] ∅ → 7']);
		expect(at('xs[1]++')?.value).toBe(2);
		expect(at('xs[1]++')?.frames[1].members?.v[2].value).toBe(3);
		expect(fields('v.erase(v.begin())', 'v').map((m) => m.value)).toEqual([2, 3, 7]);
		expect(fields('scores["b"]', 'scores').at(-1)).toEqual({ name: '["b"]', value: 0 });
		expect(at('scores["b"] = 42')?.elementChanges).toEqual(['scores["b"] 0 → 42']);
		expect(at('scores.erase("b")')?.elementChanges).toEqual(['scores["b"] 42 → ∅']);
		expect(at("s[0] = 'b'")?.elementChanges).toEqual(["s[0] 'c' → 'b'"]);
		expect(at('s += "!"')?.locals.s).toContain('"bat!"');
		expect(fields('s.pop_back()', 's').at(-1)?.value).toBe("'t'");
		expect(at('grid[1]')?.value).toBe('[3, 4]');
		expect(at('grid[1][0] = 99')?.elementChanges).toEqual(['grid[1][0] 3 → 99']);
		expect(at('groups["g"].push_back(8)')?.elementChanges).toEqual(['groups["g"][0] ∅ → 8']);
		expect(fields('many[index++] = 5', 'many').at(-1)).toEqual({ name: '…', value: '+36' });
		expect(events.filter((e) => e.operator === 'post++' && e.locals.index === 1)).toHaveLength(
			1
		);
		const last = events.at(-1)!.frames[0];
		expect(last.members?.bits[1].value).toBe('true');
		expect(last.locals.utf).toContain('(size=3) "한"');
		expect(last.members?.labels[1].value).toBe('"changed"');
		expect(last.members?.ids[1].value).toBe('9007199254740993');
	},
	120000
);
