#!/usr/bin/env node
// Blood calls this linker (BLOOD_WASM_LD) when build.mjs builds the compiler itself for WASI.
// It adds the file calls of wasi-files.c and otherwise passes Blood's own link command through.
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const args = process.argv.slice(2);
const response = args.findIndex((arg) => arg.startsWith('@'));
const link = (values) => spawnSync('wasm-ld-18', values, { stdio: 'inherit' }).status ?? 1;
if (response < 0) process.exit(link(args));

const objects = readFileSync(args[response].slice(1), 'utf8').split(/\s+/u).filter(Boolean);
if (objects.some((name) => /['"\\]/u.test(name))) throw new Error('Quoted object path');
const directory = dirname(args[args.indexOf('-o') + 1]);

// The 64-bit release that builds the compiler defines this function with a pointer result, but
// callers expect an i64. A wasm function type must match exactly, so relink a corrected copy.
const accessor = '__b2_stage_ids_ptr';
const symbols = execFileSync('llvm-nm-18', ['-A', '--defined-only', ...objects], {
	encoding: 'utf8',
	maxBuffer: 1024 ** 3
});
const owners = symbols
	.split('\n')
	.filter((line) => line.includes(` T ${accessor}`) || line.includes(` t ${accessor}`))
	.map((line) => line.slice(0, line.indexOf(':')));
if (owners.length !== 1) throw new Error(`Expected one definition of ${accessor}`);
const ir = execFileSync('llvm-dis-18', [owners[0], '-o', '-'], { encoding: 'utf8' })
	.replace(/^\^.*\n/gmu, '')
	.replace(/^define .*@__b2_stage_ids_ptr\(\).*$/mu, `define hidden i64 @${accessor}() #0 {`)
	.replace('ret ptr @__b2_stage_ids_v1', 'ret i64 ptrtoint (ptr @__b2_stage_ids_v1 to i64)');
if (!ir.includes(`i64 @${accessor}()`) || !ir.includes('ret i64 ptrtoint'))
	throw new Error(`${accessor} changed`);
const corrected = join(directory, 'stage-ids.o');
execFileSync('llvm-as-18', ['-o', corrected], { input: ir });
objects[objects.indexOf(owners[0])] = corrected;

const inputs = join(directory, 'inputs.rsp');
writeFileSync(inputs, objects.join('\n'));
args[response] = `@${inputs}`;
// Later options win. Optimising 50 MB of bitcode again takes minutes and gains about 5% speed.
process.exit(
	link([...args, process.env.BLOOD_WASI_FILES, '--lto-O0', '-O0', '-z', 'stack-size=33554432'])
);
