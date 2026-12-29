import { Worker } from 'node:worker_threads';
import {
	createOperatorWorkerObserver,
	observeLinkedWrites,
	writeJournal
} from '../src/debug/operator-writes.js';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { expect, it } from 'vitest';
import { getJspi } from '../src/jspi.js';
import Runtime from '../src/artifact-runtime.js';
import { executeBrowserClangArtifact } from '../src/browser-execution.js';
import { createOperatorTrace } from '../src/debug/operator-trace.js';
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
		pages: recorded.pages,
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
	'records STL snapshots and key-based edits without re-evaluating indices',
	async () => {
		const { events, stdout, at, pages } = await compareWithOriginal(`#include <vector>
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
		const many = fields('many[index++] = 5', 'many');
		expect(many).toHaveLength(1);
		expect(pages.read(many[0].page!, 99, 1)).toEqual([{ name: '[99]', value: 7 }]);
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
it.skipIf(!available)(
	'pages late edits, deep values and additional standard containers',
	async () => {
		const { events, stdout, at, pages } = await compareWithOriginal(`#include <array>
#include <vector>
#include <deque>
#include <list>
#include <forward_list>
#include <set>
#include <unordered_set>
#include <unordered_map>
#include <iostream>
#include <string>
using namespace std;
using Deep = std::array<std::array<std::array<std::array<std::array<std::array<std::array<std::array<std::array<int,1>,1>,1>,1>,1>,1>,1>,1>,1>;
int main(){
    vector<int> big(1205,7);
    big[1103]=42;
    big[1103]++;
    big.push_back(8);
    deque<int> q{2,3}; q.push_front(1); q.pop_back();
    list<int> l{9,5}; l.sort(); l.push_front(4);
    forward_list<int> f{2,3}; f.push_front(1); f.reverse();
    set<int> ids{3,7}; ids.insert(2); ids.erase(7);
    multiset<int> dup{3,3}; dup.insert(1);
    unordered_set<int> tags{8}; tags.insert(9);
    unordered_map<string,int> lookup; lookup["score"]=17;
    array<int,3> small{}; small.fill(9);
    string words(180,'a'); words[134]='b';
    vector<vector<int>> matrix(75,vector<int>(115,3)); matrix[71][108]=6;
    Deep deep{}; deep[0][0][0][0][0][0][0][0][0]=123;
    cout<<big[1103]<<' '<<lookup.at("score")<<' '<<words[134]<<' '<<deep[0][0][0][0][0][0][0][0][0];
}
`);
		expect(stdout).toBe('43 17 b 123');
		const ref = (expr: string) => at(expr)!.frames[0].members!.big[0].page!;
		const first = ref('big(1205,7)'),
			edited = ref('big[1103]=42'),
			last = ref('big.push_back(8)');
		expect(at('big[1103]=42')!.frames[0].members!.big).toHaveLength(1);
		expect(pages.read(edited, 1103, 1)).toEqual([{ name: '[1103]', value: 42 }]);
		expect(pages.read(first, 1103, 1)[0].value).toBe(7);
		expect(pages.read(last, 1103, 1)[0].value).toBe(43);
		expect(pages.read(last, 1205, 50)).toEqual([{ name: '[1205]', value: 8 }]);
		expect(pages.blockAt(first, 0)).toBe(pages.blockAt(edited, 0));
		expect(pages.blockAt(first, 22)).not.toBe(pages.blockAt(edited, 22));
		expect(events.flatMap((e) => e.elementChanges ?? [])).toEqual(
			expect.arrayContaining([
				'big[1103] 42 → 43',
				'q[0] 2 → 1',
				'l[0] 9 → 5',
				'f[0] 1 → 3',
				'ids[7] 7 → ∅',
				'dup[2] ∅ → 3',
				'tags[9] ∅ → 9',
				'lookup["score"] 0 → 17',
				'matrix[71][108] 3 → 6',
				'small[2] 0 → 9',
				"words[134] 'a' → 'b'",
				'deep[0][0][0][0][0][0][0][0][0] 0 → 123'
			])
		);
		const members = events.at(-1)!.frames[0].members!;
		const row = pages.read(members.matrix[0].page!, 71, 1)[0];
		expect(pages.read(row.children![0].page!, 108, 1)[0]).toEqual({ name: '[108]', value: 6 });
		let child = members.deep[1];
		for (let i = 1; i < 9; i++) child = pages.read(child.children![0].page!, 0, 1)[0];
		expect(child.value).toBe(123);
	},
	120000
);
// Check work done inside the recorder, independent of compiler and machine speed.
it.skipIf(!available)(
	'records indexed writes and suffixes without revisiting large unchanged ranges',
	async () => {
		const { stdout, at, events, pages } = await compareWithOriginal(`#include <iostream>
#include <vector>
using namespace std;
int main() {
    vector<int> v(100000,7);
    int i=99899;
    for(int j=0;j<100;j++) v[i++] += 2;
    v[99999]=v.at(99899);
    v[99999]++;
    v.push_back(42);
    v.pop_back();
    cout<<i<<' '<<v.size()<<' '<<v[99999];
}`);
		expect(stdout).toBe('99999 100000 10');
		expect(pages.stats).toMatchObject({ walks: 1, visited: 100000, transmitted: 103 });
		expect(pages.stats.edits).toBeGreaterThan(200);
		const ref = (expr: string) => at(expr)!.frames[0].members!.v[0].page!;
		const base = ref('v(100000,7)'),
			end = ref('v.pop_back()');
		expect(pages.blockAt(base, 1700)).toBe(pages.blockAt(end, 1700));
		expect(pages.read(end, 99998, 3).map((m) => m.value)).toEqual([9, 10]);
		expect(pages.read(base, 99998, 3).map((m) => m.value)).toEqual([7, 7]);
		expect(pages.read(ref('v.push_back(42)'), 100000, 1)[0].value).toBe(42);
		expect(events.filter((e) => e.operator === '+=').length).toBe(100);
	},
	120000
);
it.skipIf(!available)(
	'patches ordered appends, mapped values, nested paths and suffixes across a tree boundary',
	async () => {
		const { stdout, events, pages } = await compareWithOriginal(`#include <iostream>
#include <map>
#include <set>
#include <string>
#include <vector>
#include <list>
#include <deque>

using namespace std;
int main(){
    map<int,int> m; set<int> s;
    for(int i=0;i<70;i++) {m[i]=i; s.insert(i);}
    m.at(64)++; m.insert_or_assign(68,88);
    map<string,vector<int>> nested;
    nested["q"].push_back(4);
    nested["q"][0]+=5;
    list<int> l{1,2}; l.push_back(10); l.back()++; l.pop_back();
    string w(160,'c'); w[0]='a'; w[100]='x'; w+="hello"; w.resize(42); w.resize(102,'y');
    deque<int> d{3,4}; d[1]++; d.emplace_back(9);
    vector<int> v(1600,1); v.push_back(23); v.pop_back(); v.resize(1555); v.resize(1604,3); v[1601]+=4;
    cout<<m[64]<<' '<<s.size()<<' '<<nested.at("q")[0]<<' '<<w[0]<<' '<<w[100]<<' '<<d.back()<<' '<<v[1601];
}`);
		expect(stdout).toBe('65 70 9 a y 9 7');
		expect(pages.stats).toMatchObject({ walks: 7, visited: 1765 });
		const changes = events.flatMap((e) => e.elementChanges ?? []);
		expect(changes).toEqual(
			expect.arrayContaining([
				'nested["q"][0] 4 → 9',
				'm[64] 64 → 65',
				'm[68] 68 → 88',
				's[69] ∅ → 69',
				'v[1601] 3 → 7',
				"w[100] 'c' → 'x'"
			])
		);
		const members = events.at(-1)!.frames[0].members!;
		expect(pages.read(members.w[0].page!, 100, 1)[0].value).toBe("'y'");
		expect(pages.read(members.m[0].page!, 64, 1)[0]).toEqual({ name: '[64]', value: 65 });
	},
	120000
);
it.skipIf(!available)(
	'tracks alias writes, sorting, erasure and ordered insertion without rescanning',
	async () => {
		const { stdout, at, pages } = await compareWithOriginal(`#include <algorithm>
#include <map>
#include <vector>
#include <iostream>
int main(){
    std::vector<int> data(103,4);
    int& alias=data[51];
    alias=15;
    data.push_back(9);
    std::vector<int> v(104,1);
    v[0]=8;
    v[102]=3;
    std::sort(v.begin(),v.end());
    v.back()--;
    v.clear();
    v.push_back(11);
    std::map<int,int> m{{1,4},{7,8}};
    m[3]=5;
    m[7]++;
    m.erase(1);
    m.at(3)+=2;
    std::cout<<data[51]<<' '<<v.front()<<' '<<m[3]<<' '<<m[7];
}`);
		expect(stdout).toBe('15 11 7 9');
		expect(pages.stats.walks).toBe(3);
		expect(at('alias=15')!.elementChanges).toEqual(['data[51] 4 → 15']);
		const item = (expr: string, name: string, index: number) =>
			pages.read(at(expr)!.frames[0].members![name][0].page!, index, 1)[0].value;
		expect(item('data.push_back(9)', 'data', 51)).toBe(15);
		expect(item('std::sort(v.begin(),v.end())', 'v', 103)).toBe(8);
		expect(item('v.back()--', 'v', 103)).toBe(7);
		expect(at('v.clear()')!.frames[0].members!.v).toEqual([{ name: 'size', value: 0 }]);
		expect(at('m[7]++')!.elementChanges).toEqual(['m[7] 8 → 9']);
		expect(at('m.at(3)+=2')!.elementChanges).toEqual(['m[3] 5 → 7']);
	},
	120000
);
it.skipIf(!available)(
	'replays shared slices, dirty stores and hash link changes without another walk',
	async () => {
		const { pages, events, at, stdout } = await compareWithOriginal(`#include <vector>
#include <algorithm>
#include <forward_list>
#include <unordered_map>
#include <iostream>
int main(){
    std::vector<int> v(2049,1);
    int *p=v.data()+1001;
    *p=12;
    p[1]++;
    v.insert(v.begin()+49,3,7);
    v.erase(v.begin()+10,v.begin()+12);
    std::stable_sort(v.begin(),v.end());
    std::forward_list<int> l{5,1,3};
    l.insert_after(l.begin(),4);
    l.erase_after(l.begin());
    l.sort();
    std::unordered_map<int,int> h;
    h.reserve(211);
    for(int i=0;i<64;i++) h[i*97+i%3]=i;
    h.rehash(97);
    for(auto& entry:h) std::cout<<entry.second<<',';
    std::cout<<'|';
    h.erase(98);
    h.reserve(997);
    int& mapped=h.at(196);
    mapped+=123;
    for(auto& entry:h) std::cout<<entry.second<<',';
}`);
		expect(pages.stats.walks).toBe(3);
		expect(pages.stats.visited).toBe(2052);
		expect(pages.stats.stores).toBe(10);
		const ref = (expr: string, key = 'v') => at(expr)!.frames[0].members![key][0].page!;
		expect(at('*p=12')!.elementChanges).toEqual(['v[1001] 1 → 12']);
		expect(at('p[1]++')!.elementChanges).toEqual(['v[1002] 1 → 2']);
		const before = ref('p[1]++'),
			insert = ref('v.insert(v.begin()+49,3,7)'),
			erase = ref('v.erase(v.begin()+10,v.begin()+12)');
		expect(pages.read(insert, 48, 5).map((r) => r.value)).toEqual([1, 7, 7, 7, 1]);
		expect(pages.read(erase, 1002, 2).map((r) => r.value)).toEqual([12, 2]);
		expect(pages.read(before, 1001, 2).map((r) => r.value)).toEqual([12, 2]);
		expect(pages.locate(pages.versions[before].root, 1800)).toEqual(
			pages.locate(pages.versions[erase].root, 1801)
		);
		expect(
			pages.read(ref('std::stable_sort(v.begin(),v.end())'), 2044, 6).map((r) => r.value)
		).toEqual([1, 2, 7, 7, 7, 12]);
		expect(
			at('l.sort()')!
				.frames[0].members!.l.slice(1)
				.map((r) => r.value)
		).toEqual([1, 3, 5]);
		const iteration = (page: number) =>
			pages
				.read(page, 0, 64)
				.map((r) => r.value + ',')
				.join('');
		const last = events.at(-1)!.frames[0].members!.h[0].page!;
		expect(iteration(ref('h.rehash(97)', 'h')) + '|' + iteration(last)).toBe(stdout);
		expect(at('mapped+=123')!.elementChanges).toEqual(['h[196] 2 → 125']);
	},
	180000
);
it.skipIf(!available)(
	'patches nested structural edits and external output arguments without rescanning',
	async () => {
		const { pages, at, stdout } = await compareWithOriginal(`#include <vector>
#include <utility>
#include <cstring>
#include <cstdio>
#include <map>
#include <unordered_map>
#include <algorithm>
#include <iostream>
int main(){
    std::vector<std::vector<int>> grid(24,std::vector<int>(101,3));
    grid[17].insert(grid[17].begin()+49,2,6);
    grid[17].erase(grid[17].begin()+9);
    std::sort(grid[17].begin(),grid[17].end());
    grid[17].resize(105,9);
    int row=17;
    grid[row++].push_back(42);
    std::map<int,std::vector<int>> m;
    m[5].push_back(4);
    m[5].insert(m[5].begin(),12);
    std::vector<std::unordered_map<int,int>> u(20);
    u[10][20]=3;
    u[10][21]=4;
    u[10].rehash(97);
    auto& borrowed=grid[17];
    borrowed.erase(borrowed.begin()+1);
    std::vector<int> v(4097,7);
    int i=1400;
    int* p=v.data()+2200;
    std::memset(v.data()+i++,0,3*sizeof(int));
    std::fill_n(v.data()+1401,2,0);
    std::sscanf("51","%d",p);
    int& r=v[38];
    int old=std::exchange(r,66);
    std::swap(v[2200],v[38]);
    std::memmove(grid[12].data()+48,v.data()+1399,5*sizeof(int));
    std::exchange(u[10].at(21),31);
    std::cout<<i<<' '<<v[1400]<<' '<<v[2200]<<' '<<v[38]<<' '<<old<<' '<<grid[12][49]<<' ';
    std::cout<<grid[17][100]<<" "<<grid[17].size()<<" "<<row<<" "<<m[5][0]<<" "<<u[10][21];
}`);
		expect(stdout).toBe('1401 0 66 51 7 0 6 105 18 12 31');
		expect(pages.stats).toMatchObject({
			walks: 4,
			visited: 6565,
			splices: 5,
			probed: 15,
			stores: 16
		});
		const row = (expr: string, i = 17) => {
			const page = at(expr)!.frames[0].members!.grid[0].page!;
			return pages.read(page, i, 1)[0].children![0].page!;
		};
		const insert = row('grid[17].insert(grid[17].begin()+49,2,6)');
		const sorted = row('std::sort(grid[17].begin(),grid[17].end())');
		expect(pages.read(insert, 48, 4).map((m) => m.value)).toEqual([3, 6, 6, 3]);
		expect(pages.read(sorted, 99, 3).map((m) => m.value)).toEqual([3, 6, 6]);
		expect(pages.read(row('borrowed.erase(borrowed.begin()+1)'), 104, 2)).toEqual([
			{ name: '[104]', value: 42 }
		]);
		const moved = 'std::memmove(grid[12].data()+48,v.data()+1399,5*sizeof(int))';
		expect(pages.read(row(moved, 12), 48, 5).map((m) => m.value)).toEqual([7, 0, 0, 0, 7]);
		expect(row(moved)).toBe(row('borrowed.erase(borrowed.begin()+1)'));
		expect(at('std::fill_n(v.data()+1401,2,0)')!.elementChanges).toBeUndefined();
		expect(at('std::sscanf("51","%d",p)')!.elementChanges).toEqual(['v[2200] 7 → 51']);
		expect(at('std::exchange(r,66)')!.elementChanges).toEqual(['v[38] 7 → 66']);
		expect(at('std::swap(v[2200],v[38])')!.elementChanges).toEqual([
			'v[38] 66 → 51',
			'v[2200] 51 → 66'
		]);
		expect(at('std::exchange(u[10].at(21),31)')!.elementChanges).toEqual(['u[10][21] 4 → 31']);
	},
	180000
);
it.skipIf(!available)(
	'observes offset and retained writes from a separately linked translation unit',
	async () => {
		const code = `#include <vector>
#include <cstdio>
#include "writes.h"
int main(){
    std::vector<int> v(100000,7);
    retain(v.data()+33);
    later();
    noop();
    std::printf("%d %d %d %d",v[8],v[98810],v[45133],v[90987]);
}`;
		const workspaceFiles = [
			{ path: 'writes.h', content: 'void retain(int*); void later(); void noop();' },
			{
				path: 'writes.cpp',
				content: `#include <cstring>
#include "writes.h"
static int* saved;
void retain(int* p){
    saved=p;
    p[98777]=41;
    p[-25]=17;
    p[100]=42;
    p[100]=7;
}
void later(){
    saved[45100]+=5;
    saved[98777]=53;
    std::memset(saved+90954,0,sizeof(int)*3);
}
void noop(){ saved[45100]=12; }`
			}
		];
		const manifest = JSON.parse(
			await readFile(new URL('runtime-manifest.v1.json', base), 'utf8')
		);
		const { pages, events, stdout, exitCode } = await recordClangOperators(
			{ runtimeBaseUrl, manifest, fetchImpl },
			{ code, language: 'CPP', activePath: 'lesson.cpp', workspaceFiles }
		);
		expect(exitCode).toBe(0);
		expect(stdout).toBe('17 53 12 0');
		const at = (expr: string) => events.find((e) => code.slice(e.start, e.end) === expr)!;
		const ref = (expr: string) => at(expr).frames[0].members!.v[0].page!;
		const initial = ref('v(100000,7)'),
			first = ref('retain(v.data()+33)'),
			last = ref('later()');
		expect([initial, first, last].map((id) => pages.read(id, 98810, 1)[0].value)).toEqual([
			7, 41, 53
		]);
		expect(pages.read(first, 8, 1)[0].value).toBe(17);
		expect(pages.read(last, 45133, 1)[0].value).toBe(12);
		expect(pages.read(last, 90987, 3).map((x) => x.value)).toEqual([0, 0, 0]);
		expect(at('later()').elementChanges).toContain('v[98810] 41 → 53');
		expect(at('noop()').elementChanges).toBeUndefined();
		expect(ref('noop()')).toBe(last);
		expect(pages.blockAt(initial, 700)).toBe(pages.blockAt(last, 700));
		expect(pages.stats).toMatchObject({ walks: 1, visited: 100000, transmitted: 7 });
		expect(pages.stats.candidates).toBeLessThan(20);
	},
	180000
);

it.skipIf(!available || !getJspi())(
	'keeps small, stack and custom buffers live through a delayed host write',
	async () => {
		const code = `#include <array>
#include <vector>
#include <cstdio>
#include "pool.h"
#include <unistd.h>
int main(){
    std::vector<int> tiny(23,2);
    std::array<int,20000> stack{};
    std::vector<int,Pool<int>> custom(25000,3);
    launch(tiny.data()+1,stack.data()+2,custom.data()+3);
    int checkpoint=9;
    finish();
    read(0,tiny.data()+5,16);
    checkpoint++;
    std::printf("%d %d %d %d",tiny[17],stack[17777],custom[22999],checkpoint);
}`;
		const workspaceFiles = [
			{
				path: 'pool.h',
				content: `#include <cstdlib>
template<class T> struct Pool {
    using value_type=T;
    T* allocate(size_t n){return static_cast<T*>(std::malloc(n*sizeof(T)));}
    void deallocate(T* p,size_t){std::free(p);}
};
void launch(int*,int*,int*);
void finish();`
			},
			{
				path: 'pool.cpp',
				content: `static int *a,*b,*c;
extern "C" __attribute__((import_module("host"),import_name("queue"))) void queue(int*);
extern "C" __attribute__((import_module("host"),import_name("wait"))) void wait_for_host();
void launch(int* x,int* y,int* z){
  a=x;b=y;c=z;
  a[16]=10;
  b[17775]=11;
  c[22996]=12;
  queue(z+22996);
}
void finish(){wait_for_host();a[16]+=10;b[17775]+=10;}`
			}
		];
		const manifest = JSON.parse(
			await readFile(new URL('runtime-manifest.v1.json', base), 'utf8')
		);
		let complete: Promise<void> | undefined;
		let stale: (() => void) | undefined;
		const jspi = getJspi()!;
		const { pages, events, stdout, exitCode } = await recordClangOperators(
			{ runtimeBaseUrl, manifest, fetchImpl },
			{
				code,
				language: 'CPP',
				workspaceFiles,
				stdin: async () => new Uint8Array([77, 0, 0, 0]),
				hostImports(write) {
					return {
						host: {
							queue(address: number) {
								const store = () => write(address, new Uint8Array([22, 0, 0, 0]));
								stale = store;
								complete = new Promise<void>((resolve) =>
									setTimeout(resolve, 3)
								).then(store);
							},
							wait: new jspi.Suspending(async () => {
								await complete;
								return 0;
							})
						}
					};
				}
			}
		);
		expect(exitCode).toBe(0);
		expect(stdout).toBe('20 21 22 10');
		expect(stale).toThrow(/live operator buffer/);
		const at = (expr: string) => events.find((e) => code.slice(e.start, e.end) === expr)!;
		for (const [name, index, value] of [
			['tiny', 17, 10],
			['stack', 17777, 11],
			['custom', 22999, 12]
		] as const) {
			const read = (expr: string) =>
				pages.read(at(expr).frames[0].members![name][0].page!, index, 1)[0].value;
			expect(read('finish()')).toBe(value + 10);
			expect(read('launch(tiny.data()+1,stack.data()+2,custom.data()+3)')).toBe(value);
		}
		expect(at('read(0,tiny.data()+5,16)').elementChanges).toEqual(['tiny[5] 2 → 77']);
		expect(pages.stats).toMatchObject({
			walks: 3,
			visited: 45023,
			transmitted: 7,
			candidates: 7,
			probed: 0
		});
	},
	180000
);

it.skipIf(!available)(
	'separates passive changes, read recovery and ordered stores by different writers',
	async () => {
		const code = `#include <vector>
#include <cstdio>
#include "external.h"
int main(){
    std::vector<int> v(100000,7);
    edit(v.data());
    int hidden=peek(v.data()+88141);
    std::printf("%d",hidden);
}`;
		const manifest = JSON.parse(
			await readFile(new URL('runtime-manifest.v1.json', base), 'utf8')
		);
		const { events, pages, stdout } = await recordClangOperators(
			{ runtimeBaseUrl, manifest, fetchImpl },
			{
				code,
				language: 'CPP',
				workspaceFiles: [
					{ path: 'external.h', content: 'void edit(int*); int peek(int*);' },
					{
						path: 'external.cpp',
						content: `extern "C" __attribute__((import_module("test"),import_name("touch"))) void touch(int*);
void edit(int* p){ p[21]=8; touch(p); }
int peek(int *p){return *p;}`
					}
				],
				hostImports(write, { rawView: view, changed, writer }) {
					return {
						test: {
							touch(base: number) {
								const other = writer();
								other(base + 21 * 4, Uint8Array.of(8, 0, 0, 0));
								other(base + 21 * 4, Uint8Array.of(7, 0, 0, 0));
								write(base + 21 * 4, Uint8Array.of(33, 0, 0, 0));
								view(base + 300 * 4, 1)[0] = 44;
								changed(base + 300 * 4, 1);
								// No notification or guest load in this window.
								const window = view(base + 601 * 4, 1);
								window[0] = 56;
								// An alias outside the exposed window still needs a guest load.
								new Uint8Array(window.buffer)[base + 88141 * 4] = 77;
							}
						}
					};
				}
			}
		);
		expect(stdout).toBe('77');
		const edit = events.find((e) => code.slice(e.start, e.end) === 'edit(v.data())')!;
		expect(edit.multiWriter).toBe(1);
		expect(edit.elementChanges).toEqual(['v[21] 7 → 33', 'v[300] 7 → 44', 'v[601] 7 → 56']);
		expect(edit.discovered).toBe(1);
		expect(edit.writes?.map((w) => [w.order, w.writer, w.target, w.value, w.exact])).toEqual([
			[1, 1, 'v[21]', 8, true],
			[2, 3, 'v[21]', 8, true],
			[3, 3, 'v[21]', 7, true],
			[4, 2, 'v[21]', 33, true],
			[5, 2, 'v[300]', 44, false]
		]);
		expect(pages.read(edit.frames[0].members!.v[0].page!, 88141, 1)[0].value).toBe(7);
		const read = events.find((e) => e.recovered)!;
		expect(read.elementChanges).toEqual(['v[88141] 7 → 77']);
		expect(pages.stats).toMatchObject({
			walks: 1,
			visited: 100000,
			candidates: 2,
			verified: 1,
			recovered: 1,
			discovered: 1,
			checked: 1,
			writes: 5,
			transmitted: 4
		});
	},
	180000
);
it('freezes atomic observations before competing worker stores and checks the next load', async () => {
	const wabt = await (await import('wabt')).default();
	const module = wabt.parseWat(
		'concurrent.wat',
		`(module
        (import "wasm_idle_step" "writes" (func (param i32 i32 i32) (result i32)))
        (memory (export "memory") 2 2 shared)
        (func (export "store") (param i32) i32.const 4096 local.get 0 i32.atomic.store offset=4)
        (func (export "read") (result i32) i32.const 4096 i32.atomic.load offset=4)
        (func (export "wide") (param i64) i32.const 4104 local.get 0 i64.atomic.store)
        (func (export "cas") (param i32 i32) (result i32)
          i32.const 4100 local.get 0 local.get 1 i32.atomic.rmw.cmpxchg)
        (func (export "add") (result i32) i32.const 4096 i32.const 1 i32.atomic.rmw.add offset=4)
    )`,
		{ threads: true }
	);
	const bytes = Uint8Array.from(module.toBinary({}).buffer);
	module.destroy();
	const artifact = await observeLinkedWrites({
		bytes,
		target: 'wasm32-wasi',
		format: 'wasi-core-wasm'
	});
	const instance: { current: WebAssembly.Instance | null } = { current: null };
	const log = writeJournal(instance);
	const compiled = await WebAssembly.compile(Uint8Array.from(new Uint8Array(artifact.bytes)));
	instance.current = await WebAssembly.instantiate(compiled, {
		wasm_idle_step: { writes: log.writes }
	});
	const api = instance.current.exports;
	const buffer = (api.memory as WebAssembly.Memory).buffer;
	log.writes(20, 4096, 80000);
	log.host.rawView(4100, 4);
	(api.store as (n?: number) => number)(19);
	log.writes(3, 0, 0);
	// No host hook or journal is installed in this other JS isolate.
	const worker = new Worker(
		`
        const {workerData}=require('node:worker_threads');
        Atomics.store(new Int32Array(workerData),1025,91);
    `,
		{ eval: true, workerData: buffer }
	);
	expect(
		await new Promise<number>((resolve, reject) => {
			worker.once('exit', resolve);
			worker.once('error', reject);
		})
	).toBe(0);
	const result = (flag: number) => {
		expect(log.writes(4, 0, 0)).toBe(4100);
		expect(log.writes(5, 16, 0)).toBe(flag);
		expect(log.writes(4, 0, 0)).toBe(0);
		return new DataView(buffer).getUint32(16, true);
	};
	expect(result(0)).toBe(19);
	expect(log.writes(7, 32, 0)).toBe(4100);
	expect(new DataView(buffer).getBigUint64(32, true)).toBe(19n);
	expect(new DataView(buffer).getBigUint64(40, true)).toBe(7n);
	log.writes(3, 0, 0);
	expect(result(4)).toBe(91);
	expect(log.writes(7, 32, 0)).toBe(0);
	expect((api.read as (n?: number) => number)()).toBe(91);
	log.writes(3, 0, 0);
	expect(result(1)).toBe(91);
	expect((api.add as (n?: number) => number)()).toBe(91);
	log.writes(3, 0, 0);
	expect(result(0)).toBe(92);
	expect(log.writes(7, 32, 0)).toBe(4100);
	expect(new DataView(buffer).getBigUint64(32, true)).toBe(92n);
	expect(new DataView(buffer).getBigUint64(40, true)).toBe(7n);
	const cas = api.cas as (a: number, b: number) => number;
	expect(cas(91, 13)).toBe(92);
	log.writes(3, 0, 0);
	expect(log.writes(7, 32, 0)).toBe(0);
	expect(cas(92, 13)).toBe(92);
	log.writes(3, 0, 0);
	expect(result(0)).toBe(13);
	log.writes(20, 4096, 8);
	log.writes(24, 4104, 8);
	(api.wide as (n: bigint) => void)(0xdeadbeef10302040n);
	log.writes(3, 0, 0);
	expect(log.writes(7, 32, 0)).toBe(4104);
	expect(new DataView(buffer).getBigUint64(32, true)).toBe(0xdeadbeef10302040n);
	expect(new DataView(buffer).getBigUint64(40, true)).toBe(7n);
	log.writes(24, 4104, 0);
	(api.store as (n?: number) => number)(9);
	log.writes(20, 4096, 0);
	log.writes(20, 4096, 80000);
	log.writes(3, 0, 0);
	expect(log.writes(4, 0, 0)).toBe(0);
	log.close();
}, 30000);

it('records actual exchange order across two Wasm workers in a large range', async () => {
	const wabt = await (await import('wabt')).default();
	const parsed = wabt.parseWat(
		'worker.wat',
		`(module
        (import "wasm_idle_step" "writes" (func (param i32 i32 i32) (result i32)))
        (import "env" "memory" (memory 2 2 shared))
        (export "memory" (memory 0))
        (func (export "store") (param i32) (result i32)
            i32.const 80000 local.get 0 i32.atomic.rmw.xchg)
        (func (export "compare") (result i32)
            i32.const 80000 i32.const -1 i32.const 0 i32.atomic.rmw.cmpxchg)
        (func (export "bad") i32.const 80001 i32.const 9 i32.atomic.store))`,
		{ threads: true }
	);
	const artifact = await observeLinkedWrites({
		bytes: Uint8Array.from(parsed.toBinary({}).buffer),
		target: 'wasm32-wasi',
		format: 'wasi-core-wasm'
	});
	parsed.destroy();
	const module = await WebAssembly.compile(Uint8Array.from(new Uint8Array(artifact.bytes)));
	const memory = new WebAssembly.Memory({ initial: 2, maximum: 2, shared: true });
	const instance: { current: WebAssembly.Instance | null } = { current: null };
	const log = writeJournal(instance);
	instance.current = await WebAssembly.instantiate(module, {
		env: { memory },
		wasm_idle_step: { writes: log.writes }
	});
	log.writes(20, 4096, 80000);
	const ports = [log.host.worker(4096, 80000), log.host.worker(4096, 80000)];
	const previous = new Int32Array(new SharedArrayBuffer(4 * 2080));
	const sourceURL = new URL('../src/debug/operator-writes.ts', import.meta.url).href;
	const barrier = new Int32Array(new SharedArrayBuffer(12));
	const jobs = ports.map((port, i) => {
		const worker = new Worker(
			`
            const {workerData:{port,memory,module,base,barrier,previous,sourceURL}}=require('node:worker_threads');
            import(sourceURL).then(({createOperatorWorkerObserver})=>{
            const notify=createOperatorWorkerObserver(port);
            // Force the first post hook to arrive after the second one.
            // A recorder that holds a lock over the guest operation deadlocks here.
            function writes(op,p,n){
                if(op===36 && n===1000){
                    Atomics.store(barrier,1,1); Atomics.notify(barrier,1);
                    if(Atomics.wait(barrier,2,0,5000)==='timed-out')throw Error('Serialized stores');
                }
                return notify(op,p,n);
            }
            const api=new WebAssembly.Instance(module,{env:{memory},wasm_idle_step:{writes}}).exports;
            api.__wi_watching.value=1;
            if(Atomics.add(barrier,0,1)===0)Atomics.wait(barrier,0,1,5000);
            else Atomics.notify(barrier,0);
            try {api.bad();throw Error('Missing unaligned trap');}catch(e){if(!(e instanceof WebAssembly.RuntimeError))throw e;}
            api.compare();
            if(base===2000 && Atomics.wait(barrier,1,0,5000)==='timed-out')throw Error('First store missing');
            previous[base]=api.store(base);
            if(base===2000){Atomics.store(barrier,2,1);Atomics.notify(barrier,2);}
            for(let j=1;j<80;++j)previous[base+j]=api.store(base+j);
            });
        `,
			{
				eval: true,
				workerData: {
					module,
					memory,
					port,
					base: 1000 * (i + 1),
					barrier,
					previous,
					sourceURL
				}
			}
		);
		return new Promise((resolve, reject) => {
			worker.once('error', reject);
			worker.once('exit', resolve);
		});
	});
	expect(await Promise.all(jobs)).toEqual([0, 0]);
	expect(previous[2000]).toBe(1000);
	log.writes(3, 0, 0);
	const data = new DataView(memory.buffer);
	const observed = ports.map(() => [] as number[]);
	let last = 0;
	for (let k = 0; k < 160; ++k) {
		expect(log.writes(7, 16, 0)).toBe(80000);
		const value = data.getUint32(16, true);
		expect(previous[value]).toBe(last);
		last = value;
		const source = data.getUint32(24, true);
		expect(source % 4).toBe(3);
		observed[ports.findIndex((p) => p.writer === Math.floor(source / 4))].push(
			data.getUint32(16, true)
		);
	}
	expect(log.writes(7, 16, 0)).toBe(0);
	for (const [i, values] of observed.entries())
		expect(values).toEqual(Array.from({ length: 80 }, (_, j) => 1000 * (i + 1) + j));
	expect(log.writes(4, 0, 0)).toBe(80000);
	expect(log.writes(5, 16, 0)).toBe(2);
	expect(data.getUint32(16, true)).toBe(last);
	expect(data.getUint32(80000, true)).toBe(last);
	expect(log.writes(4, 0, 0)).toBe(0);
	log.writes(20, 4096, 0);
	expect(ports.every((port) => !Atomics.load(port.live, 0))).toBe(true);
	log.close();
}, 30000);

it('journals indexed writes, restorations and subview mutators immediately at arbitrary offsets', () => {
	const memory = new WebAssembly.Memory({ initial: 4 });
	const gate = new WebAssembly.Global({ value: 'i32', mutable: true }, 0);
	const log = writeJournal({
		current: { exports: { memory, __wi_watching: gate } } as WebAssembly.Instance
	});
	log.writes(17, 4096, 200000);
	const view = log.host.view(4096, 200000),
		data = new DataView(memory.buffer);
	const i = 148003;
	view[i] = 52;
	view[i] = 0;
	const sub = view.subarray(i, i + 5);
	sub.set([10, 20], 1);
	sub.fill(30, -2, -1).copyWithin(4, 2, 3);
	Object.defineProperty(sub, '0', { value: 7 });
	log.writes(3, 0, 0);
	const received = [];
	for (let p = log.writes(7, 16, 0); p; p = log.writes(7, 16, 0))
		received.push([p - 4096 - i, data.getUint8(16)]);
	expect(received).toEqual([
		[0, 52],
		[0, 0],
		[1, 10],
		[2, 20],
		[3, 30],
		[4, 20],
		[0, 7]
	]);
	expect([...sub]).toEqual([7, 10, 20, 30, 20]);
	log.writes(17, 4096, 0);
	log.writes(17, 4096, 200000);
	expect(() => {
		sub[0] = 9;
	}).toThrow(/Retired/);
	expect(() => sub.set([8])).toThrow(/Retired/);
	log.close();
});
it('tracks existing typed arrays and DataViews across disjoint watched ranges without a baseline', () => {
	const memory = new WebAssembly.Memory({ initial: 5 });
	const gate = new WebAssembly.Global({ value: 'i32', mutable: true }, 0);
	const log = writeJournal({
		current: { exports: { memory, __wi_watching: gate } } as WebAssembly.Instance
	});
	const words = log.host.track(new Int32Array(memory.buffer));
	const data = log.host.track(new DataView(memory.buffer, 128));
	const big = log.host.track(new BigUint64Array(memory.buffer, 240000, 2));
	expect(() => log.host.track(new Int32Array(8))).toThrow(/Wasm memory/);
	log.writes(20, 8192, 180000);
	log.writes(24, 240000, 16);
	words[4] = 22;
	words[42000] = 19;
	words.subarray(42000, 42001).forEach((v, i, a) => {
		a[i] = v + 4;
	});
	data.setInt32(168000 - 128, 0, true);
	big.set([9007199254740993n], 1);
	data.setBigUint64(240008 - 128, 0n, true);
	expect(() => data.setUint32(-1, 10)).toThrow(RangeError);
	log.writes(3, 0, 0);
	const out = new DataView(memory.buffer);
	const received = [];
	for (let p = log.writes(7, 16, 0); p; p = log.writes(7, 16, 0))
		received.push([p, out.getBigUint64(16, true)]);
	expect(received).toEqual([
		[168000, 19n],
		[168000, 23n],
		[168000, 0n],
		[240008, 9007199254740993n],
		[240008, 0n]
	]);
	log.close();
	expect(() => {
		words[42000] = 4;
	}).toThrow(/Retired/);
});
it('uses the surviving word to order two plain Wasm stores whose callbacks arrive backwards', async () => {
	const wabt = await (await import('wabt')).default();
	const parsed = wabt.parseWat(
		'plain.wat',
		`(module
		(import "wasm_idle_step" "writes" (func (param i32 i32 i32) (result i32)))
		(import "env" "memory" (memory 2 2 shared))
		(export "memory" (memory 0))
		(func (export "store") (param i32) i32.const 80000 local.get 0 i32.store))`,
		{ threads: true }
	);
	const artifact = await observeLinkedWrites({
		bytes: Uint8Array.from(parsed.toBinary({}).buffer),
		target: 'wasm32-wasi',
		format: 'wasi-core-wasm'
	});
	parsed.destroy();
	const module = await WebAssembly.compile(Uint8Array.from(new Uint8Array(artifact.bytes)));
	const memory = new WebAssembly.Memory({ initial: 2, maximum: 2, shared: true });
	const instance: { current: WebAssembly.Instance | null } = { current: null };
	const log = writeJournal(instance);
	instance.current = new WebAssembly.Instance(module, {
		env: { memory },
		wasm_idle_step: { writes: log.writes }
	});
	log.writes(20, 80000, 4);
	const ports = [log.host.worker(80000, 4), log.host.worker(80000, 4)];
	const sync = new Int32Array(new SharedArrayBuffer(8));
	const sourceURL = new URL('../src/debug/operator-writes.ts', import.meta.url).href;
	const jobs = ports.map((port, i) => {
		const worker = new Worker(
			`
			const {workerData:{memory,module,port,sync,i,sourceURL}}=require('node:worker_threads');
			import(sourceURL).then(({createOperatorWorkerObserver})=>{
				const observe=createOperatorWorkerObserver(port);
				const wait=slot=>{if(Atomics.wait(sync,slot,0,6000)==='timed-out')throw Error('A store was blocked');};
				function writes(op,p,n){
					if(!i && op===36){
						Atomics.store(sync,0,1);Atomics.notify(sync,0);wait(1);
					}
					return observe(op,p,n);
				}
				const api=new WebAssembly.Instance(module,{env:{memory},wasm_idle_step:{writes}}).exports;
				api.__wi_watching.value=1;
				if(i)wait(0);
				api.store(i?72:41);
				if(i){Atomics.store(sync,1,1);Atomics.notify(sync,1);}
			});
		`,
			{ eval: true, workerData: { memory, module, port, sync, i, sourceURL } }
		);
		return new Promise((resolve, reject) => {
			worker.once('error', reject);
			worker.once('exit', resolve);
		});
	});
	expect(await Promise.all(jobs)).toEqual([0, 0]);
	log.writes(3, 0, 0);
	const data = new DataView(memory.buffer);
	for (const [i, expected] of [41, 72].entries()) {
		expect(log.writes(7, 16, 0)).toBe(80000);
		expect(data.getUint32(16, true)).toBe(expected);
		expect(data.getBigUint64(24, true)).toBe(BigInt(2 ** 40 + ports[i].writer * 4 + 3));
	}
	expect(log.writes(7, 16, 0)).toBe(0);
	log.close();
}, 30000);

it('requires unique sample evidence for three overlapping ordinary stores', () => {
	const memory = new WebAssembly.Memory({ initial: 2, maximum: 2, shared: true });
	const gate = new WebAssembly.Global({ value: 'i32', mutable: true }, 0);
	const log = writeJournal({
		current: { exports: { memory, __wi_watching: gate } } as WebAssembly.Instance
	});
	const p = 80000;
	log.writes(20, p, 4);
	const observers = [0, 1, 2].map(() =>
		createOperatorWorkerObserver(log.host.worker(p, 4), memory)
	);
	const data = new DataView(memory.buffer);
	for (const visible of [true, false]) {
		for (const notify of observers) notify(10, p, 4);
		for (const [i, notify] of observers.entries()) {
			data.setUint32(p, visible ? i + 1 : 3, true);
			notify(36, p, i + 1);
			notify(12, p, 0);
		}
		log.writes(3, 0, 0);
		for (let j = 0; j < 3; j++) {
			expect(log.writes(7, 16, 0)).toBe(p);
			expect(data.getUint32(24, true) % 4).toBe(visible ? 3 : 1);
			expect(data.getUint32(28, true)).toBe(visible ? 256 : (j === 2 ? 12 : 11) * 2048);
		}
	}
	log.close();
});

it('links only neighboring ranks in each overlap and breaks a run at an unresolved store', () => {
	const site = { start: 0, end: 1, scope: new Map<string, string>() };
	const { value, events } = createOperatorTrace(
		[
			{ ...site, operator: 'call', fn: 'main' },
			{ ...site, operator: '=' }
		],
		5
	);
	value(0, 0);
	// Feed two tiny vectors through the same wire format as the C++ helper.
	function root(owner: number) {
		value(-4000, owner);
		value(-4014, owner + 4);
	}
	for (const owner of [1000, 2000]) {
		root(owner);
		value(-4100, 2);
		value(-4004, 0);
		value(-4004, 0);
		value(-4008, 0);
		value(-4009, 0);
	}
	function write(
		index: number,
		operand: number,
		rank = 0,
		group = 0,
		source = rank ? 5 : 7,
		owner = 1000
	) {
		root(owner);
		value(-4039, source);
		if (rank) value(-4042, group * 2 ** 36 + 2 * 2 ** 18 + rank);
		value(-4038, index);
		value(-4004, operand);
		value(-4009, 0);
	}
	// The first local pair arrives backwards. An intervening store is to
	// a different element. The next pair has the same owner and index.
	write(0, 2, 2);
	write(1, 12);
	write(0, 1, 1);
	write(0, 3, 1, 131070);
	write(0, 4, 2, 131070);
	write(1, 62, 0, 0, 7, 2000);
	write(1, 13);
	write(1, 14, 0, 0, 5);
	write(1, 15);
	value(1, 0);
	write(1, 16);
	value(1, 0);
	expect(events[1].writes?.map((w) => [w.previousWrite, w.nextWrite])).toEqual([
		[2, undefined],
		[undefined, 6],
		[undefined, 0],
		[undefined, 4],
		[3, undefined],
		[undefined, undefined],
		[1, undefined],
		[undefined, undefined],
		[undefined, undefined]
	]);
	expect(events[1].writes?.[3].elementOrder).toEqual({ position: 1, count: 2 });
	expect(events[1].writes?.[5].elementOrder).toBeUndefined();
	expect(events[2].writes?.[0].previousWrite).toBeUndefined();
});

it('uses both surviving words when the first and last hook samples are missing', () => {
	const memory = new WebAssembly.Memory({ initial: 2, maximum: 2, shared: true });
	const gate = new WebAssembly.Global({ value: 'i32', mutable: true }, 0);
	const log = writeJournal({
		current: { exports: { memory, __wi_watching: gate } } as WebAssembly.Instance
	});
	const p = 80000;
	log.writes(24, p, 16);
	const words = new BigUint64Array(memory.buffer, p, 2);
	const data = new DataView(memory.buffer);
	const values = [11n, 0n, 0n, 0xffffffffffffffffn];
	// Without a memory argument the worker only sends its operand and times.
	const hooks = values.map(() => createOperatorWorkerObserver(log.host.worker(p, 16)));
	try {
		for (const [i, hook] of hooks.entries()) hook(10, p + 8 * (i % 2), 8);
		for (const [i, v] of values.entries()) words[i % 2] = v;
		for (const [i, hook] of hooks.entries()) {
			const address = p + 8 * (i % 2);
			hook(38, address, Number(values[i] & 0xffffffffn));
			hook(40, address, Number(values[i] >> 32n));
			hook(12, address, 0);
		}
		log.writes(3, 0, 0);
		for (const [i, v] of values.entries()) {
			expect(log.writes(7, 16, 24)).toBe(p + 8 * (i % 2));
			expect(data.getBigUint64(32, true)).toBe(
				(BigInt(i % 2) << 36n) | (2n << 18n) | (i < 2 ? 1n : 2n)
			);
			expect(data.getBigUint64(16, true)).toBe(v);
			const source = data.getBigUint64(24, true);
			expect(source & 3n).toBe(1n);
			// The first store to each word can be in position 1, 2 or 3.
			// Each surviving store can be in position 2, 3 or 4.
			expect(source >> 43n).toBe(i < 2 ? 23n : 30n);
		}
		expect(log.writes(7, 16, 0)).toBe(0);
	} finally {
		log.close();
	}
});

it('keeps six possible interleavings when four Wasm workers store to two words together', async () => {
	const { once } = await import('node:events');
	const wabt = await (await import('wabt')).default();
	const parsed = wabt.parseWat(
		'overlap.wat',
		`(module
		(import "wasm_idle_step" "writes" (func (param i32 i32 i32) (result i32)))
		(import "env" "memory" (memory 2 2 shared))
		(export "memory" (memory 0))
		(func (export "store") (param i32 i32) local.get 0 local.get 1 i32.store))`,
		{ threads: true }
	);
	const artifact = await observeLinkedWrites({
		bytes: Uint8Array.from(parsed.toBinary({}).buffer),
		target: 'wasm32-wasi',
		format: 'wasi-core-wasm'
	});
	parsed.destroy();
	const module = await WebAssembly.compile(Uint8Array.from(new Uint8Array(artifact.bytes)));
	const memory = new WebAssembly.Memory({ initial: 2, maximum: 2, shared: true });
	const instance: { current: WebAssembly.Instance | null } = { current: null };
	const log = writeJournal(instance);
	instance.current = new WebAssembly.Instance(module, {
		env: { memory },
		wasm_idle_step: { writes: log.writes }
	});
	const p = 80000;
	log.writes(20, p, 8);
	const ports = Array.from({ length: 4 }, () => log.host.worker(p, 8));
	const sourceURL = new URL('../src/debug/operator-writes.ts', import.meta.url).href;
	const sync = new Int32Array(new SharedArrayBuffer(8));
	const workers = ports.map(
		(port, i) =>
			new Worker(
				`
		const {workerData:{port,i,module,memory,p,sourceURL,sync},parentPort}=require('node:worker_threads');
		import(sourceURL).then(({createOperatorWorkerObserver})=>{
			const notify=createOperatorWorkerObserver(port,memory);
			function meet(pos) {
				if(Atomics.add(sync,pos,1)===3) return Atomics.notify(sync,pos);
				let count;
				while((count=Atomics.load(sync,pos))!==4)
					if(Atomics.wait(sync,pos,count,10000)==='timed-out')
						throw Error('A recorder lock blocked a competing store');
			}
			function writes(op,address,bits) {
				// Release the four unmodified stores together. Do not let any
				// post-hook read until all four stores have executed.
				if(op===36) meet(1);
				const result=notify(op,address,bits);
				if(op===10) meet(0);
				return result;
			}
			const api=new WebAssembly.Instance(module,{env:{memory},wasm_idle_step:{writes}}).exports;
			api.__wi_watching.value=1;
			parentPort.on('message',base=>{
				api.store(p+4*(i%2),base+i);
				parentPort.postMessage('done');
			});
		});`,
				{ eval: true, workerData: { port, i, module, memory, p, sourceURL, sync } }
			)
	);
	try {
		const words = new Uint32Array(memory.buffer, p, 2);
		const data = new DataView(memory.buffer);
		for (let base = 4; base <= 128; base += 4) {
			sync.fill(0);
			const done = workers.map((w) => once(w, 'message'));
			for (const worker of workers) worker.postMessage(base);
			await Promise.all(done);
			expect([...sync]).toEqual([4, 4]);
			log.writes(3, 0, 0);
			let seen = 0;
			for (let j = 0; j < 4; ++j) {
				const address = log.writes(7, 16, 24);
				const value = data.getUint32(16, true);
				const i = value - base;
				expect(address).toBe(p + 4 * (i % 2));
				seen |= 1 << i;
				const tag = words[i % 2] === value ? 30n : 23n;
				expect(BigInt.asUintN(36, data.getBigUint64(32, true))).toBe(
					(2n << 18n) | (tag === 30n ? 2n : 1n)
				);
				expect(data.getBigUint64(24, true)).toBe(
					BigInt(ports[i].writer * 4 + 1) | (tag << 43n)
				);
			}
			expect(seen).toBe(15);
			expect(log.writes(7, 16, 0)).toBe(0);
		}
	} finally {
		await Promise.all(workers.map((w) => w.terminate()));
		log.close();
	}
}, 30000);

it('keeps per-element ranks when 130 overlapping stores exceed the global search budget', () => {
	const memory = new WebAssembly.Memory({ initial: 2, maximum: 2, shared: true });
	const gate = new WebAssembly.Global({ value: 'i32', mutable: true }, 0);
	const log = writeJournal({
		current: { exports: { memory, __wi_watching: gate } } as WebAssembly.Instance
	});
	const p = 80000;
	log.writes(20, p, 65 * 4);
	const words = new Uint32Array(memory.buffer, p, 65);
	const data = new DataView(memory.buffer);
	const hooks = Array.from({ length: 130 }, () =>
		createOperatorWorkerObserver(log.host.worker(p, 65 * 4), memory)
	);
	const address = (i: number) => p + 4 * (i % 65);
	// The two writes to word zero are indistinguishable. All other
	// words have a unique local order opposite to publication order.
	const value = (i: number) => (i % 65 ? i + 1 : 66);
	try {
		for (const [i, h] of hooks.entries()) h(10, address(i), 4);
		for (let i = 0; i < 130; i++) words[i % 65] = value(i);
		for (let i = 129; i >= 0; --i) {
			hooks[i](36, address(i), value(i));
			hooks[i](12, address(i), 0);
		}
		log.writes(3, 0, 0);
		for (let i = 129; i >= 0; --i) {
			expect(log.writes(7, 16, 24)).toBe(address(i));
			expect(data.getUint32(16, true)).toBe(value(i));
			expect(data.getBigUint64(24, true) & 3n).toBe(1n);
			expect(data.getBigUint64(32, true)).toBe(
				i % 65 ? (BigInt(64 - (i % 65)) << 36n) | (2n << 18n) | (i >= 65 ? 2n : 1n) : 0n
			);
		}
		expect(log.writes(7, 16, 24)).toBe(0);
	} finally {
		log.close();
	}
});

it('leaves overlapping plain stores and repeated exchanges in observation order', () => {
	const memory = new WebAssembly.Memory({ initial: 2, maximum: 2, shared: true });
	const gate = new WebAssembly.Global({ value: 'i32', mutable: true }, 0);
	const log = writeJournal({
		current: { exports: { memory, __wi_watching: gate } } as WebAssembly.Instance
	});
	log.writes(20, 4096, 80000);
	const a = createOperatorWorkerObserver(log.host.worker(4096, 80000));
	const b = createOperatorWorkerObserver(log.host.worker(4096, 80000));
	const data = new DataView(memory.buffer);
	const p = 80000;
	for (const exchange of [false, true]) {
		a(11, p, 4);
		b(11, p, 4);
		for (const notify of [b, a]) {
			data.setUint32(p, 99, true);
			if (exchange) notify(42, p, 99);
			notify(36, p, 99);
			notify(12, p, 0);
		}
		log.writes(3, 0, 0);
		for (let j = 0; j < 2; j++) {
			expect(log.writes(7, 16, 0)).toBe(p);
			expect(data.getUint32(24, true) % 4).toBe(1);
		}
	}
	log.close();
});

it('resolves reversed i64 notifications but leaves exchanges spanning a stop uncertain', async () => {
	const wabt = await (await import('wabt')).default();
	const parsed = wabt.parseWat(
		'wide.wat',
		`(module
		(import "wasm_idle_step" "writes" (func (param i32 i32 i32) (result i32)))
		(import "env" "memory" (memory 2 2 shared))
		(export "memory" (memory 0))
		(func (export "swap") (param i64) (result i64)
			i32.const 80000 local.get 0 i64.atomic.rmw.xchg))`,
		{ threads: true }
	);
	const artifact = await observeLinkedWrites({
		bytes: Uint8Array.from(parsed.toBinary({}).buffer),
		target: 'wasm32-wasi',
		format: 'wasi-core-wasm'
	});
	parsed.destroy();
	const module = await WebAssembly.compile(Uint8Array.from(new Uint8Array(artifact.bytes)));
	const memory = new WebAssembly.Memory({ initial: 2, maximum: 2, shared: true });
	const instance: { current: WebAssembly.Instance | null } = { current: null };
	const log = writeJournal(instance);
	instance.current = new WebAssembly.Instance(module, {
		env: { memory },
		wasm_idle_step: { writes: log.writes }
	});
	log.writes(24, 80000, 8);
	const port = log.host.worker(80000, 8);
	const notify = createOperatorWorkerObserver(port);
	const data = new DataView(memory.buffer);
	const swap = instance.current.exports.swap as (value: bigint) => bigint;
	let split = false;
	const first = 0x1188888888n,
		second = 0x2288888888n;
	function readEntry(flag: number, value: bigint) {
		expect(log.writes(7, 16, 0)).toBe(80000);
		expect(data.getBigUint64(16, true)).toBe(value);
		expect(data.getUint32(24, true) % 4).toBe(flag);
	}
	function writes(op: number, p: number, n: number) {
		if (op === 42) {
			expect(swap(second)).toBe(first);
			if (split) {
				log.writes(3, 0, 0);
				readEntry(1, second);
				expect(log.writes(7, 16, 0)).toBe(0);
			}
		}
		return notify(op, p, n);
	}
	const peer = new WebAssembly.Instance(module, { env: { memory }, wasm_idle_step: { writes } });
	(peer.exports.__wi_watching as WebAssembly.Global).value = 1;
	const run = peer.exports.swap as (value: bigint) => bigint;
	expect(run(first)).toBe(0n);
	log.writes(3, 0, 0);
	readEntry(3, first);
	readEntry(3, second);
	split = true;
	expect(run(first)).toBe(second);
	log.writes(3, 0, 0);
	readEntry(1, first);
	expect(log.writes(7, 16, 0)).toBe(0);
	expect(log.writes(5, 16, 0)).toBe(0);
	expect(data.getBigUint64(16, true)).toBe(second);
	log.close();
});

it('keeps final values after the history budget fills and forgets retired raw views', () => {
	const memory = new WebAssembly.Memory({ initial: 2 });
	const gate = new WebAssembly.Global({ value: 'i32', mutable: true }, 0);
	const log = writeJournal({
		current: { exports: { memory, __wi_watching: gate } } as WebAssembly.Instance
	});
	const data = new DataView(memory.buffer);
	log.writes(20, 4096, 80000);
	const view = log.host.rawView(4096, 1);
	for (let i = 0; i < 131075; ++i) {
		data.setUint32(4096, i, true);
		log.writes(36, 4096, i);
	}
	log.writes(3, 0, 0);
	expect(log.writes(8, 0, 0)).toBe(3);
	expect(log.writes(4, 0, 0)).toBe(4096);
	expect(log.writes(5, 16, 0)).toBe(0);
	expect(data.getUint32(16, true)).toBe(131074);
	view[0] = 99;
	log.writes(3, 0, 0);
	expect(log.writes(8, 0, 0)).toBe(0);
	expect(log.writes(5, 16, 0)).toBe(4);
	expect(data.getUint32(16, true)).toBe(131171);
	log.writes(20, 4096, 0);
	log.writes(20, 4096, 80000);
	view[0] = 31;
	log.writes(3, 0, 0);
	expect(log.writes(4, 0, 0)).toBe(0);
	log.close();
});

it('discovers silent edits beyond 4 KiB in overlapping raw views without a guest read', () => {
	const memory = new WebAssembly.Memory({ initial: 4 });
	const gate = new WebAssembly.Global({ value: 'i32', mutable: true }, 0);
	const log = writeJournal({
		current: { exports: { memory, __wi_watching: gate } } as WebAssembly.Instance
	});
	log.writes(20, 4096, 200000);
	const bytes = log.host.rawView(4097, 199999);
	const data = new DataView(memory.buffer);
	bytes[8191] = 33;
	bytes[148003] = 45;
	bytes[199995] = 61;
	log.host.rawView(4096, 12000);
	const values = new Map<number, number>();
	for (let k = 0; k < 4; ++k) {
		log.writes(3, 0, 0);
		for (let p = log.writes(4, 0, 0); p; p = log.writes(4, 0, 0)) {
			expect(log.writes(5, 16, 0)).toBe(4);
			values.set(p, data.getUint32(16, true));
		}
	}
	expect(values).toEqual(
		new Map([
			[12288, 33],
			[152100, 45],
			[204092, 61]
		])
	);
	log.write(152100, Uint8Array.of(55, 0, 0, 0));
	log.writes(3, 0, 0);
	expect(log.writes(5, 16, 0)).toBe(0);
	bytes[148003] = 45;
	log.writes(3, 0, 0);
	expect(log.writes(4, 0, 0)).toBe(0);
	log.writes(3, 0, 0);
	expect(log.writes(4, 0, 0)).toBe(152100);
	expect(log.writes(5, 16, 0)).toBe(4);
	expect(data.getUint32(16, true)).toBe(45);
	log.writes(20, 4096, 32);
	bytes[199995] = 11;
	log.writes(3, 0, 0);
	expect(log.writes(4, 0, 0)).toBe(0);
	log.close();
});

it('limits bulk and overflow fallback to dirty worker blocks', () => {
	const memory = new WebAssembly.Memory({ initial: 10, maximum: 10, shared: true });
	const gate = new WebAssembly.Global({ value: 'i32', mutable: true }, 0);
	const log = writeJournal({
		current: { exports: { memory, __wi_watching: gate } } as WebAssembly.Instance
	});
	log.writes(20, 4096, 400000);
	const port = log.host.worker(4096, 400000);
	const notify = createOperatorWorkerObserver(port);
	const bytes = new Uint8Array(memory.buffer);
	const data = new DataView(memory.buffer);
	const boundary = 4096 * 52;
	bytes.fill(42, boundary - 4, boundary + 4);
	notify(0, boundary - 4, 8);
	log.writes(3, 0, 0);
	let count = 0;
	for (let p = log.writes(4, 0, 0); p; p = log.writes(4, 0, 0)) {
		expect(p).toBeGreaterThanOrEqual(boundary - 4096);
		expect(p).toBeLessThan(boundary + 4096);
		expect(log.writes(5, 16, 0)).toBe(4);
		++count;
	}
	expect(count).toBe(2048);
	log.writes(3, 0, 0);
	expect(log.writes(4, 0, 0)).toBe(0);
	const slot = 323840;
	for (let i = 0; i < 131073; ++i) {
		notify(11, slot, 4);
		Atomics.store(new Uint32Array(memory.buffer), slot / 4, i);
		notify(36, slot, i);
		notify(12, slot, 0);
	}
	log.writes(3, 0, 0);
	expect(log.writes(8, 0, 0)).toBe(1);
	let value;
	count = 0;
	for (let p = log.writes(4, 0, 0); p; p = log.writes(4, 0, 0)) {
		log.writes(5, 16, 0);
		if (p === slot) value = data.getUint32(16, true);
		++count;
	}
	expect(count).toBe(1024);
	expect(value).toBe(131072);
	log.close();
});

it('rejects an apparent exchange chain contradicted by a hidden store', () => {
	const memory = new WebAssembly.Memory({ initial: 2, maximum: 2, shared: true });
	const gate = new WebAssembly.Global({ value: 'i32', mutable: true }, 0);
	const log = writeJournal({
		current: { exports: { memory, __wi_watching: gate } } as WebAssembly.Instance
	});
	const p = 80000;
	const data = new DataView(memory.buffer);
	log.writes(20, p, 4);
	const a = createOperatorWorkerObserver(log.host.worker(p, 4));
	const b = createOperatorWorkerObserver(log.host.worker(p, 4));
	const word = new Int32Array(memory.buffer, p, 1);
	Atomics.store(word, 0, 22);
	a(11, p, 4);
	b(11, p, 4);
	const oldA = Atomics.exchange(word, 0, 11);
	Atomics.store(word, 0, 0); // Not part of this observer's log.
	const oldB = Atomics.exchange(word, 0, 22);
	a(42, p, oldA);
	a(36, p, 11);
	a(12, p, 0);
	b(42, p, oldB);
	b(36, p, 22);
	b(12, p, 0);
	// 0 -> 22 -> 11 would be a unique chain, but the surviving word is 22.
	log.writes(3, 0, 0);
	for (const expected of [11, 22]) {
		expect(log.writes(7, 16, 0)).toBe(p);
		expect(data.getUint32(16, true)).toBe(expected);
		expect(data.getUint32(24, true) % 4).toBe(1);
	}
	log.close();
});

it('keeps indistinguishable histories unresolved and infers a unique mixed chain', () => {
	const memory = new WebAssembly.Memory({ initial: 2, maximum: 2, shared: true });
	const gate = new WebAssembly.Global({ value: 'i32', mutable: true }, 0);
	const log = writeJournal({
		current: { exports: { memory, __wi_watching: gate } } as WebAssembly.Instance
	});
	const p = 80000;
	const data = new DataView(memory.buffer);
	log.writes(20, p, 4);
	const writers = [0, 1, 2].map(() =>
		createOperatorWorkerObserver(log.host.worker(p, 4), memory)
	);
	const word = new Int32Array(memory.buffer, p, 1);
	for (const schedule of [
		[0, 1, 2],
		[1, 0, 2]
	]) {
		for (const notify of writers) notify(10, p, 4);
		for (const i of schedule) word[0] = i + 1;
		for (const [i, notify] of writers.entries()) {
			notify(36, p, i + 1);
			notify(12, p, 0);
		}
		log.writes(3, 0, 0);
		for (let i = 0; i < 3; ++i) {
			expect(log.writes(7, 16, 0)).toBe(p);
			expect(data.getUint32(16, true)).toBe(i + 1);
			expect(data.getUint32(24, true) % 4).toBe(1);
		}
	}
	for (const [i, notify] of writers.entries()) notify(i === 1 ? 10 : 11, p, 4);
	word[0] = 2;
	const before = [Atomics.exchange(word, 0, 1), undefined, Atomics.exchange(word, 0, 3)];
	for (const i of [2, 0, 1]) {
		const notify = writers[i];
		if (before[i] !== undefined) notify(42, p, before[i]!);
		notify(36, p, i + 1);
		notify(12, p, 0);
	}
	log.writes(3, 0, 0);
	for (const value of [2, 1, 3]) {
		expect(log.writes(7, 16, 0)).toBe(p);
		expect(data.getUint32(16, true)).toBe(value);
		expect(data.getUint32(28, true)).toBe(256);
	}
	log.close();
});

for (const mode of ['pages', 'words', 'lines'] as const) {
	it.skipIf(
		!available ||
			process.platform !== 'win32' ||
			!existsSync(
				new URL(
					'../../../node_modules/.cache/operator-page-watch/capture.node',
					import.meta.url
				)
			)
	)(
		'records raw indexed stores from an untouched host function on a real C++ vector (' +
			mode +
			')',
		async ({ skip }) => {
			const { createRequire } = await import('node:module');
			const { observeHostPages, observeHostWords, observeHostLines } = createRequire(
				import.meta.url
			)('../../../node_modules/.cache/operator-page-watch/capture.node');
			const { selectHostWrites } = await import('../../../scripts/select-host-writes.mjs');
			if (mode === 'lines') {
				try {
					observeHostLines.begin(
						new WebAssembly.Memory({ initial: 1 }),
						Float64Array.of(0, 4, 4)
					)();
				} catch (e) {
					if (String(e).includes('WAITPKG unavailable')) return skip();
					throw e;
				}
			}
			const manifest = JSON.parse(
				await readFile(new URL('runtime-manifest.v1.json', base), 'utf8')
			);
			const code = `#include <vector>
#include "external.h"
int main(){
	std::vector<int> v(100000,7);
	edit(v.data());
	int marker=1;
}`;
			let words: Int32Array;
			function edit(i: number) {
				words[i] = 138;
				if (mode === 'lines')
					Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 160);
				words[i] = 7;
				words[99111] = 42;
			}
			const { events, pages } = await recordClangOperators(
				{ runtimeBaseUrl, manifest, fetchImpl },
				{
					code,
					language: 'CPP',
					observeHostPages:
						mode === 'pages'
							? observeHostPages
							: selectHostWrites(
									mode === 'lines' ? observeHostLines : observeHostWords,
									(r: Float64Array) => [
										r[0] + 4 * 99111,
										r[0] + 4 * 98763,
										r[0] + 4 * 98763 + 1
									]
								),
					workspaceFiles: [
						{ path: 'external.h', content: 'void edit(int*);' },
						{
							path: 'external.cpp',
							content: `extern "C" __attribute__((import_module("native"),import_name("touch"))) void touch(int*);
void edit(int* p){touch(p);}`
						}
					],
					hostImports(_write, host) {
						return {
							native: {
								touch(p: number) {
									words = new Int32Array(host.buffer(), p, 100000);
									edit(98763);
								}
							}
						};
					}
				}
			);
			const step = events.find((e) => code.slice(e.start, e.end) === 'edit(v.data())')!;
			expect(
				step.writes?.every(
					(w) =>
						!w.ordered && !w.overlap && (mode !== 'lines' || (w.sampled && !w.writer))
				)
			).toBe(true);
			const flag =
				mode === 'words'
					? 'wordObserved'
					: mode === 'lines'
						? 'lineObserved'
						: 'pageObserved';
			const items = step.writes?.map((w) => [w.target, w.value, w[flag], w.exact]);
			// Independent lines publish observations without a total order.
			if (mode === 'lines') items?.sort((a, b) => String(a[0]).localeCompare(String(b[0])));
			expect(items).toEqual([
				['v[98763]', 138, true, false],
				['v[98763]', 7, true, false],
				['v[99111]', 42, true, false]
			]);
			expect(step.elementChanges).toEqual(['v[99111] 7 → 42']);
			expect(pages.stats).toMatchObject({ visited: 100000, transmitted: 1, candidates: 2 });
		},
		180000
	);
}

it('uses early samples even when the three stores all finish before any post-hook', () => {
	const memory = new WebAssembly.Memory({ initial: 2, maximum: 2, shared: true });
	const gate = new WebAssembly.Global({ value: 'i32', mutable: true }, 0);
	const log = writeJournal({
		current: { exports: { memory, __wi_watching: gate } } as WebAssembly.Instance
	});
	const p = 80000;
	log.writes(20, p, 4);
	const observers = [0, 1, 2].map(() =>
		createOperatorWorkerObserver(log.host.worker(p, 4), memory)
	);
	const data = new DataView(memory.buffer);
	const word = new Int32Array(memory.buffer, p, 1);
	try {
		for (const hidden of [false, true]) {
			word[0] = 0;
			for (const [i, notify] of observers.entries()) {
				if (hidden && i === 1) word[0] = 77;
				notify(10, p, 4);
				word[0] = i + 1;
			}
			for (const i of [2, 1, 0]) {
				observers[i](36, p, i + 1);
				observers[i](12, p, 0);
			}
			log.writes(3, 0, 0);
			for (const value of hidden ? [3, 2, 1] : [1, 2, 3]) {
				expect(log.writes(7, 16, 0)).toBe(p);
				expect(data.getUint32(16, true)).toBe(value);
				expect(data.getUint32(24, true) % 4).toBe(hidden ? 1 : 3);
				expect(data.getUint32(28, true)).toBe(hidden ? 0 : 256);
			}
		}
	} finally {
		log.close();
	}
});

it('checks each resolved position against every three-store schedule including a repeated initial word', () => {
	const memory = new WebAssembly.Memory({ initial: 2, maximum: 2, shared: true });
	const gate = new WebAssembly.Global({ value: 'i32', mutable: true }, 0);
	const log = writeJournal({
		current: { exports: { memory, __wi_watching: gate } } as WebAssembly.Instance
	});
	const p = 80000;
	log.writes(20, p, 4);
	const hooks = [0, 1, 2].map(() => createOperatorWorkerObserver(log.host.worker(p, 4), memory));
	const data = new DataView(memory.buffer);
	const word = new Int32Array(memory.buffer, p, 1);
	let verified = 0,
		inferred = 0,
		checked = 0;
	const steps: number[] = [],
		phase = [0, 0, 0];
	function visit() {
		if (steps.length === 9) {
			for (const initial of [0, 2]) {
				word[0] = initial;
				const actual: number[] = [];
				for (const action of steps) {
					const i = Math.floor(action / 3);
					if (action % 3 === 0) hooks[i](10, p, 4);
					else if (action % 3 === 1) {
						word[0] = i + 1;
						actual.push(i + 1);
					} else {
						hooks[i](36, p, i + 1);
						hooks[i](12, p, 0);
					}
				}
				log.writes(3, 0, 0);
				++checked;
				for (const expected of actual) {
					if (log.writes(7, 16, 0) !== p) throw new Error('Dropped entry');
					const candidates = data.getUint32(28, true) >>> 11;
					const rank = actual.indexOf(data.getUint32(16, true));
					if (candidates && !(candidates & (1 << rank)))
						throw new Error('True position excluded for ' + steps.join(','));
					if (data.getUint32(24, true) & 2) {
						if (data.getUint32(16, true) !== expected)
							throw new Error('Unexpected order for ' + steps.join(','));
						if (data.getUint32(28, true) === 256) ++inferred;
						else ++verified;
					}
				}
			}
			return;
		}
		for (let i = 0; i < 3; ++i)
			if (phase[i] < 3) {
				steps.push(i * 3 + phase[i]++);
				visit();
				steps.pop();
				--phase[i];
			}
	}
	try {
		visit();
		expect(checked).toBe(3360);
		expect(verified).toBeGreaterThan(0);
		expect(inferred).toBeGreaterThan(0);
		expect(inferred + verified).toBeLessThan(checked * 3);
	} finally {
		log.close();
	}
}, 30000);

it('distinguishes equal values only when a pre-read proves the first store', () => {
	const memory = new WebAssembly.Memory({ initial: 2, maximum: 2, shared: true });
	const gate = new WebAssembly.Global({ value: 'i32', mutable: true }, 0);
	const log = writeJournal({
		current: { exports: { memory, __wi_watching: gate } } as WebAssembly.Instance
	});
	const p = 80000;
	log.writes(20, p, 4);
	const ports = [log.host.worker(p, 4), log.host.worker(p, 4)];
	const [a, b] = ports.map((port) => createOperatorWorkerObserver(port, memory));
	const data = new DataView(memory.buffer);
	const word = new Int32Array(memory.buffer, p, 1);
	try {
		for (const known of [true, false]) {
			word[0] = 0;
			a(10, p, 4);
			if (known) word[0] = 1;
			b(10, p, 4);
			word[0] = 1;
			for (const done of [b, a]) {
				done(36, p, 1);
				done(12, p, 0);
			}
			log.writes(3, 0, 0);
			for (const port of known ? ports : [...ports].reverse()) {
				expect(log.writes(7, 16, 0)).toBe(p);
				expect(data.getBigUint64(24, true)).toBe(
					BigInt(port.writer * 4 + (known ? 2 ** 40 + 3 : 1))
				);
			}
		}
	} finally {
		log.close();
	}
});

it('rechecks only touched words and downgrades a stale exact operand', () => {
	const memory = new WebAssembly.Memory({ initial: 2 });
	const gate = new WebAssembly.Global({ value: 'i32', mutable: true }, 0);
	const log = writeJournal({
		current: { exports: { memory, __wi_watching: gate } } as WebAssembly.Instance
	});
	const p = 80000;
	const data = new DataView(log.host.buffer());
	log.writes(20, 4096, 80000);
	data.setUint32(p, 1, true);
	log.writes(36, p, 1);
	data.setUint32(p, 2, true);
	data.setUint32(p + 4, 3, true);
	log.writes(3, 0, 0);
	expect(log.writes(7, 16, 0)).toBe(p);
	expect(data.getUint32(24, true) % 4).toBe(1);
	expect(log.writes(4, 0, 0)).toBe(p);
	expect(log.writes(5, 16, 0)).toBe(4);
	expect(data.getUint32(16, true)).toBe(2);
	expect(log.writes(4, 0, 0)).toBe(0);
	log.close();
});

it('recycles pending slots across 4097 overlapping, repeated writes without guessing ties', () => {
	const memory = new WebAssembly.Memory({ initial: 2, maximum: 2, shared: true });
	const gate = new WebAssembly.Global({ value: 'i32', mutable: true }, 0);
	const log = writeJournal({
		current: { exports: { memory, __wi_watching: gate } } as WebAssembly.Instance
	});
	const p = 80000;
	log.writes(20, p, 16384);
	const ports = [log.host.worker(p, 16384), log.host.worker(p, 16384)];
	const [slow, fast] = ports.map((port) => createOperatorWorkerObserver(port, memory));
	const word = new Int32Array(memory.buffer, p, 4096);
	const data = new DataView(memory.buffer);
	try {
		for (const mode of [
			'proved',
			'disjoint',
			'indistinguishable',
			'unseen',
			'wrong-predecessor'
		]) {
			word[0] = 0;
			slow(10, p, 4);
			if (mode !== 'indistinguishable') word[0] = 1;
			for (let i = 0; i < 4096; i++) {
				if (mode === 'unseen' && i === 2048) word[0] = 42;
				const k = mode === 'disjoint' ? i : 0,
					ptr = p + 4 * k;
				fast(10, ptr, 4);
				if (mode === 'indistinguishable' && !i) word[0] = 1;
				word[k] = i % 2 ? 2 : 1;
				if (mode === 'wrong-predecessor' && i === 3751) fast(42, p, 2);
				fast(36, ptr, word[k]);
				fast(12, ptr, 0);
			}
			slow(36, p, 1);
			slow(12, p, 0);
			log.writes(3, 0, 0);
			for (let i = 0; i < 4097; ++i) {
				const expectedAddress = mode === 'disjoint' && i ? p + 4 * (i - 1) : p;
				if (log.writes(7, 16, 0) !== expectedAddress) throw new Error('Missing entry ' + i);
				const proved = mode === 'proved' || mode === 'disjoint';
				const delayed = proved ? i === 0 : i === 4096;
				const id = ports[delayed ? 0 : 1].writer;
				const expected = BigInt(id * 4 + (proved ? 2 ** 40 + 3 : 1));
				if (data.getBigUint64(24, true) !== expected)
					throw new Error(
						mode + ' has incorrect order at ' + i + ' ' + data.getBigUint64(24, true)
					);
			}
			expect(log.writes(7, 16, 0)).toBe(0);
		}
	} finally {
		log.close();
	}
});

it.each([1, 2])(
	'matches all visible reads and possible ranks across %i destination(s)',
	(destinations) => {
		// The separate reference enumerates every begin / store / end schedule.
		// Keep only what a recorder could observe and the orders consistent with it.
		const n = destinations === 1 ? 3 : 4;
		const values = [1, 1, 2, 2];
		const cases = new Map<string, { steps: number[]; orders: Set<string> }>();
		const steps: number[] = [],
			phase = Array<number>(n).fill(0);
		const at = (i: number) => i % destinations;
		let schedules = 0;
		function enumerate() {
			if (steps.length === 3 * n) {
				++schedules;
				const words = [0, 0];
				let key = '',
					order = '';
				for (const op of steps) {
					const i = Math.floor(op / 3);
					if (op % 3 === 1) {
						words[at(i)] = values[i];
						order += i;
					} else key += op.toString(16) + words[at(i)];
				}
				if (!cases.has(key)) cases.set(key, { steps: [...steps], orders: new Set() });
				cases.get(key)!.orders.add(order);
				return;
			}
			for (let i = 0; i < n; ++i)
				if (phase[i] < 3) {
					steps.push(i * 3 + phase[i]++);
					enumerate();
					steps.pop();
					--phase[i];
				}
		}
		enumerate();
		expect(schedules).toBe(n === 3 ? 1680 : 369600);
		const p = 80000;
		let unique = 0;
		const batch = cases.entries();
		for (let left = cases.size; left > 0; left -= 12000) {
			// A delayed post keeps every schedule in one overlap group. A second
			// writer first reads its 9 and resets the word, fixing the first two
			// positions. Four additional stores exercise the long, single-word path.
			const memory = new WebAssembly.Memory({ initial: 2, maximum: 2, shared: true });
			const gate = new WebAssembly.Global({ value: 'i32', mutable: true }, 0);
			const log = writeJournal({
				current: { exports: { memory, __wi_watching: gate } } as WebAssembly.Instance
			});
			log.writes(20, p, 4 * destinations);
			const ports = Array.from({ length: n + 1 }, () => log.host.worker(p, 4 * destinations));
			const hooks = ports.map((port) => createOperatorWorkerObserver(port, memory));
			const word = new Int32Array(memory.buffer, p, destinations);
			const data = new DataView(memory.buffer);
			const tail = destinations === 1 ? [0, 0, 0, 0] : [];
			function store(value: number) {
				hooks[0](10, p, 4);
				word[0] = value;
				hooks[0](36, p, value);
				hooks[0](12, p, 0);
			}
			try {
				for (let row = 0; row < Math.min(left, 12000); ++row) {
					const [key, example] = batch.next().value!;
					word.fill(0);
					hooks[n](10, p, 4);
					word[0] = 9;
					store(0);
					const observed = [];
					for (const op of example.steps) {
						const i = Math.floor(op / 3),
							ptr = p + 4 * at(i);
						if (op % 3 === 0) hooks[i](10, ptr, 4);
						else if (op % 3 === 1) word[at(i)] = values[i];
						else {
							hooks[i](36, ptr, values[i]);
							hooks[i](12, ptr, 0);
							observed.push(i);
						}
					}
					for (let i = 0; i < tail.length; ++i) store(i + 11);
					hooks[n](36, p, 9);
					hooks[n](12, p, 0);
					log.writes(3, 0, 0);
					const proved = example.orders.size === 1;
					if (proved) ++unique;
					const order = proved
						? [n, 0, ...Array.from([...example.orders][0], Number), ...tail]
						: [0, ...observed, ...tail, n];
					for (const [position, i] of order.entries()) {
						if (log.writes(7, 16, 24) !== p + 4 * at(i))
							throw new Error('Missing store in ' + key);
						// Compare every rank to the projection of all actual schedules,
						// accounting for the two initial writes to element zero.
						let rank = 0;
						if (!proved && n === 4) {
							for (const seq of example.orders) {
								const local = [n, 0, ...Array.from(seq, Number)].filter(
									(w) => at(w) === at(i)
								);
								const index = position === 0 ? 1 : local.lastIndexOf(i);
								const candidate = (local.length << 18) | (index + 1);
								if (rank && rank !== candidate)
									throw new Error('Ambiguous projection in ' + key);
								rank = candidate;
							}
						}
						if (BigInt.asUintN(36, data.getBigUint64(32, true)) !== BigInt(rank))
							throw new Error('Wrong per-element rank in ' + key);
						let expected = BigInt(ports[i].writer * 4 + (proved ? 2 ** 40 + 3 : 1));
						if (!proved && n === 4) {
							let mask = position === 0 ? 2 : i === n ? 1 : 0;
							if (!mask)
								for (const seq of example.orders)
									mask |= 1 << (2 + seq.indexOf(String(i)));
							expected |= BigInt((1 << order.length) | mask) << 43n;
						}
						if (data.getBigUint64(24, true) !== expected)
							throw new Error('Order mismatch for ' + key + ' at ' + position);
					}
					if (log.writes(7, 16, 0)) throw new Error('Unexpected store in ' + key);
				}
			} finally {
				log.close();
			}
		}
		expect(unique).toBeGreaterThan(0);
		expect(unique).toBeLessThan(cases.size);
		if (destinations === 2) expect([cases.size, unique]).toEqual([28000, 7776]);
	},
	30000
);

it.skipIf(
	!available ||
		!getJspi() ||
		process.platform !== 'win32' ||
		!existsSync(
			new URL(
				'../../../node_modules/.cache/operator-page-watch/capture.node',
				import.meta.url
			)
		)
)(
	'records untouched asynchronous imports on a C++ vector before JSPI resumes',
	async () => {
		const { createRequire } = await import('node:module');
		const { observeHostPages } = createRequire(import.meta.url)(
			'../../../node_modules/.cache/operator-page-watch/capture.node'
		);
		const manifest = JSON.parse(
			await readFile(new URL('runtime-manifest.v1.json', base), 'utf8')
		);
		const code = `#include <vector>
#include "external.h"
int main(){
    std::vector<int> v(100000,7);
    remember(v.data());
    int result=finish(v.data());
    return result==19 ? 0 : 1;
}`;
		let saved: Int32Array;
		async function finish() {
			await new Promise<void>((resolve) => setImmediate(resolve));
			saved[98763] = 123;
			await Promise.resolve();
			saved[98763] = 7;
			await new Promise<void>((resolve) => setTimeout(resolve, 1));
			saved[99111] = 42;
			return 19;
		}
		const { events, pages, exitCode } = await recordClangOperators(
			{ runtimeBaseUrl, manifest, fetchImpl },
			{
				code,
				language: 'CPP',
				observeHostPages,
				workspaceFiles: [
					{ path: 'external.h', content: 'void remember(int*); int finish(int*);' },
					{
						path: 'external.cpp',
						content: `extern "C" __attribute__((import_module("native"),import_name("save"))) void save(int*);
extern "C" __attribute__((import_module("native"),import_name("finish"))) int waitForHost();
void remember(int* p){save(p);}
int finish(int*){return waitForHost();}`
					}
				],
				hostImports(_write, host) {
					return {
						native: {
							save(p: number) {
								saved = new Int32Array(host.buffer(), p, 100000);
							},
							finish
						}
					};
				}
			}
		);
		expect(exitCode).toBe(0);
		const step = events.find((e) => code.slice(e.start, e.end) === 'finish(v.data())')!;
		expect(step.writes?.map((w) => [w.target, w.value, w.pageObserved, w.exact])).toEqual([
			['v[98763]', 123, true, false],
			['v[98763]', 7, true, false],
			['v[99111]', 42, true, false]
		]);
		expect(step.elementChanges).toEqual(['v[99111] 7 → 42']);
		expect(pages.stats).toMatchObject({ visited: 100000, transmitted: 1, candidates: 2 });
	},
	180000
);
it.skipIf(!available)(
	'records sparse changes from an already loaded closure without a loader or a raw-view window',
	async () => {
		const { observeBrowserWrites } =
			await import('../../../scripts/browser-write-checkpoints.mjs');
		const manifest = JSON.parse(
			await readFile(new URL('runtime-manifest.v1.json', base), 'utf8')
		);
		const code = `#include <vector>
#include "external.h"
int main(){
 std::vector<int> v(100000,7);
 edit(v.data());
}`;
		let alias: Int32Array;
		function store(value: number) {
			alias[763] = value;
		}
		const { events, pages } = await recordClangOperators(
			{ runtimeBaseUrl, manifest, fetchImpl },
			{
				code,
				language: 'CPP',
				observeHostPages: observeBrowserWrites((ranges: Float64Array) => [
					ranges[0] + 98763 * 4
				]),
				workspaceFiles: [
					{ path: 'external.h', content: 'void edit(int*);' },
					{
						path: 'external.cpp',
						content: `extern "C" __attribute__((import_module("native"),import_name("save"))) void save(int*);
extern "C" __attribute__((import_module("native"),import_name("store"))) void store(int);
void edit(int* p){save(p);store(123);store(7);store(42);}`
					}
				],
				hostImports(_write, host) {
					return {
						native: {
							save(p: number) {
								alias = new Int32Array(host.buffer(), p, 100000).subarray(98000);
							},
							store
						}
					};
				}
			}
		);
		const step = events.find((e) => code.slice(e.start, e.end) === 'edit(v.data())')!;
		expect(
			step.writes?.map((w) => [
				w.target,
				w.value,
				w.checkpointObserved,
				w.writer,
				w.pageObserved,
				w.exact,
				w.ordered
			])
		).toEqual([123, 7, 42].map((x) => ['v[98763]', x, true, 0, undefined, false, false]));
		expect(step.elementChanges).toEqual(['v[98763] 7 → 42']);
		expect(pages.stats).toMatchObject({ visited: 100000, candidates: 1, transmitted: 1 });
	},
	180000
);
