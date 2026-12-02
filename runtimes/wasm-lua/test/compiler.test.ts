import { describe, expect, it } from 'vitest';
import { compileLua, executeBrowserLuaArtifact } from '../src/index';

describe('wasm-lua browser runtime', () => {
	it('preserves the reported line for a filename containing a colon', async () => {
		const fileName = 'src/unit:one.lua';
		const result = await compileLua({ code: 'local a=1\nlocal b=2\nlocal =', fileName });
		expect(result.diagnostics[0]).toMatchObject({ fileName, lineNumber: 3 });
	});

	it.each(['src/unit:22:test.lua', 'very-long-directory/'.repeat(4) + 'lesson.lua'])(
		'keeps location-like text in the error message for %s',
		async (fileName) => {
			const result = await compileLua({ code: "local a = 1\nlocal 'bad:99:'", fileName });
			expect(result.diagnostics[0]).toMatchObject({
				fileName,
				lineNumber: 2,
				message: expect.stringContaining('bad:99:')
			});
		}
	);

	it('compiles and executes Lua source through wasmoon', async () => {
		const compileResult = await compileLua({
			code: `
local bonus = tonumber(arg[1] or "3")
local n = tonumber(io.read("*l") or "") or 4
local function factorial(value)
  if value <= 1 then
    return 1
  end
  return value * factorial(value - 1)
end
print("factorial_plus_bonus=" .. tostring(factorial(n) + bonus))
`,
			fileName: 'main.lua'
		});

		expect(compileResult.success).toBe(true);
		expect(compileResult.artifact).toBeTruthy();
		const lifecycle: string[] = [];
		const execution = await executeBrowserLuaArtifact(compileResult.artifact!, {
			args: ['5'],
			stdin: () => '4\n',
			onReady: () => lifecycle.push('ready'),
			stdout: () => lifecycle.push('stdout')
		});

		expect(execution.exitCode).toBe(0);
		expect(execution.stdout).toContain('factorial_plus_bonus=29');
		expect(lifecycle).toEqual(['ready', 'stdout']);
	});

	it('reports syntax diagnostics without executing the program', async () => {
		const result = await compileLua({
			code: `
local function broken()
  print("missing end")
`,
			fileName: 'broken.lua'
		});

		expect(result.success).toBe(false);
		expect(result.diagnostics).toHaveLength(1);
		expect(result.diagnostics[0]).toMatchObject({
			fileName: 'broken.lua',
			severity: 'error'
		});
		expect(result.diagnostics[0].lineNumber).toBeGreaterThan(0);
		expect(result.stderr).toContain('end');
	});
});
