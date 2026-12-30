// @vitest-environment node
import { chromium } from 'playwright-core';
import { describe, expect, it } from 'vitest';
import { addBrowserTestCookies } from '../../../scripts/browser-test-cookies.mjs';
import { resolveChromiumExecutable } from '../../../scripts/rust-browser-probe-lib.mjs';

const browserUrl = process.env.WASM_IDLE_BROWSER_URL;
const enabled = process.env.WASM_IDLE_RUN_REAL_BROWSER_OPERATORS === '1';

function sourceFor(language: string) {
	if (language === 'PYTHON')
		return [
			'# 계산 🧮',
			'def fact(n):',
			'    return n * fact(n-1) if n > 1 else 1',
			'x = fact(int(input()))',
			'old = x',
			'x += 1',
			'ok = False and 1/0',
			'print(x, old)'
		].join('\n');
	const cpp = language === 'CPP';
	return [
		'// 계산 🧮',
		cpp ? '#include <iostream>' : '#include <stdio.h>',
		...(cpp ? ['#include <vector>', '#include <map>', '#include <string>'] : []),
		'int fact(int n) {',
		'    if (n<=1) return 1;',
		'    return n * fact(n-1);',
		'}',
		...(cpp
			? [
					'struct Box {',
					'    int n;',
					'    Box(int v): n(v) {}',
					'    ~Box() {}',
					'    int& operator[](int) { return n; }',
					'    Box operator+(const Box& b) const { return Box(n+b.n); }',
					'};',
					'Box make(int n) { return Box(n); }',
					'template<class T> struct Position { T x=2; };',
					'struct Model { Position<int> p; };',
					'template<class T> T addOne(T v){return v+1;}'
				]
			: []),
		'int main() {',
		'    int n;',
		cpp ? '    std::cin >> n;' : '    scanf("%d", &n);',
		'    int x = fact(n);',
		...(cpp ? ['    Box a=make(x); Box b(1); Box c=a+b; c[0]=4;'] : []),
		'    int old = x++;',
		...(cpp ? ['    Model model; Model copy=model; copy.p.x=addOne(x);'] : []),
		...(cpp
			? [
					'    std::vector<int> numbers{2,4}; numbers[1]+=3;',
					'    std::map<std::string,int> scores; scores["lee"]=4;',
					'    std::string word="cat"; word[0]=\'b\';',
					'    std::vector<int> big(1205,7); big[1103]=42;',
					'    static int* kept;',
					'    auto hold=[](int* p){ kept=p; p[1100]=41; p[1100]=43; };',
					'    auto later=[](){ kept[1100]=44; };',
					'    hold(big.data()+3); later();'
				]
			: []),
		'    int ok = 0 && ++old;',
		cpp ? '    std::cout << x << " " << old << "\\n";' : '    printf("%d %d\\n", x, old);',
		'    return 0;',
		'}'
	].join('\n');
}

describe('playground operator mode', () => {
	for (const language of ['C', 'CPP', 'PYTHON']) {
		it(
			language + ' records the active file and replays recursive calls in the debugger',
			{
				skip: !enabled,
				timeout: language === 'CPP' ? 240_000 : 120_000,
				meta: { browser: true, requiredBrowser: enabled }
			},
			async () => {
				if (!browserUrl)
					throw new Error('Set WASM_IDLE_BROWSER_URL to a running playground');
				const browser = await chromium.launch({
					headless: true,
					executablePath: await resolveChromiumExecutable(
						process.env.WASM_IDLE_CHROMIUM_EXECUTABLE || ''
					)
				});
				try {
					const context = await browser.newContext();
					await addBrowserTestCookies(context, browserUrl);
					const page = await context.newPage();
					const url = new URL(browserUrl);
					url.searchParams.set('lang', language);
					url.searchParams.set('code', sourceFor(language));
					url.searchParams.set('terminalTranscript', '1');
					await page.goto(url.href, { waitUntil: 'domcontentloaded' });
					await page.locator('[data-workspace-save-state="saved"]').waitFor();
					const button = (name: string) =>
						page.getByRole('button', { name, exact: true });
					const mode = page.getByLabel('Stepping mode');
					expect(await mode.inputValue()).toBe('line');
					await mode.selectOption('operator');
					await page.getByLabel('Preloaded stdin').fill('4\n');
					await button('Debug').click();
					await page
						.getByLabel('Operator step', { exact: true })
						.waitFor({ timeout: 75000 });
					expect(await button('Previous Operator').isDisabled()).toBe(true);
					await page
						.getByTestId('terminal-debug-output')
						.filter({ hasText: '25 24' })
						.waitFor({ state: 'attached' });
					const expression = page.getByLabel('Current expression');
					if (language === 'CPP') {
						const area = page.locator('.external-writes');
						await area.locator('summary').click();
						const file = area.getByLabel('Open local write logs');
						const log = Buffer.alloc(32 + 24 * 3 + 16);
						log.write('OPWRITE1');
						[32, 24, 71, 82].forEach((v, i) => log.writeUInt32LE(v, 8 + i * 4));
						[123, 7, 7].forEach((v, i) => {
							const at = 32 + 24 * i;
							log.writeBigUInt64LE(395060n, at);
							log.writeBigUInt64LE(BigInt(v), at + 8);
							log.writeUInt32LE(4, at + 16);
							log.writeUInt32LE(2, at + 20);
						});
						log.write('OPEND001', log.length - 16);
						log.writeBigUInt64LE(3n, log.length - 8);
						const fixture = {
							name: 'guest.opwrites',
							mimeType: 'application/octet-stream',
							buffer: log
						};
						await file.setInputFiles({
							...fixture,
							buffer: log.subarray(0, log.length - 16)
						});
						await area.getByText(/incomplete/).waitFor({ timeout: 5000 });
						await file.setInputFiles(fixture);
						const record = area.locator('output');
						await record
							.filter({ hasText: '123 (0x0000007b)' })
							.waitFor({ timeout: 5000 });
						const current = await expression.innerText();
						await area.getByLabel('Next write', { exact: true }).click();
						await record
							.filter({ hasText: '7 (0x00000007)' })
							.waitFor({ timeout: 5000 });
						const number = area.getByLabel('Write number');
						await number.fill('3');
						await number.press('Enter');
						await area.getByLabel('Previous write', { exact: true }).click();
						expect(await number.inputValue()).toBe('2');
						await area.getByLabel('Writer timeline').press('Home');
						await record
							.filter({ hasText: '123 (0x0000007b)' })
							.waitFor({ timeout: 5000 });
						expect(await number.inputValue()).toBe('1');
						expect(await expression.innerText()).toBe(current);
						const desktop = page.viewportSize()!;
						for (const width of [950, 420]) {
							await page.setViewportSize({ width, height: 900 });
							await area.getByLabel('Next write', { exact: true }).click();
							await record
								.filter({ hasText: '7 (0x00000007)' })
								.waitFor({ timeout: 5000 });
							expect(
								await area.evaluate((el) => el.clientWidth >= el.scrollWidth)
							).toBe(true);
							expect(await number.inputValue()).toBe('2');
							await area.getByLabel('Previous write', { exact: true }).click();
							await record
								.filter({ hasText: '123 (0x0000007b)' })
								.waitFor({ timeout: 5000 });
						}
						await page.setViewportSize(desktop);
						expect(await number.inputValue()).toBe('1');
						expect(await expression.innerText()).toBe(current);
						await area.locator('summary').click();
					}
					const observed: string[] = [];
					const edits = new Map([
						['numbers[1]+=3 → 7', ['numbers', '[1]', '4', '7']],
						['scores["lee"]=4 → 4', ['scores', '["lee"]', '0', '4']],
						["word[0]='b' → 'b'", ['word', '[0]', "'c'", "'b'"]],
						['big[1103]=42 → 42', ['big', '[1103]', '7', '42']],
						['hold(big.data()+3) → void', ['big', '[1103]', '42', '43']],
						['later() → void', ['big', '[1103]', '43', '44']]
					]);
					let depth = 0;
					while ((await button('Next Operator').isEnabled()) && observed.length < 75) {
						observed.push(await expression.innerText());
						const edit = edits.get(observed.at(-1)!);
						if (edit) {
							const [name, key, before, after] = edit;
							if (observed.at(-1) === 'hold(big.data()+3) → void') {
								const slider = page.getByLabel('Write observation');
								const entry = page.locator('.operator-replay code').last();
								expect(await slider.inputValue()).toBe('0');
								expect(await entry.innerText()).toContain('big[1103] ← 41');
								const previous = button('Previous write to this element');
								const next = button('Next write to this element');
								expect(await previous.isDisabled()).toBe(true);
								await next.click({ timeout: 4000 });
								expect(await slider.inputValue()).toBe('1');
								expect(await next.isDisabled()).toBe(true);
								await previous.click({ timeout: 4000 });
								expect(await slider.inputValue()).toBe('0');
								expect(await entry.innerText()).toContain('big[1103] ← 41');
								await slider.fill('1');
								await entry
									.filter({ hasText: 'big[1103] ← 43' })
									.waitFor({ timeout: 4000 });
							}
							const delta = name + key + ' ' + before + ' → ' + after;
							await page
								.getByText(delta, { exact: true })
								.first()
								.waitFor({ timeout: 5000 });
							const checkElement = async (value: string) => {
								const toggle = button('Load children for ' + name);
								if (await toggle.isVisible()) await toggle.click();
								if (name === 'big') {
									const range = button('Load children for [1100 … 1149]');
									await range
										.or(page.getByText(key, { exact: true }))
										.first()
										.waitFor({ timeout: 5000 });
									if (await range.isVisible()) await range.click();
								}
								const item = page
									.locator('.debug-variable-children .debug-entry')
									.filter({
										has: page.getByText(key, { exact: true })
									})
									.locator('.debug-value')
									.filter({ hasText: value });
								await item.first().waitFor({ timeout: 5000 });
							};
							await checkElement(after);
							await button('Previous Operator').click();
							await checkElement(before);
							await button('Next Operator').click();
							await checkElement(after);
							if (observed.at(-1) === 'hold(big.data()+3) → void')
								expect(
									await page.getByLabel('Write observation').inputValue()
								).toBe('0');
							edits.delete(observed.at(-1)!);
						}
						if (observed.at(-1) === 'copy.p.x=addOne(x) → 26') {
							await button('Load children for copy').click({ timeout: 4000 });
							await button('Load children for p').click({ timeout: 4000 });
							await page
								.locator(
									'.debug-variable-children .debug-variable-children .debug-value'
								)
								.filter({ hasText: /^26$/ })
								.first()
								.waitFor({ timeout: 4000 });
						}
						depth = Math.max(depth, await page.locator('.debug-frame-select').count());
						await button('Next Operator').click();
					}
					expect(depth).toBe(5);
					if (language === 'CPP') {
						expect(edits.size).toBe(0);
						expect(observed).toContain('copy.p.x=addOne(x) → 26');
						expect(
							observed.some((label) => label.includes('implicit copy constructor'))
						).toBe(true);
						expect(observed).toContain('Box → Box#1 {n=24}');
						expect(observed).toContain('make(x) → Box#1 {n=24}');
						expect(observed).toContain('a+b → Box#3 {n=25}');
						expect(observed).toContain('~Box → Box#3 {n=4}');
					}
					expect(observed).toContain('n * fact(n-1) → 24');
					expect(observed).not.toContainEqual(
						expect.stringMatching(/^(?:1\/0|\+\+old) →/)
					);
					const inc = language === 'PYTHON' ? 'x += 1 → 25' : 'x++ → 24';
					expect(observed).toContain(inc);
					for (let i = observed.length; i > observed.indexOf(inc); i--)
						await button('Previous Operator').click();
					expect(await expression.innerText()).toBe(inc);
					expect(await page.getByText('x 24 → 25', { exact: true }).isVisible()).toBe(
						true
					);
					// Monaco paints the selection on the next frame, independently
					// of the debugger label, especially after a viewport change.
					await expect
						.poll(
							() =>
								page
									.locator('.debug-current-expression')
									.allTextContents()
									.then((parts) => parts.join('').replaceAll('\u00a0', ' ')),
							{ timeout: 4000 }
						)
						.toBe(inc.split(' → ')[0]);
					if (language === 'CPP') {
						await button('Previous Operator').click();
						expect(await expression.innerText()).toBe('c[0]=4 → 4');
						expect(
							await page
								.getByText('c Box#3 {n=25} → Box#3 {n=4}', { exact: true })
								.isVisible()
						).toBe(true);
						const inside = observed.indexOf('n+b.n → 25');
						expect(inside).toBeGreaterThan(0);
						for (let i = observed.indexOf(inc) - 1; i > inside; i--)
							await button('Previous Operator').click();
						expect(await expression.innerText()).toBe('n+b.n → 25');
						await button('Step Out').click();
						expect(await expression.innerText()).toBe('a+b → Box#3 {n=25}');
					}
					await button('Stop Debug').click();
					await mode.selectOption('line');
					expect(await page.getByLabel('Operator step', { exact: true }).count()).toBe(0);
				} finally {
					await browser.close();
				}
			}
		);
	}
});
