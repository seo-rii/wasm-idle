// @vitest-environment node

import { addBrowserTestCookies } from '../../../scripts/browser-test-cookies.mjs';
import { createHash } from 'node:crypto';
import { afterAll, describe, expect, it, onTestFinished } from 'vitest';
import {
	chromium,
	type BrowserContext,
	type Page,
	type Worker as BrowserWorker
} from 'playwright-core';

import {
	runBrowserPreparationScripts,
	runWithBrowserProbeSessionLock,
	shouldReuseProvidedBrowserUrl,
	startBrowserPreviewServer
} from '../../../scripts/browser-preview-server.mjs';
import { resolveChromiumExecutable } from '../../../scripts/rust-browser-probe-lib.mjs';

const debugCases = [
	{
		activePath: 'main.c',
		backend: 'lldb',
		breakpointLine: 4,
		expectedOutput: 'lldb-c=73',
		expectedLocal: { name: 'value', value: '70' },
		expectedTitle: 'C · LLDB / WAMR',
		language: 'C',
		programArgs: [],
		source: `#include <stdio.h>

int main(void) {
    int value = 70;
    value += 3;
    printf("lldb-c=%d\\n", value);
    return 0;
}`,
		testId: 'c-basic'
	},
	{
		activePath: 'memory-write.c',
		backend: 'lldb',
		breakpointLine: 5,
		expectedLocal: { name: 'value', value: '70' },
		expectedMemoryInspector: { count: 4, variable: 'value' },
		expectedMemoryWrite: {
			data: [100, 0, 0, 0],
			variable: 'value'
		},
		expectedOutput: 'lldb-memory-write=103',
		expectedTitle: 'C · LLDB / WAMR',
		language: 'C',
		programArgs: [],
		source: `#include <stdio.h>

int main(void) {
    int value = 70;
    volatile int ready = value;
    value += 3;
    printf("lldb-memory-write=%d\\n", value);
    return ready == 70 ? 0 : 2;
}`,
		testId: 'c-memory-write'
	},
	{
		activePath: 'stale-generation.c',
		backend: 'lldb',
		breakpointLine: 4,
		expectedOutput: 'lldb-stale-generation=73',
		expectedLocal: { name: 'value', value: '70' },
		expectedTitle: 'C · LLDB / WAMR',
		injectStaleGeneration: true,
		language: 'C',
		programArgs: [],
		source: `#include <stdio.h>

int main(void) {
    int value = 70;
    value += 3;
    printf("lldb-stale-generation=%d\\n", value);
    return 0;
}`,
		testId: 'c-stale-generation'
	},
	{
		activePath: 'data-breakpoint.c',
		backend: 'lldb',
		breakpointLine: 5,
		expectedDataBreakpoint: {
			accessType: 'write',
			data: [73, 0, 0, 0],
			variable: 'value'
		},
		expectedLocal: { name: 'value', value: '70' },
		expectedOutput: 'lldb-data-breakpoint=73',
		expectedStoppedLine: 7,
		expectedStoppedReason: 'data breakpoint',
		expectedTitle: 'C · LLDB / WAMR',
		language: 'C',
		programArgs: [],
		source: `#include <stdio.h>

int main(void) {
    int value = 70;
    volatile int ready = value;
    value += 3;
    printf("lldb-data-breakpoint=%d\\n", value);
    return ready == 70 ? 0 : 2;
}`,
		testId: 'c-data-breakpoint'
	},
	{
		activePath: 'data-breakpoint-indexed-overlap.c',
		backend: 'lldb',
		breakpointLine: 6,
		expectedDataBreakpoint: {
			accessType: 'write',
			bytes: 1,
			data: [0, 1, 0, 0],
			initialData: [255, 0, 0, 0],
			offset: 5,
			readOffset: 4,
			variable: 'items'
		},
		expectedLocal: { name: 'ready', value: '255' },
		expectedOutput: 'lldb-data-breakpoint-indexed-overlap=256',
		expectedStoppedLine: 9,
		expectedStoppedReason: 'data breakpoint',
		expectedTitle: 'C · LLDB / WAMR',
		language: 'C',
		programArgs: [],
		source: `#include <stdio.h>

int main(void) {
    int items[3] = {11, 255, 22};
    volatile int ready = items[1];
    volatile int armed = ready;
    items[1] = ready;
    items[1] += 1;
    printf("lldb-data-breakpoint-indexed-overlap=%d\\n", items[1]);
    return ready == 255 && armed == 255 ? 0 : 2;
}`,
		testId: 'c-data-breakpoint-indexed-overlap'
	},
	{
		activePath: 'worker-crash.c',
		backend: 'lldb',
		breakpointLine: 4,
		expectedLocal: { name: 'value', value: '70' },
		expectedOutput: 'lldb-worker-recovery=73',
		expectedTitle: 'C · LLDB / WAMR',
		language: 'C',
		programArgs: [],
		source: `#include <stdio.h>

int main(void) {
    int value = 70;
    value += 3;
    printf("lldb-worker-recovery=%d\\n", value);
    return 0;
}`,
		testId: 'c-worker-crash',
		workerFailures: ['target', 'lldb'] as const
	},
	{
		activePath: 'streaming-stdin.c',
		backend: 'lldb',
		breakpointLine: 4,
		expectedLocal: { name: 'value', value: '0' },
		expectedOutput: 'lldb-input=73',
		expectedPrompt: 'lldb-input? ',
		expectedTitle: 'C · LLDB / WAMR',
		language: 'C',
		programArgs: [],
		source: `#include <stdio.h>

int main(void) {
    int value = 0;
    printf("lldb-input? ");
    fflush(stdout);
    if (scanf("%d", &value) != 1) {
        return 2;
    }
    printf("lldb-input=%d\\n", value);
    return 0;
}`,
		stdinAfterPrompt: '73\n',
		testId: 'c-streaming-stdin'
	},
	{
		activePath: 'stdin-step.c',
		backend: 'lldb',
		breakpointLine: 8,
		expectedLocal: { name: 'first', value: '0' },
		expectedOutput: 'lldb-stdin-sum=73',
		expectedTitle: 'C · LLDB / WAMR',
		language: 'C',
		programArgs: [],
		keyboardStdin: { nextLine: 9 },
		source: `#include <stdio.h>

int main(void) {
    int first = 0;
    int second = 0;
    printf("lldb-first? ");
    fflush(stdout);
    if (scanf("%d", &first) != 1) return 2;
    printf("lldb-first=%d\\n", first);
    printf("lldb-second? ");
    fflush(stdout);
    if (scanf("%d", &second) != 1) return 3;
    printf("lldb-stdin-sum=%d\\n", first + second);
    return 0;
}`,
		testId: 'c-stdin-step'
	},
	{
		activePath: 'stdin-step.cpp',
		backend: 'lldb',
		breakpointLine: 7,
		expectedLocal: { name: 'first', value: '0' },
		expectedOutput: 'lldb-stdin-sum=73',
		expectedTitle: 'C++ · LLDB / WAMR',
		language: 'CPP',
		programArgs: [],
		keyboardStdin: { nextLine: 8 },
		source: `#include <iostream>

int main() {
    int first = 0;
    int second = 0;
    std::cout << "lldb-first? " << std::flush;
    if (!(std::cin >> first)) return 2;
    std::cout << "lldb-first=" << first << '\\n';
    std::cout << "lldb-second? " << std::flush;
    if (!(std::cin >> second)) return 3;
    std::cout << "lldb-stdin-sum=" << first + second << '\\n';
    return 0;
}`,
		testId: 'cpp-stdin-step'
	},
	{
		activePath: 'stdin-readv.c',
		backend: 'lldb',
		breakpointLine: 10,
		expectedOutput: 'lldb-readv=3,3',
		expectedTitle: 'C · LLDB / WAMR',
		language: 'C',
		programArgs: [],
		keyboardStdin: { nextLine: 11 },
		source: `#include <stdio.h>
#include <__struct_iovec.h>
extern unsigned short __wasi_fd_read(unsigned int, const struct iovec *, size_t, size_t *);
int main(void) {
    char first[3] = {0};
    char overflow[8] = {0};
    struct iovec vectors[2] = {{first, sizeof(first)}, {overflow, sizeof(overflow)}}; size_t firstCount = 0, secondCount = 0;
    printf("lldb-first? ");
    fflush(stdout);
    if (__wasi_fd_read(0, vectors, 2, &firstCount) != 0) return 5;
    if (firstCount != 3 || first[0] != '3' || first[1] != '5' || first[2] != '\\n') return 2;
    printf("lldb-first=%c%c\\n", first[0], first[1]);
    printf("lldb-second? ");
    fflush(stdout);
    if (__wasi_fd_read(0, vectors, 2, &secondCount) != 0) return 6;
    if (secondCount != 3 || first[0] != '3' || first[1] != '8' || first[2] != '\\n') return 3;
    for (int index = 0; index < 8; index++) if (overflow[index] != 0) return 4;
    printf("lldb-readv=%d,%d\\n", (int)firstCount, (int)secondCount);
    return 0;
}`,
		testId: 'c-stdin-readv'
	},
	{
		activePath: 'wasi-file.c',
		backend: 'lldb',
		breakpointLine: 4,
		expectedLocal: { name: 'value', value: '0' },
		expectedOutput: 'lldb-file=73',
		expectedTitle: 'C · LLDB / WAMR',
		language: 'C',
		programArgs: [],
		source: `#include <stdio.h>

int main(void) {
    int value = 0;
    FILE *file = fopen("/workspace/data/input.txt", "r");
    if (!file) {
        printf("lldb-file=missing\\n");
        return 0;
    }
    fscanf(file, "%d", &value);
    fclose(file);
    printf("lldb-file=%d\\n", value);
    return 0;
}`,
		testId: 'c-wasi-file',
		workspaceFiles: [{ path: 'data/input.txt', content: '73\n' }]
	},
	{
		activePath: 'source-entry.cpp',
		backend: 'lldb',
		breakpointLine: null,
		expectedSourceEntry: { line: 9, nextLine: 10, stepInLine: 3, bodyLine: 4 },
		expectedOutput: 'lldb-cpp-entry=73',
		expectedLocal: { name: 'doubled', value: '70' },
		expectedTitle: 'C++ · LLDB / WAMR',
		language: 'CPP',
		programArgs: [],
		source: `#include <cstdio>

int calculate(int value) {
    int doubled = value * 2;
    return doubled + 3;
}

int main() {
    int value = 35;
    int result = calculate(value);
    std::printf("lldb-cpp-entry=%d\\n", result);
    return 0;
}`,
		testId: 'cpp-source-entry'
	},
	{
		activePath: 'main.cpp',
		backend: 'lldb',
		breakpointLine: 16,
		expectedWatch: { expression: 'pair.first', value: '35' },
		expectedVariableTrees: [
			{
				parent: 'pair',
				variables: [
					{ name: 'first', value: '35' },
					{ name: 'second', value: '38' }
				]
			},
			{
				parent: 'pair_ptr',
				variables: [
					{ name: 'first', value: '35' },
					{ name: 'second', value: '38' }
				]
			}
		],
		expectedOutput: 'lldb-cpp=73',
		expectedLocal: { name: 'result', value: '73' },
		expectedTitle: 'C++ · LLDB / WAMR',
		language: 'CPP',
		programArgs: [],
		source: `#include <cstdio>

struct Pair {
    int first;
    int second;
};

int calculate(int value) {
    int doubled = value * 2;
    return doubled + 3;
}

int main() {
    Pair pair{35, 38};
    Pair *pair_ptr = &pair;
    int result = calculate(pair_ptr->first);
		std::printf("lldb-cpp=%d\\n", result);
		return 0;
}`,
		testId: 'cpp-composite'
	},
	{
		activePath: 'stl.cpp',
		backend: 'lldb',
		breakpointLine: 11,
		expectedWatch: { expression: 'labels[1].second', value: '"two"' },
		expectedVariableTrees: [
			{
				parent: 'values',
				variables: [
					{ name: '[0]', value: '2' },
					{ name: '[1]', value: '4' },
					{ name: '[2]', value: '6' }
				]
			},
			{
				parent: 'unique',
				variables: [
					{ name: '[0]', value: '1' },
					{ name: '[1]', value: '2' },
					{ name: '[2]', value: '3' }
				]
			}
		],
		expectedPersistentVariable: 'values',
		expectedOutput: 'lldb-stl=9',
		expectedLocal: { name: 'ready', value: '4' },
		expectedTitle: 'C++ · LLDB / WAMR',
		language: 'CPP',
		programArgs: [],
		source: `#include <vector>
#include <map>
#include <set>
#include <string>
#include <cstdio>
int main() {
    std::vector<int> values{2, 4, 6};
    std::set<int> unique{3, 1, 2};
    std::map<int, std::string> labels{{1, "one"}, {2, "two"}};
    int ready = values[1];
    std::printf("lldb-stl=%d\\n", ready + int(unique.size()) + int(labels.size()));
    values[1] += 1;
    std::printf("lldb-stl-changed=%d\\n", values[1]);
    return 0;
}`,
		testId: 'cpp-stl-values'
	},
	{
		activePath: 'data-breakpoint.cpp',
		backend: 'lldb',
		breakpointLine: 5,
		expectedDataBreakpoint: {
			accessType: 'readWrite',
			data: [73, 0, 0, 0],
			variable: 'value'
		},
		expectedLocal: { name: 'value', value: '70' },
		expectedOutput: 'lldb-cpp-data-breakpoint=73',
		expectedStoppedLine: 7,
		expectedStoppedReason: 'data breakpoint',
		expectedTitle: 'C++ · LLDB / WAMR',
		language: 'CPP',
		programArgs: [],
		source: `#include <cstdio>

int main() {
    int value = 70;
    volatile int ready = value;
    value = 73;
    std::printf("lldb-cpp-data-breakpoint=%d\\n", value);
    return ready == 70 ? 0 : 2;
}`,
		testId: 'cpp-data-breakpoint'
	},
	{
		activePath: 'memory-write.cpp',
		backend: 'lldb',
		breakpointLine: 5,
		expectedLocal: { name: 'value', value: '70' },
		expectedMemoryWrite: {
			data: [100, 0, 0, 0],
			variable: 'value'
		},
		expectedOutput: 'lldb-cpp-memory-write=103',
		expectedTitle: 'C++ · LLDB / WAMR',
		language: 'CPP',
		programArgs: [],
		source: `#include <cstdio>

int main() {
    int value = 70;
    volatile int ready = value;
    value += 3;
    std::printf("lldb-cpp-memory-write=%d\\n", value);
    return ready == 70 ? 0 : 2;
}`,
		testId: 'cpp-memory-write'
	},
	{
		activePath: 'deep-stack.c',
		backend: 'lldb',
		breakpointLine: 6,
		expectedDeepStack: true,
		expectedLocal: { name: 'depth', value: '0' },
		expectedOutput: 'lldb-deep-stack=7263',
		expectedTitle: 'C · LLDB / WAMR',
		language: 'C',
		programArgs: [],
		source: `#include <stdio.h>

__attribute__((noinline)) int descend(int depth) {
    volatile int value = depth;
    if (depth > 0) return value + descend(depth - 1);
    value += 1;
    value += 2;
    return value;
}
int main(void) {
    int result = descend(120);
    printf("lldb-deep-stack=%d\\n", result);
    return result == 7263 ? 0 : 2;
}`,
		testId: 'c-deep-stack'
	},
	{
		activePath: 'array-pagination.c',
		backend: 'lldb',
		breakpointLine: 7,
		expectedArrayPageSize: 50,
		expectedLocal: { name: 'ready', value: '0' },
		expectedOutput: 'lldb-array-pagination=1098',
		expectedTitle: 'C · LLDB / WAMR',
		language: 'C',
		programArgs: [],
		source: `#include <stdio.h>

int main(void) {
    int values[1000];
    for (int i = 0; i < 1000; ++i) values[i] = i;
    volatile int ready = values[0];
    ready += 1;
    values[0] = ready;
    printf("lldb-array-pagination=%d\\n", values[49] + values[50] + values[999]);
    return ready == 1 ? 0 : 2;
}`,
		testId: 'c-array-pagination'
	},
	{
		activePath: 'buffered-output.c',
		backend: 'lldb',
		breakpointLine: 7,
		expectedBufferedOutputBytes: 65_536,
		expectedLocal: { name: 'value', value: '0' },
		expectedOutput: 'lldb-buffered-output=73',
		expectedTitle: 'C · LLDB / WAMR',
		language: 'C',
		programArgs: [],
		source: `#include <stdio.h>

int main(void) {
    static char block[65536];
    for (unsigned int i = 0; i < sizeof(block); ++i) block[i] = 'A' + i % 26;
    int value = 0;
    fputs("lldb-buffer-begin\\n", stdout);
    if (fwrite(block, 1, sizeof(block), stdout) != sizeof(block)) return 2;
    fputs("\\nlldb-buffer-end\\n", stdout); fflush(stdout);
    fputs("lldb-buffer-stderr\\n", stderr);
    fputs("lldb-buffer-input? ", stdout); fflush(stdout);
    if (scanf("%d", &value) != 1) return 3;
    printf("\\nlldb-buffered-output=%d\\n", value);
    return value == 73 ? 0 : 4;
}`,
		testId: 'c-buffered-output'
	},
	{
		activePath: 'recursive.c',
		backend: 'lldb',
		breakpointLine: 6,
		expectedFrameLocals: [
			{ name: 'n', value: '1' },
			{ name: 'n', value: '2' },
			{ name: 'n', value: '3' }
		],
		expectedLocal: { name: 'doubled', value: '2' },
		expectedOutput: 'lldb-recursive=12',
		expectedTitle: 'C · LLDB / WAMR',
		language: 'C',
		programArgs: [],
		source: `#include <stdio.h>

__attribute__((noinline)) int recurse(int n) {
    int doubled = n * 2;
    if (n == 1) {
        volatile int stop = doubled;
        return stop;
    }
    return doubled + recurse(n - 1);
}

int main(void) {
    int result = recurse(3);
    printf("lldb-recursive=%d\\n", result);
    return 0;
}`,
		testId: 'c-recursive-frames'
	},
	{
		activePath: 'multi-main.c',
		backend: 'lldb',
		breakpointLine: 3,
		breakpointSourcePath: 'helper.c',
		expectedLocal: { name: 'value', value: '70' },
		expectedOutput: 'lldb-multifile=73',
		expectedPausedLine: 4,
		expectedTitle: 'C · LLDB / WAMR',
		language: 'C',
		programArgs: [],
		source: `#include <stdio.h>
#include "helper.h"

int main(void) {
    int value = add_three(70);
    printf("lldb-multifile=%d\\n", value);
    return 0;
}`,
		testId: 'c-multifile-source-revision',
		workspaceFiles: [
			{
				path: 'helper.h',
				content: `#pragma once
int add_three(int value);`
			},
			{
				path: 'helper.c',
				content: `#include "helper.h"

__attribute__((noinline)) int add_three(int value) {
    int result = value + 3;
    return result;
}`
			}
		]
	},
	{
		activePath: 'trap.c',
		backend: 'lldb',
		breakpointLine: 2,
		expectedLocal: { name: 'value', value: '73' },
		expectedStoppedReason: 'exception',
		expectedTitle: 'C · LLDB / WAMR',
		language: 'C',
		programArgs: [],
		source: `int main(void) {
    int value = 73;
    __builtin_trap();
    return value;
}`,
		testId: 'c-trap'
	},
	{
		activePath: 'interrupt.c',
		afterContinue: 'pause',
		backend: 'lldb',
		breakpointLine: 2,
		expectedLocal: { name: 'value', value: '0' },
		expectedStoppedReason: 'pause',
		expectedTitle: 'C · LLDB / WAMR',
		language: 'C',
		programArgs: [],
		source: `int main(void) {
    volatile int value = 0;
    for (;;) {
        value += 1;
    }
}`,
		testId: 'c-interrupt'
	},
	{
		activePath: 'transport-saturation.c',
		backend: 'lldb',
		breakpointLine: 9,
		expectedLocal: { name: 'value', value: '0' },
		expectedTitle: 'C · LLDB / WAMR',
		language: 'C',
		programArgs: [],
		recoveryOutput: 'lldb-transport-recovery=73',
		recoverySource: `#include <stdio.h>

int main(void) {
    int value = 73;
    printf("lldb-transport-recovery=%d\\n", value);
    return 0;
}`,
		source: `#include <stdio.h>
#include <string.h>

int main(void) {
    setvbuf(stdout, NULL, _IONBF, 0);
    setvbuf(stderr, NULL, _IONBF, 0);
    char chunk[16384];
    memset(chunk, 'x', sizeof(chunk));
    volatile int value = 0;
    if (getchar() != 's') return 2;
    // Fill both 256 KiB rings while keeping total output below the 1 MiB limit.
    for (int block = 0; block < 24; block += 1) {
        fwrite(chunk, 1, sizeof(chunk), stdout);
        fwrite(chunk, 1, sizeof(chunk), stderr);
        value += 1;
    }
    for (;;) {
        value += 1;
    }
}`,
		testId: 'c-transport-saturation',
		transportStress: 'output'
	},
	{
		activePath: 'blocked-stdin.c',
		backend: 'lldb',
		breakpointLine: 4,
		expectedLocal: { name: 'value', value: '0' },
		expectedPrompt: 'lldb-blocked-input? ',
		expectedAfterInputOutput: 'lldb-blocked-input=73',
		expectedTitle: 'C · LLDB / WAMR',
		language: 'C',
		programArgs: [],
		recoveryOutput: 'lldb-stdin-recovery=73',
		recoverySource: `#include <stdio.h>

int main(void) {
    int value = 73;
    printf("lldb-stdin-recovery=%d\\n", value);
    return 0;
}`,
		source: `#include <stdio.h>

int main(void) {
    int value = 0;
    printf("lldb-blocked-input? ");
    fflush(stdout);
    if (scanf("%d", &value) != 1) {
        return 2;
    }
    printf("lldb-blocked-input=%d\\n", value);
    fflush(stdout);
    volatile int keepRunning = 1;
    while (keepRunning) {}
    return value;
}`,
		testId: 'c-blocked-stdin',
		transportStress: 'stdin'
	},
	{
		activePath: 'disconnect.c',
		afterContinue: 'disconnect',
		backend: 'lldb',
		breakpointLine: 2,
		expectedLocal: { name: 'value', value: '0' },
		expectedTitle: 'C · LLDB / WAMR',
		language: 'C',
		programArgs: [],
		source: `int main(void) {
    volatile int value = 0;
    for (;;) {
        value += 1;
    }
}`,
		testId: 'c-disconnect'
	},
	{
		activePath: 'relaunch.c',
		afterContinue: 'relaunch',
		backend: 'lldb',
		breakpointLine: 2,
		expectedLocal: { name: 'value', value: '0' },
		expectedTitle: 'C · LLDB / WAMR',
		language: 'C',
		programArgs: [],
		repeatCount: 3,
		source: `int main(void) {
    volatile int value = 0;
    for (;;) {
        value += 1;
    }
}`,
		testId: 'c-relaunch'
	},
	{
		activePath: 'manifest-fallback.c',
		backend: 'trace',
		expectedFallbackWarning: 'Unable to load the LLDB runtime manifest (404).',
		expectedNoDebugWorkers: true,
		expectedOutput: 'trace-manifest-fallback=73',
		language: 'C',
		missingDebugResource: 'runtime-manifest.v2.json',
		programArgs: [],
		source: `#include <stdio.h>

int main(void) {
    int value = 73;
    printf("trace-manifest-fallback=%d\\n", value);
    return 0;
}`,
		testId: 'c-manifest-fallback'
	},
	{
		activePath: 'asset-session-failure.c',
		backend: 'lldb',
		breakpointLine: 4,
		expectedNoDebugWorkers: true,
		expectedSessionFailure: 'Unable to load LLDB WebAssembly debug asset (404)',
		expectedTitle: 'C · LLDB / WAMR',
		forbiddenOutput: 'late-asset-must-not-run=73',
		language: 'C',
		missingDebugResource: 'debug/lldb-web-dap.wasm',
		programArgs: [],
		source: `#include <stdio.h>

int main(void) {
    int value = 73;
    printf("late-asset-must-not-run=%d\\n", value);
    return 0;
}`,
		testId: 'c-asset-session-failure'
	},
	{
		activePath: 'solution.rs',
		backend: 'lldb',
		breakpointLine: 2,
		expectedOutput: 'lldb-rust=73:browser-arg',
		expectedLocal: { name: 'value', value: '70' },
		expectedTitle: 'Rust · LLDB / WAMR',
		language: 'RUST',
		programArgs: ['browser-arg'],
		source: `fn main() {
    let mut value = 70;
    value += 3;
    let argument = std::env::args().nth(1).unwrap_or_else(|| "missing".to_owned());
    println!("lldb-rust={value}:{argument}");
}`,
		testId: 'rust-basic'
	},
	{
		activePath: 'data-breakpoint.rs',
		backend: 'lldb',
		breakpointLine: 3,
		expectedDataBreakpoint: {
			accessType: 'read',
			data: [70, 0, 0, 0],
			variable: 'value'
		},
		expectedLocal: { name: 'value', value: '70' },
		expectedOutput: 'lldb-rust-data-breakpoint=73',
		expectedStoppedLine: 4,
		expectedStoppedReason: 'data breakpoint',
		expectedTitle: 'Rust · LLDB / WAMR',
		language: 'RUST',
		programArgs: [],
		source: `fn main() {
    let mut value: i32 = 70;
    let ready = value;
    value += 3;
    println!("lldb-rust-data-breakpoint={value}");
    assert_eq!(ready, 70);
}`,
		testId: 'rust-data-breakpoint'
	},
	{
		activePath: 'memory-write.rs',
		backend: 'lldb',
		breakpointLine: 3,
		expectedLocal: { name: 'value', value: '70' },
		expectedMemoryWrite: {
			data: [100, 0, 0, 0],
			variable: 'value'
		},
		expectedOutput: 'lldb-rust-memory-write=103',
		expectedTitle: 'Rust · LLDB / WAMR',
		language: 'RUST',
		programArgs: [],
		source: `fn main() {
    let mut value: i32 = 70;
    let ready = value;
    value += 3;
    println!("lldb-rust-memory-write={value}");
    assert!(ready >= 0);
}`,
		testId: 'rust-memory-write'
	},
	{
		activePath: 'composite.rs',
		backend: 'lldb',
		breakpointLine: 15,
		expectedLocal: { name: 'result', value: '73' },
		expectedOutput: 'lldb-rust-composite=73:73',
		expectedTitle: 'Rust · LLDB / WAMR',
		expectedVariableTrees: [
			{
				parent: 'pair',
				variables: [
					{ name: 'first', value: '35' },
					{ name: 'second', value: '38' }
				]
			}
		],
		expectedVariableValueIncludes: [{ name: 'marker', value: 'Ready' }],
		language: 'RUST',
		programArgs: [],
		source: `#[derive(Copy, Clone)]
struct Pair {
    first: i32,
    second: i32,
}

#[repr(i32)]
enum Marker {
    Ready = 73,
}

fn main() {
    let pair = Pair { first: 35, second: 38 };
    let marker = Marker::Ready;
    let result = pair.first + pair.second;
    println!("lldb-rust-composite={result}:{}", marker as i32);
}`,
		testId: 'rust-composite-types'
	},
	{
		activePath: 'recursive.rs',
		backend: 'lldb',
		breakpointLine: 6,
		expectedFrameFunction: 'recurse',
		expectedFrameLocals: [
			{ name: 'n', value: '1' },
			{ name: 'n', value: '2' },
			{ name: 'n', value: '3' }
		],
		expectedLocal: { name: 'n', value: '1' },
		expectedOutput: 'lldb-rust-recursive=12',
		expectedTitle: 'Rust · LLDB / WAMR',
		language: 'RUST',
		programArgs: [],
		source: `#[inline(never)]
fn recurse(n: i32) -> i32 {
    let doubled = n * 2;
    if n == 1 {
        let stop = doubled;
        return std::hint::black_box(stop);
    }
    doubled + recurse(n - 1)
}

fn main() {
    let result = recurse(3);
    println!("lldb-rust-recursive={result}");
}`,
		testId: 'rust-recursive-frames'
	},
	{
		activePath: 'panic.rs',
		backend: 'lldb',
		breakpointLine: 2,
		expectedLocal: { name: 'value', value: '73' },
		expectedOutput: 'lldb-rust-panic=73',
		expectedStoppedLine: null,
		expectedStoppedReason: 'exception',
		expectedTitle: 'Rust · LLDB / WAMR',
		expectScopesAtStop: false,
		language: 'RUST',
		programArgs: [],
		source: `fn main() {
    let value = 73;
    panic!("lldb-rust-panic={value}");
}`,
		testId: 'rust-panic'
	},
	{
		activePath: 'main.m',
		backend: 'trace',
		expectedOutput: 'trace-objectivec=73',
		language: 'OBJC',
		programArgs: [],
		source: `#include <stdio.h>
#include <objc/runtime.h>

__attribute__((objc_root_class))
@interface TraceValue {
    Class isa;
}
- (int)value;
@end

@implementation TraceValue
- (int)value {
    return 73;
}
@end

int main(void) {
    id value = class_createInstance(objc_getClass("TraceValue"), 0);
    int result = [value value];
    printf("trace-objectivec=%d\\n", result);
    return 0;
}`
	},
	{
		activePath: 'foundation.m',
		backend: 'trace',
		expectedOutput: 'trace-foundation=73',
		language: 'OBJC',
		programArgs: [],
		source: `#include <stdio.h>
#import <Foundation/NSString.h>

int main(void) {
    int result = 73;
    NSString *label = @"trace-foundation";
    printf("%s=%d\\n", [label UTF8String], result);
    return 0;
}`
	}
] as const;

const requestedDebugLanguages = new Set(
	(process.env.WASM_IDLE_DEBUG_BROWSER_LANGUAGES || '')
		.split(',')
		.map((value) => value.trim().toUpperCase())
		.filter(Boolean)
);
const requestedDebugCases = new Set(
	(process.env.WASM_IDLE_DEBUG_BROWSER_CASES || '')
		.split(',')
		.map((value) => value.trim())
		.filter(Boolean)
);
const knownDebugCaseIds = new Set<string>(
	debugCases.flatMap((testCase) => ('testId' in testCase ? [testCase.testId] : []))
);
const unknownRequestedDebugCases = [...requestedDebugCases].filter(
	(testId) => !knownDebugCaseIds.has(testId)
);
if (unknownRequestedDebugCases.length) {
	throw new Error(
		`Unknown WASM_IDLE_DEBUG_BROWSER_CASES selection: ${unknownRequestedDebugCases.join(', ')}`
	);
}
const activeDebugCases = debugCases.filter(
	(testCase) =>
		(!requestedDebugLanguages.size || requestedDebugLanguages.has(testCase.language)) &&
		(!requestedDebugCases.size ||
			('testId' in testCase && requestedDebugCases.has(testCase.testId)))
);
const requireLldbDebug = process.env.WASM_IDLE_REQUIRE_LLDB_DEBUG === '1';
const requiredLldbAssets = [
	'runtime-manifest.v2.json',
	'debug/lldb-web-dap.js',
	'debug/lldb-web-dap.wasm',
	'debug/lldb-web-dap.pthread.mjs',
	'debug/wamr-debug.js',
	'debug/wamr-debug.wasm',
	'debug/wamr-debug.worker.mjs'
] as const;

let previewServerPromise: ReturnType<typeof startBrowserPreviewServer> | null = null;

afterAll(async () => {
	const previewServer = await previewServerPromise?.catch(() => null);
	await previewServer?.close();
});

async function prepareDebugBrowserContext(context: BrowserContext, browserUrl: string) {
	await addBrowserTestCookies(context, browserUrl);
	// The external icon stylesheet can block the inline app bootstrap and SW
	// registration, so keep debugger startup independent of font delivery.
	await context.route(/^https:\/\/fonts\.googleapis\.com\/css2(?:\?.*)?$/u, (route) =>
		route.fulfill({ status: 200, contentType: 'text/css', body: '' })
	);
}

function installMissingDebugResource(resourcePath: string) {
	const nativeFetch = globalThis.fetch.bind(globalThis);
	(globalThis as any).__wasmIdleMissingDebugResourceRequests = 0;
	Object.defineProperty(globalThis, 'fetch', {
		configurable: true,
		value: (input: URL | RequestInfo, init?: RequestInit): Promise<Response> => {
			const url =
				input instanceof URL
					? input
					: new URL(typeof input === 'string' ? input : input.url, location.href);
			if (url.pathname.endsWith(`/${resourcePath}`)) {
				(globalThis as any).__wasmIdleMissingDebugResourceRequests += 1;
				return Promise.resolve(
					new Response('missing debug runtime resource fixture', { status: 404 })
				);
			}
			return nativeFetch(input, init);
		},
		writable: true
	});
}

async function installOwnerDebugTransportProbe(worker: BrowserWorker) {
	await worker.evaluate(() => {
		type Descriptor = { control: SharedArrayBuffer; data: SharedArrayBuffer };
		const descriptors = new Map<
			'stdin' | 'rspInput' | 'dapOutput' | 'stdout' | 'stderr',
			Descriptor
		>();
		let sample: Array<{ name: string; descriptor: Descriptor; write: number; epoch: number }> =
			[];
		const debugWorkers = new WeakMap<Worker, 'lldb' | 'target'>();
		const currentByKind = new Map<'lldb' | 'target', Worker>();
		const linearMemory = {
			lldb: { peakBytes: 0, samples: 0 },
			target: { peakBytes: 0, samples: 0 }
		};
		let activeDebug = 0;
		let createdDebug = 0;
		let terminatedDebug = 0;
		let peakActive = 0;
		let holdOutputReads = false;
		let outputReadGate = Promise.resolve();
		let releaseOutputReads = () => {};
		const readOutputMetrics = () =>
			Object.fromEntries(
				(['stdout', 'stderr'] as const).map((name) => {
					const descriptor = descriptors.get(name);
					if (!descriptor) return [name, null];
					const control = new Int32Array(descriptor.control);
					return [
						name,
						{
							available: (Atomics.load(control, 1) - Atomics.load(control, 0)) >>> 0,
							capacity: descriptor.data.byteLength
						}
					];
				})
			);
		let pauseSaturation: ReturnType<typeof readOutputMetrics> | null = null;
		globalThis.addEventListener('message', ({ data }) => {
			if (
				holdOutputReads &&
				data?.version === 1 &&
				data.type === 'call' &&
				data.method === 'debugPause'
			) {
				pauseSaturation = readOutputMetrics();
				// A microtask can run before the production message listener. Keep
				// readers held until that listener and its DAP write have run, then
				// drain output so native fd_write can service the pending interrupt.
				setTimeout(() => {
					holdOutputReads = false;
					releaseOutputReads();
				}, 0);
			}
		});
		const atomics = Atomics as unknown as {
			waitAsync?: (...args: any[]) => { async: boolean; value: string | Promise<string> };
		};
		const waitAsync = atomics.waitAsync;
		if (waitAsync)
			atomics.waitAsync = (...args: any[]) => {
				const result = Reflect.apply(waitAsync, Atomics, args);
				const output = (['stdout', 'stderr'] as const).some(
					(name) => descriptors.get(name)?.control === args[0]?.buffer
				);
				if (!output || (!holdOutputReads && typeof result.value === 'string'))
					return result;
				return {
					async: true,
					value: Promise.resolve(result.value).then(async (status) => {
						if (holdOutputReads) await outputReadGate;
						return status;
					})
				};
			};
		const observeDebugWorker = (worker: Worker, kind: 'lldb' | 'target') => {
			if (debugWorkers.has(worker)) return;
			debugWorkers.set(worker, kind);
			currentByKind.set(kind, worker);
			activeDebug += 1;
			createdDebug += 1;
			peakActive = Math.max(peakActive, activeDebug);
			worker.addEventListener('message', ({ data }) => {
				if (
					data?.type !== 'memory' ||
					data.worker !== kind ||
					!Number.isSafeInteger(data.bytes) ||
					data.bytes <= 0
				)
					return;
				const metric = linearMemory[kind];
				metric.samples += 1;
				metric.peakBytes = Math.max(metric.peakBytes, data.bytes);
			});
		};
		const wrapConstructor = (Constructor: typeof Worker): typeof Worker =>
			new Proxy(Constructor, {
				construct(target, args, newTarget) {
					const worker = Reflect.construct(target, args, newTarget) as Worker;
					const name = args[1]?.name;
					if (name === 'wasm-lldb-debugger') observeDebugWorker(worker, 'lldb');
					if (name === 'wasm-target-debugger') observeDebugWorker(worker, 'target');
					return worker;
				}
			});
		let Constructor = wrapConstructor(Worker);
		// The owner installs ApplicationWorker and then RoutedWorker. Keep observing
		// actual constructions through both, including allocations before initialize.
		Object.defineProperty(globalThis, 'Worker', {
			configurable: true,
			get: () => Constructor,
			set: (value: typeof Worker) => {
				Constructor = wrapConstructor(value);
			}
		});
		let prototype = Worker.prototype;
		while (Object.getPrototypeOf(prototype)?.postMessage)
			prototype = Object.getPrototypeOf(prototype);
		const postMessage = prototype.postMessage;
		const terminate = prototype.terminate;
		// Container engines own their debugger Workers. Observe the native prototype
		// so the owner's ApplicationWorker/RoutedWorker constructors keep their ownership.
		prototype.postMessage = function (this: Worker, message: any, ...args: any[]) {
			const kind =
				message?.type === 'initialize-lldb'
					? 'lldb'
					: message?.type === 'initialize-target'
						? 'target'
						: undefined;
			if (kind) observeDebugWorker(this, kind);
			if (message?.type === 'initialize-target') {
				for (const name of ['stdin', 'rspInput', 'stdout', 'stderr'] as const) {
					if (
						message[name]?.control instanceof SharedArrayBuffer &&
						message[name]?.data instanceof SharedArrayBuffer
					)
						descriptors.set(name, message[name]);
				}
			}
			if (
				message?.type === 'initialize-lldb' &&
				message.dapOutput?.control instanceof SharedArrayBuffer &&
				message.dapOutput?.data instanceof SharedArrayBuffer
			)
				descriptors.set('dapOutput', message.dapOutput);
			return Reflect.apply(postMessage, this, [message, ...args]);
		};
		prototype.terminate = function (this: Worker) {
			const kind = debugWorkers.get(this);
			if (debugWorkers.delete(this)) {
				activeDebug -= 1;
				terminatedDebug += 1;
			}
			if (kind && currentByKind.get(kind) === this) currentByKind.delete(kind);
			return Reflect.apply(terminate, this, []);
		};
		Object.defineProperty(globalThis, '__wasmIdleOwnerDebugTransport', {
			value: {
				async saturateOutput(durationMs: number) {
					if (!waitAsync) throw new Error('Output saturation requires Atomics.waitAsync');
					if (!Number.isFinite(durationMs) || durationMs < 0) return null;
					const stdin = descriptors.get('stdin');
					if (!stdin) return null;
					const header = new Int32Array(stdin.control);
					const write = Atomics.load(header, 1) >>> 0;
					if (write !== Atomics.load(header, 0) >>> 0) return null;
					// Hold only the real output readers, leaving DAP/RSP and the owner
					// request loop free to process the document's actual Pause request.
					holdOutputReads = true;
					pauseSaturation = null;
					outputReadGate = new Promise<void>((resolve) => {
						releaseOutputReads = resolve;
					});
					new Uint8Array(stdin.data)[write & (stdin.data.byteLength - 1)] =
						's'.charCodeAt(0);
					Atomics.store(header, 1, (write + 1) | 0);
					Atomics.add(header, 3, 1);
					Atomics.notify(header, 3);
					await new Promise((resolve) => setTimeout(resolve, durationMs));
					return readOutputMetrics();
				},
				pauseSaturation() {
					return pauseSaturation;
				},
				releaseOutputReads() {
					holdOutputReads = false;
					releaseOutputReads();
				},
				injectStaleGeneration() {
					const lldb = currentByKind.get('lldb');
					const target = currentByKind.get('target');
					if (!lldb || !target) return false;
					const generation = `wasm-debug-stale-${Date.now().toString(36)}`;
					lldb.postMessage({ type: 'dispose', generation });
					target.postMessage({ type: 'interrupt-target', generation });
					target.postMessage({ type: 'dispose', generation });
					lldb.dispatchEvent(
						new MessageEvent('message', {
							data: {
								type: 'error',
								worker: 'lldb',
								message: 'stale-generation-lldb-error',
								generation
							}
						})
					);
					for (const data of [
						{
							type: 'output',
							channel: 'stdout',
							data: 'stale-generation-output',
							generation
						},
						{
							type: 'error',
							worker: 'target',
							message: 'stale-generation-target-error',
							generation
						},
						{ type: 'exit', exitCode: 91, generation }
					])
						target.dispatchEvent(new MessageEvent('message', { data }));
					return true;
				},
				terminateWorker(kind: 'lldb' | 'target') {
					const worker = currentByKind.get(kind);
					if (!worker) return false;
					worker.dispatchEvent(
						new ErrorEvent('error', {
							message: `injected ${kind} debug worker crash`
						})
					);
					worker.terminate();
					return true;
				},
				saturationState() {
					return {
						holdOutputReads,
						atPause: pauseSaturation,
						output: readOutputMetrics()
					};
				},
				metrics() {
					return {
						activeDebug,
						createdDebug,
						terminatedDebug,
						peakActive,
						linearMemory: {
							lldb: { ...linearMemory.lldb },
							target: { ...linearMemory.target }
						}
					};
				},
				begin() {
					sample = [];
					for (const name of ['rspInput', 'dapOutput', 'stdout', 'stderr'] as const) {
						const descriptor = descriptors.get(name);
						if (!descriptor) return false;
						const header = new Int32Array(descriptor.control);
						sample.push({
							name,
							descriptor,
							write: Atomics.load(header, 1) >>> 0,
							epoch: Atomics.load(header, 3) >>> 0
						});
					}
					return true;
				},
				read() {
					return Object.fromEntries(
						sample.map(({ name, descriptor, write, epoch }) => {
							const header = new Int32Array(descriptor.control);
							const bytes = (Atomics.load(header, 1) - write) >>> 0;
							const capacity = descriptor.data.byteLength;
							const captureText = name === 'rspInput' || name === 'dapOutput';
							const overrun = captureText && bytes > capacity;
							let text = '';
							if (captureText && !overrun) {
								const ring = new Uint8Array(descriptor.data);
								const copy = new Uint8Array(bytes);
								for (let i = 0; i < bytes; i++)
									copy[i] = ring[(write + i) & (capacity - 1)];
								text = new TextDecoder().decode(copy);
							}
							return [
								name,
								{
									bytes,
									capacity,
									overrun,
									text,
									notifications: (Atomics.load(header, 3) - epoch) >>> 0
								}
							];
						})
					);
				}
			}
		});
	});
}

async function ensureSharedBrowserPage(page: Page, browserUrl: string) {
	await page.goto(browserUrl, { waitUntil: 'domcontentloaded' });
	let lastState:
		| {
				crossOriginIsolated: boolean;
				serviceWorkerControlled: boolean;
				sharedArrayBuffer: boolean;
		  }
		| undefined;
	for (let attempt = 0; attempt < 80; attempt += 1) {
		try {
			lastState = await page.evaluate(() => ({
				crossOriginIsolated,
				serviceWorkerControlled: !!navigator.serviceWorker?.controller,
				sharedArrayBuffer: typeof SharedArrayBuffer !== 'undefined'
			}));
		} catch (error) {
			if (!String(error).includes('Execution context was destroyed')) throw error;
			await page.waitForLoadState('domcontentloaded').catch(() => {});
			continue;
		}
		if (
			lastState.crossOriginIsolated &&
			lastState.serviceWorkerControlled &&
			lastState.sharedArrayBuffer
		) {
			return lastState;
		}
		await page.waitForTimeout(250);
	}
	const navigationStates = await page
		.evaluate(() =>
			JSON.parse(sessionStorage.getItem('wasm-idle:test:isolation-navigations') || '[]')
		)
		.catch(() => []);
	throw new Error(
		`Debug browser test requires a cross-origin-isolated service worker page: ${JSON.stringify({
			lastState,
			navigationStates,
			url: page.url()
		})}`
	);
}

async function verifyPagesIsolationBootstrap(page: Page, browserUrl: string) {
	let initialDocumentHeadersStripped = false;
	await page.addInitScript(() => {
		const key = 'wasm-idle:test:isolation-navigations';
		const previous = JSON.parse(sessionStorage.getItem(key) || '[]') as unknown[];
		const navigation = performance.getEntriesByType(
			'navigation'
		)[0] as PerformanceNavigationTiming;
		previous.push({
			controller: !!navigator.serviceWorker?.controller,
			crossOriginIsolated,
			type: navigation?.type
		});
		sessionStorage.setItem(key, JSON.stringify(previous));
	});
	await page.route(
		browserUrl,
		async (route) => {
			const response = await route.fetch();
			const headers = response.headers();
			delete headers['cross-origin-embedder-policy'];
			delete headers['cross-origin-opener-policy'];
			delete headers['cross-origin-resource-policy'];
			initialDocumentHeadersStripped = true;
			await route.fulfill({ response, headers });
		},
		{ times: 1 }
	);

	const state = await ensureSharedBrowserPage(page, browserUrl);
	const navigationStates = await page.evaluate(() =>
		JSON.parse(sessionStorage.getItem('wasm-idle:test:isolation-navigations') || '[]')
	);
	console.info(`[wasm-idle:coi-bootstrap] ${JSON.stringify(navigationStates)}`);
	expect(initialDocumentHeadersStripped).toBe(true);
	expect(navigationStates).toEqual([
		{ controller: false, crossOriginIsolated: false, type: 'navigate' },
		{ controller: true, crossOriginIsolated: true, type: 'reload' }
	]);
	return state;
}

async function readPausedLine(page: Page) {
	return page.evaluate(() => {
		const metric = Array.from(document.querySelectorAll('.debug-metric')).find(
			(element) => element.querySelector('span')?.textContent?.trim() === 'Line'
		);
		return metric?.querySelector('strong')?.textContent?.trim() || '';
	});
}

const sourceStepBudgetMs = 2_000;

async function waitForSourceStop(
	page: Page,
	expected: { functionName: string; line: number; sourcePath: string },
	timeoutMs = sourceStepBudgetMs
) {
	await page
		.waitForFunction(
			(expected) => {
				const state = (window as any).__wasmIdleDebug.getDebugState();
				const frame = state.callStack[0];
				return (
					state.paused &&
					frame?.functionName === expected.functionName &&
					frame?.line === expected.line &&
					frame?.sourcePath === expected.sourcePath
				);
			},
			expected,
			{ timeout: timeoutMs }
		)
		.catch(async (cause) => {
			const actual = await page.evaluate(() =>
				(window as any).__wasmIdleDebug.getDebugState()
			);
			throw new Error(
				`Source stop exceeded ${timeoutMs}ms: ${JSON.stringify({ expected, actual })}`,
				{ cause }
			);
		});
}

async function stepToSourceLine(
	page: Page,
	command: 'Next Line' | 'Step Into',
	expected: { functionName: string; line: number; sourcePath: string }
) {
	const started = performance.now();
	await page.getByRole('button', { name: command, exact: true }).click({
		timeout: sourceStepBudgetMs
	});
	await waitForSourceStop(
		page,
		expected,
		Math.max(1, sourceStepBudgetMs - (performance.now() - started))
	);
	const durationMs = performance.now() - started;
	console.info(`[wasm-idle:source-step] ${JSON.stringify({ command, ...expected, durationMs })}`);
	expect(durationMs, `${command} to ${expected.sourcePath}:${expected.line}`).toBeLessThan(
		sourceStepBudgetMs
	);
}

async function typeTerminalLine(page: Page, line: string) {
	await page.locator('.xterm-helper-textarea').focus();
	await page.keyboard.type(line);
	await page.keyboard.press('Enter');
}

async function waitForTerminalOutput(page: Page, output: string, timeoutMs = 5_000) {
	await page.waitForFunction(
		(output) =>
			document
				.querySelector('[data-testid="terminal-debug-output"]')
				?.textContent?.includes(output),
		output,
		{ timeout: timeoutMs }
	);
}

async function readBrowserLifecycleMetrics(page: Page) {
	const metrics = await page.evaluate(() => {
		const workerMetrics = (
			globalThis as typeof globalThis & {
				__wasmIdleWorkerMetrics?: () => {
					active: number;
					activeDebug: number;
					created: number;
					createdDebug: number;
					linearMemory: Record<'lldb' | 'target', { peakBytes: number; samples: number }>;
					peakActive: number;
					terminated: number;
					terminatedDebug: number;
				};
			}
		).__wasmIdleWorkerMetrics?.() ?? {
			active: 0,
			activeDebug: 0,
			created: 0,
			createdDebug: 0,
			linearMemory: {
				lldb: { peakBytes: 0, samples: 0 },
				target: { peakBytes: 0, samples: 0 }
			},
			peakActive: 0,
			terminated: 0,
			terminatedDebug: 0
		};
		const memory = (
			performance as Performance & {
				memory?: { usedJSHeapSize?: number };
			}
		).memory;
		return {
			...workerMetrics,
			usedJsHeapSize: Number(memory?.usedJSHeapSize ?? 0)
		};
	});
	const owner = page
		.workers()
		.find((worker) => new URL(worker.url()).pathname.includes('/owner.worker'));
	const nested = await owner?.evaluate(() =>
		(globalThis as any).__wasmIdleOwnerDebugTransport?.metrics()
	);
	if (!nested) return metrics;
	return {
		...metrics,
		active: metrics.active + nested.activeDebug,
		created: metrics.created + nested.createdDebug,
		terminated: metrics.terminated + nested.terminatedDebug,
		activeDebug: metrics.activeDebug + nested.activeDebug,
		createdDebug: metrics.createdDebug + nested.createdDebug,
		terminatedDebug: metrics.terminatedDebug + nested.terminatedDebug,
		peakActive: metrics.peakActive + nested.peakActive,
		linearMemory: Object.fromEntries(
			(['lldb', 'target'] as const).map((kind) => [
				kind,
				{
					peakBytes: Math.max(
						metrics.linearMemory[kind].peakBytes,
						nested.linearMemory[kind].peakBytes
					),
					samples: metrics.linearMemory[kind].samples + nested.linearMemory[kind].samples
				}
			])
		) as typeof metrics.linearMemory
	};
}

async function injectDebugWorkerFault(
	page: Page,
	action: 'injectStaleGeneration' | 'terminateWorker',
	kind?: 'lldb' | 'target'
) {
	const owner = page
		.workers()
		.find((worker) => new URL(worker.url()).pathname.includes('/owner.worker'));
	return owner
		? owner.evaluate(
				({ action, kind }) =>
					(globalThis as any).__wasmIdleOwnerDebugTransport[action](kind),
				{ action, kind }
			)
		: page.evaluate(
				({ action, kind }) => (window as any).__wasmIdleDebugWorkerFaults?.[action]?.(kind),
				{ action, kind }
			);
}

async function saturateDebugOutputAndPause(page: Page, durationMs: number) {
	const owner = page
		.workers()
		.find((worker) => new URL(worker.url()).pathname.includes('/owner.worker'));
	if (!owner)
		return page.evaluate(
			(durationMs) =>
				(window as any).__wasmIdleDebugWorkerFaults?.saturateOutputAndPause?.(durationMs) ??
				null,
			durationMs
		);
	const saturation = await owner.evaluate(
		(durationMs) =>
			(globalThis as any).__wasmIdleOwnerDebugTransport.saturateOutput(durationMs),
		durationMs
	);
	const pauseRequested = await page.evaluate(() => {
		const button = document.querySelector<HTMLButtonElement>('button[aria-label="Pause"]');
		if (!button || button.disabled) return false;
		button.click();
		return true;
	});
	return saturation && { ...saturation, pauseRequested };
}

async function releaseDebugOutputReads(page: Page) {
	const owner = page
		.workers()
		.find((worker) => new URL(worker.url()).pathname.includes('/owner.worker'));
	await owner?.evaluate(() =>
		(globalThis as any).__wasmIdleOwnerDebugTransport.releaseOutputReads()
	);
}

async function assertDebugPauseOutputSaturation(page: Page) {
	const owner = page
		.workers()
		.find((worker) => new URL(worker.url()).pathname.includes('/owner.worker'));
	if (!owner) return; // The window probe requests Pause in its atomic saturation task.
	const atPause = await owner.evaluate(() =>
		(globalThis as any).__wasmIdleOwnerDebugTransport.pauseSaturation()
	);
	expect(atPause).toMatchObject({
		stdout: { available: expect.any(Number), capacity: expect.any(Number) },
		stderr: { available: expect.any(Number), capacity: expect.any(Number) }
	});
	for (const channel of [atPause.stdout, atPause.stderr])
		expect(channel.available).toBeGreaterThanOrEqual(channel.capacity - 16_384);
	console.info(`[wasm-idle:lldb-output-saturation] ${JSON.stringify(atPause)}`);
}

describe('native-source browser debugging in Chromium', () => {
	const enabled = process.env.WASM_IDLE_RUN_REAL_BROWSER_DEBUG === '1';
	const selected = activeDebugCases.length > 0;
	const browserTestOptions = {
		skip: !enabled || !selected,
		meta: { browser: true, requiredBrowser: enabled && selected }
	};
	it('pauses, steps, and completes browser programs', browserTestOptions, async () => {
		expect.hasAssertions();
		expect(activeDebugCases.length).toBeGreaterThan(0);
		await runWithBrowserProbeSessionLock(async () => {
			const configuredBrowserUrl = process.env.WASM_IDLE_BROWSER_URL || '';
			const serverMode =
				process.env.WASM_IDLE_BROWSER_SERVER_MODE === 'dev' ? 'dev' : 'preview';
			const reuseProvidedBrowserUrl = shouldReuseProvidedBrowserUrl(configuredBrowserUrl);
			if (!reuseProvidedBrowserUrl && serverMode === 'preview') {
				// Release preparation installs raw LLDB assets. Generate the matching gzip
				// files and manifest before the service worker serves this preview.
				await runBrowserPreparationScripts(['build:preview', 'compress:build-runtimes'], {
					timeoutMs: 900_000
				});
			}
			previewServerPromise ??= reuseProvidedBrowserUrl
				? Promise.resolve({
						origin: new URL(configuredBrowserUrl).origin,
						browserUrl: configuredBrowserUrl,
						close: async () => {}
					})
				: startBrowserPreviewServer({
						origin: 'http://localhost:4583',
						serverMode
					});
			const server = await previewServerPromise;
			// This suite exercises ring queues, shared buffer backpressure, and pthread cleanup.
			const isolatedUrl = new URL(server.browserUrl);
			isolatedUrl.searchParams.set('isolated', '1');
			const previewServer = { ...server, browserUrl: isolatedUrl.href };
			const browser = await chromium.launch({
				headless: true,
				executablePath: await resolveChromiumExecutable(
					process.env.WASM_IDLE_CHROMIUM_EXECUTABLE || ''
				)
			});
			onTestFinished(async () => {
				if (browser.isConnected()) await browser.close();
			});
			const isolationContext = await browser.newContext();
			try {
				await prepareDebugBrowserContext(isolationContext, previewServer.browserUrl);
				const isolationBootstrapPage = await isolationContext.newPage();
				const activeState = await verifyPagesIsolationBootstrap(
					isolationBootstrapPage,
					previewServer.browserUrl
				);
				expect(activeState).toEqual({
					crossOriginIsolated: true,
					serviceWorkerControlled: true,
					sharedArrayBuffer: true
				});
			} finally {
				await isolationContext.close();
			}
			const context = await browser.newContext();
			await prepareDebugBrowserContext(context, previewServer.browserUrl);
			await context.addInitScript(() => {
				const NativeWorker = globalThis.Worker;
				if (typeof NativeWorker !== 'function') return;
				let active = 0;
				let created = 0;
				let activeDebug = 0;
				let createdDebug = 0;
				let peakActive = 0;
				let terminated = 0;
				let terminatedDebug = 0;
				const liveWorkers = new WeakSet<Worker>();
				const debugWorkers = new Map<'lldb' | 'target', Worker>();
				type DebugQueueDescriptor = {
					control: SharedArrayBuffer;
					data: SharedArrayBuffer;
					generation: number;
				};
				const targetQueues = new Map<
					'stdin' | 'stdout' | 'stderr' | 'rspInput',
					DebugQueueDescriptor
				>();
				let lldbDapOutput: DebugQueueDescriptor | null = null;
				let transportSample: Array<{
					name: 'rspInput' | 'dapOutput' | 'stdout' | 'stderr';
					descriptor: DebugQueueDescriptor;
					write: number;
					epoch: number;
				}> = [];
				const linearMemory = {
					lldb: { peakBytes: 0, samples: 0 },
					target: { peakBytes: 0, samples: 0 }
				};
				class MeasuredWorker extends NativeWorker {
					constructor(url: string | URL, options?: WorkerOptions) {
						super(url, options);
						liveWorkers.add(this);
						active += 1;
						created += 1;
						let debugWorkerKind: 'lldb' | 'target' | undefined;
						if (options?.name === 'wasm-lldb-debugger') {
							debugWorkerKind = 'lldb';
						} else if (options?.name === 'wasm-target-debugger') {
							debugWorkerKind = 'target';
						}
						if (debugWorkerKind) {
							activeDebug += 1;
							createdDebug += 1;
							peakActive = Math.max(peakActive, activeDebug);
							debugWorkers.set(debugWorkerKind, this);
							this.addEventListener('message', (event) => {
								const data: unknown = event.data;
								if (
									!data ||
									typeof data !== 'object' ||
									(data as { type?: unknown }).type !== 'memory' ||
									(data as { worker?: unknown }).worker !== debugWorkerKind
								) {
									return;
								}
								const bytes = (data as { bytes?: unknown }).bytes;
								if (
									typeof bytes !== 'number' ||
									!Number.isSafeInteger(bytes) ||
									bytes <= 0
								) {
									return;
								}
								const metric = linearMemory[debugWorkerKind];
								metric.samples += 1;
								metric.peakBytes = Math.max(metric.peakBytes, bytes);
							});
						}
					}

					override postMessage(
						message: any,
						transferOrOptions?: Transferable[] | StructuredSerializeOptions
					) {
						if (
							message?.type === 'initialize-target' &&
							message.stdout?.control instanceof SharedArrayBuffer &&
							message.stdout?.data instanceof SharedArrayBuffer &&
							message.stderr?.control instanceof SharedArrayBuffer &&
							message.stderr?.data instanceof SharedArrayBuffer
						) {
							targetQueues.set('stdout', message.stdout);
							targetQueues.set('stderr', message.stderr);
							if (
								message.rspInput?.control instanceof SharedArrayBuffer &&
								message.rspInput?.data instanceof SharedArrayBuffer
							) {
								// Register only the target endpoint: LLDB uses reversed RSP names.
								targetQueues.set('rspInput', message.rspInput);
							}
							if (
								message.stdin?.control instanceof SharedArrayBuffer &&
								message.stdin?.data instanceof SharedArrayBuffer
							) {
								targetQueues.set('stdin', message.stdin);
							}
						}
						if (
							message?.type === 'initialize-lldb' &&
							message.dapOutput?.control instanceof SharedArrayBuffer &&
							message.dapOutput?.data instanceof SharedArrayBuffer
						) {
							lldbDapOutput = message.dapOutput;
						}
						if (Array.isArray(transferOrOptions)) {
							super.postMessage(message, transferOrOptions);
						} else {
							super.postMessage(message, transferOrOptions);
						}
					}

					override terminate() {
						if (liveWorkers.delete(this)) {
							active -= 1;
							terminated += 1;
						}
						for (const [kind, worker] of debugWorkers) {
							if (worker !== this) continue;
							debugWorkers.delete(kind);
							activeDebug -= 1;
							terminatedDebug += 1;
							if (kind === 'target') targetQueues.clear();
						}
						super.terminate();
					}
				}
				Object.defineProperty(globalThis, 'Worker', {
					configurable: true,
					value: MeasuredWorker,
					writable: true
				});
				Object.defineProperty(globalThis, '__wasmIdleWorkerMetrics', {
					configurable: true,
					value: () => ({
						active,
						activeDebug,
						created,
						createdDebug,
						linearMemory: {
							lldb: { ...linearMemory.lldb },
							target: { ...linearMemory.target }
						},
						peakActive,
						terminated,
						terminatedDebug
					})
				});
				Object.defineProperty(globalThis, '__wasmIdleDebugWorkerFaults', {
					configurable: true,
					value: {
						saturateOutputAndPause(durationMs: number) {
							if (!Number.isFinite(durationMs) || durationMs < 0) return null;
							const stdin = targetQueues.get('stdin');
							if (!stdin) return null;
							const inputHeader = new Int32Array(stdin.control);
							const inputWrite = Atomics.load(inputHeader, 1) >>> 0;
							if (inputWrite !== Atomics.load(inputHeader, 0) >>> 0) return null;
							// Release the fixture's getchar gate and block readers in this same
							// task. A Playwright round trip lets bulk output hit the 1 MiB limit
							// before saturation can be injected.
							new Uint8Array(stdin.data)[inputWrite & (stdin.data.byteLength - 1)] =
								's'.charCodeAt(0);
							Atomics.store(inputHeader, 1, (inputWrite + 1) | 0);
							Atomics.add(inputHeader, 3, 1);
							Atomics.notify(inputHeader, 3);
							const deadline = performance.now() + durationMs;
							while (performance.now() < deadline) {
								// Deliberately stop the product-side output readers while WAMR fills both rings.
							}
							const metric = (channel: 'stdout' | 'stderr') => {
								const descriptor = targetQueues.get(channel);
								if (!descriptor) return null;
								const header = new Int32Array(descriptor.control);
								const read = Atomics.load(header, 0) >>> 0;
								const write = Atomics.load(header, 1) >>> 0;
								return {
									available: (write - read) >>> 0,
									capacity: descriptor.data.byteLength
								};
							};
							const stdout = metric('stdout');
							const stderr = metric('stderr');
							const pauseButton = document.querySelector<HTMLButtonElement>(
								'button[aria-label="Pause"]'
							);
							const pauseRequested = !!pauseButton && !pauseButton.disabled;
							if (pauseRequested) pauseButton.click();
							return { pauseRequested, stdout, stderr };
						},
						injectStaleGeneration() {
							const lldbWorker = debugWorkers.get('lldb');
							const targetWorker = debugWorkers.get('target');
							if (!lldbWorker || !targetWorker) return false;
							const generation = `wasm-debug-stale-${Date.now().toString(36)}`;
							lldbWorker.postMessage({ type: 'dispose', generation });
							targetWorker.postMessage({ type: 'interrupt-target', generation });
							targetWorker.postMessage({ type: 'dispose', generation });
							lldbWorker.dispatchEvent(
								new MessageEvent('message', {
									data: {
										type: 'error',
										worker: 'lldb',
										message: 'stale-generation-lldb-error',
										generation
									}
								})
							);
							targetWorker.dispatchEvent(
								new MessageEvent('message', {
									data: {
										type: 'output',
										channel: 'stdout',
										data: 'stale-generation-output',
										generation
									}
								})
							);
							targetWorker.dispatchEvent(
								new MessageEvent('message', {
									data: {
										type: 'error',
										worker: 'target',
										message: 'stale-generation-target-error',
										generation
									}
								})
							);
							targetWorker.dispatchEvent(
								new MessageEvent('message', {
									data: { type: 'exit', exitCode: 91, generation }
								})
							);
							return true;
						},
						terminateWorker(workerKind: 'lldb' | 'target') {
							const worker = debugWorkers.get(workerKind);
							if (!worker) return false;
							worker.dispatchEvent(
								new ErrorEvent('error', {
									message: `injected ${workerKind} debug worker crash`
								})
							);
							worker.terminate();
							return true;
						}
					}
				});
				Object.defineProperty(globalThis, '__wasmIdleDebugTransport', {
					value: {
						begin() {
							const descriptors = {
								rspInput: targetQueues.get('rspInput'),
								dapOutput: lldbDapOutput,
								stdout: targetQueues.get('stdout'),
								stderr: targetQueues.get('stderr')
							};
							transportSample = [];
							for (const name of [
								'rspInput',
								'dapOutput',
								'stdout',
								'stderr'
							] as const) {
								const descriptor = descriptors[name];
								if (!descriptor) return false;
								const header = new Int32Array(descriptor.control);
								transportSample.push({
									name,
									descriptor,
									write: Atomics.load(header, 1) >>> 0,
									epoch: Atomics.load(header, 3) >>> 0
								});
							}
							return true;
						},
						read() {
							return Object.fromEntries(
								transportSample.map(({ name, descriptor, write, epoch }) => {
									const header = new Int32Array(descriptor.control);
									const bytes = (Atomics.load(header, 1) - write) >>> 0;
									const capacity = descriptor.data.byteLength;
									const captureText = name === 'rspInput' || name === 'dapOutput';
									const overrun = captureText && bytes > capacity;
									let text = '';
									if (captureText && !overrun) {
										const ring = new Uint8Array(descriptor.data);
										const copy = new Uint8Array(bytes);
										for (let i = 0; i < bytes; i++)
											copy[i] = ring[(write + i) & (capacity - 1)];
										text = new TextDecoder().decode(copy);
									}
									return [
										name,
										{
											bytes,
											capacity,
											overrun,
											text,
											// EPOCH includes writes, reads and close/interrupt notifications.
											notifications: (Atomics.load(header, 3) - epoch) >>> 0
										}
									];
								})
							);
						}
					}
				});
			});

			try {
				const failedCases: Array<{ name: string; error: unknown }> = [];
				for (const testCase of activeDebugCases) {
					const caseName = `${testCase.language}/${'testId' in testCase ? testCase.testId : testCase.activePath}`;
					let caseFailed = false;
					const recordFailure = (error: unknown) => {
						caseFailed = true;
						failedCases.push({ name: caseName, error });
						console.error(
							`[wasm-idle:debug-case] FAIL ${caseName}\n${error instanceof Error ? error.stack || error.message : String(error)}`
						);
					};
					let page: Page;
					try {
						page = await context.newPage();
					} catch (error) {
						recordFailure(error);
						continue;
					}
					let ownerTransportProbe: Promise<BrowserWorker> | undefined;
					page.on('worker', (worker) => {
						if (!new URL(worker.url()).pathname.includes('/owner.worker')) return;
						ownerTransportProbe = installOwnerDebugTransportProbe(worker).then(
							async () => {
								if ('missingDebugResource' in testCase) {
									await worker.evaluate(
										installMissingDebugResource,
										testCase.missingDebugResource
									);
								}
								return worker;
							}
						);
						// A navigation can retire an earlier owner before its probe is installed.
						void ownerTransportProbe.catch(() => undefined);
					});
					const beginTransportCapture = async () => {
						const owner = await ownerTransportProbe;
						return owner
							? owner.evaluate(() =>
									(globalThis as any).__wasmIdleOwnerDebugTransport.begin()
								)
							: page.evaluate(() => (window as any).__wasmIdleDebugTransport.begin());
					};
					const readTransportCapture = async () => {
						const owner = await ownerTransportProbe;
						return owner
							? owner.evaluate(() =>
									(globalThis as any).__wasmIdleOwnerDebugTransport.read()
								)
							: page.evaluate(() => (window as any).__wasmIdleDebugTransport.read());
					};
					page.setDefaultTimeout(
						Number(process.env.WASM_IDLE_DEBUG_BROWSER_TIMEOUT_MS || '420000')
					);
					const pageErrors: string[] = [];
					const consoleMessages: string[] = [];
					const requestFailures: Array<{ error: string; method: string; url: string }> =
						[];
					const debugAssetResponses = new Map<string, number>();
					page.on('console', (message) => {
						consoleMessages.push(`[${message.type()}] ${message.text()}`);
					});
					page.on('pageerror', (error) => {
						pageErrors.push(String(error.stack || error.message || error));
					});
					page.on('requestfailed', (request) => {
						requestFailures.push({
							error: request.failure()?.errorText || 'unknown request failure',
							method: request.method(),
							url: request.url()
						});
					});
					page.on('response', (response) => {
						const pathname = new URL(response.url()).pathname;
						const marker = '/wasm-debug/';
						const markerIndex = pathname.indexOf(marker);
						if (markerIndex < 0) return;
						debugAssetResponses.set(
							pathname.slice(markerIndex + marker.length),
							response.status()
						);
					});
					try {
						// Each fixture verifies a cold download (or injects a missing asset).
						// Pages share a context, so clear persistent asset bytes and metadata
						// before navigating. Relaunches within this fixture keep their cache.
						const storageSession = await context.newCDPSession(page);
						try {
							await storageSession.send('Storage.clearDataForOrigin', {
								origin: previewServer.origin,
								storageTypes: 'cache_storage,indexeddb'
							});
						} finally {
							await storageSession.detach();
						}
						if ('missingDebugResource' in testCase) {
							await page.addInitScript(
								installMissingDebugResource,
								testCase.missingDebugResource
							);
						}
						const activeState = await ensureSharedBrowserPage(
							page,
							previewServer.browserUrl
						);
						expect(activeState).toEqual({
							crossOriginIsolated: true,
							serviceWorkerControlled: true,
							sharedArrayBuffer: true
						});
						await page.evaluate(() => localStorage.clear());
						await page.goto(previewServer.browserUrl, {
							waitUntil: 'domcontentloaded'
						});
						await page.waitForFunction(
							() =>
								typeof (window as any).__wasmIdleDebug?.setWorkspaceFiles ===
								'function'
						);
						// The hook exists before Monaco loads. Wait for workspace restoration
						// and its first save, otherwise startup can overwrite this selection.
						await page.locator('[data-workspace-save-state="saved"]').waitFor();
						await page.locator('#language-select').selectOption(testCase.language);
						await page.waitForFunction(
							(language) =>
								document.querySelector<HTMLSelectElement>('#language-select')
									?.value === language,
							testCase.language
						);
						if (testCase.programArgs.length > 0) {
							await page
								.locator('.args-chip input')
								.fill(testCase.programArgs.join(' '));
						}
						const workspaceUpdated = await page.evaluate(
							async ({ activePath, workspaceFiles }) =>
								await (window as any).__wasmIdleDebug.setWorkspaceFiles(
									workspaceFiles,
									activePath
								),
							{
								activePath: testCase.activePath,
								workspaceFiles:
									'workspaceFiles' in testCase ? testCase.workspaceFiles : []
							}
						);
						expect(workspaceUpdated).toBe(true);
						let editorUpdated = false;
						for (let attempt = 0; attempt < 20; attempt += 1) {
							await page.evaluate(
								async (source) =>
									await (window as any).__wasmIdleDebug.setEditorValue(source),
								testCase.source
							);
							await page.waitForTimeout(250);
							editorUpdated = await page.evaluate(
								(source) =>
									(window as any).__wasmIdleDebug.getEditorValue() === source,
								testCase.source
							);
							if (editorUpdated) break;
						}
						expect(editorUpdated).toBe(true);
						await page.waitForFunction(
							(source) => (window as any).__wasmIdleDebug.getEditorValue() === source,
							testCase.source
						);
						if (testCase.backend === 'lldb') {
							if ('breakpointSourcePath' in testCase) {
								const breakpointFile = testCase.workspaceFiles.find(
									(file) => file.path === testCase.breakpointSourcePath
								);
								expect(breakpointFile).toBeDefined();
								await page
									.locator(
										`.workspace-files button[title="${testCase.breakpointSourcePath}"]`
									)
									.click();
								await page.waitForFunction(
									(source) =>
										(window as any).__wasmIdleDebug.getEditorValue() === source,
									breakpointFile?.content
								);
							}
							await page.evaluate(
								(line) =>
									(window as any).__wasmIdleDebug.setBreakpoints(
										line === null ? [] : [line]
									),
								testCase.breakpointLine
							);
							if ('breakpointSourcePath' in testCase) {
								await page
									.locator(
										`.workspace-files button[title="${testCase.activePath}"]`
									)
									.click();
								await page.waitForFunction(
									(source) =>
										(window as any).__wasmIdleDebug.getEditorValue() === source,
									testCase.source
								);
							}
						}

						const debugButton = page.locator('button.action-button--debug');
						await debugButton.waitFor({ state: 'visible' });
						expect(await debugButton.isEnabled()).toBe(true);
						await ownerTransportProbe;
						const workerMetricsBeforeStart =
							'expectedNoDebugWorkers' in testCase
								? await readBrowserLifecycleMetrics(page)
								: null;
						await debugButton.click();
						if ('expectedSessionFailure' in testCase) {
							await page.waitForFunction(
								(expectedFailure) =>
									document
										.querySelector('[data-testid="terminal-debug-output"]')
										?.textContent?.includes(expectedFailure),
								testCase.expectedSessionFailure,
								{
									timeout: Number(
										process.env.WASM_IDLE_DEBUG_START_TIMEOUT_MS || '120000'
									)
								}
							);
							await debugButton.waitFor({ state: 'visible' });
							const transcript =
								(await page
									.locator('[data-testid="terminal-debug-output"]')
									.textContent()) || '';
							expect(transcript).toContain(testCase.expectedSessionFailure);
							const owner = await ownerTransportProbe;
							const interceptedRequests = owner
								? await owner.evaluate(
										() =>
											(globalThis as any)
												.__wasmIdleMissingDebugResourceRequests || 0
									)
								: await page.evaluate(
										() =>
											(window as any)
												.__wasmIdleMissingDebugResourceRequests || 0
									);
							expect(interceptedRequests).toBeGreaterThan(0);
							expect(transcript).not.toContain(testCase.forbiddenOutput);
							expect(
								consoleMessages.some((message) =>
									message.includes('using trace debugging for this run')
								)
							).toBe(false);
							if (testCase.expectedNoDebugWorkers) {
								const workerMetricsAfterFailure =
									await readBrowserLifecycleMetrics(page);
								expect(workerMetricsAfterFailure.createdDebug).toBe(
									workerMetricsBeforeStart?.createdDebug
								);
								expect(workerMetricsAfterFailure.terminatedDebug).toBe(
									workerMetricsBeforeStart?.terminatedDebug
								);
								expect(workerMetricsAfterFailure.activeDebug).toBe(
									workerMetricsBeforeStart?.activeDebug
								);
							}
							expect(pageErrors).toEqual([]);
							continue;
						}
						let startTimeout: ReturnType<typeof setTimeout> | undefined;
						const startOutcome = await Promise.race([
							page
								.getByRole('button', { name: 'Stop Debug' })
								.waitFor({ state: 'visible' })
								.then(() => 'started' as const),
							new Promise<'timed-out'>((resolve) => {
								startTimeout = setTimeout(
									() => resolve('timed-out'),
									Number(process.env.WASM_IDLE_DEBUG_START_TIMEOUT_MS || '120000')
								);
							})
						]).finally(() => {
							if (startTimeout !== undefined) clearTimeout(startTimeout);
						});
						if (startOutcome !== 'started') {
							const transcript =
								(await page
									.locator('[data-testid="terminal-debug-output"]')
									.textContent()
									.catch(() => '')) || '';
							throw new Error(
								`${testCase.language} debug session did not start\n${JSON.stringify(
									{
										startOutcome,
										consoleTail: consoleMessages.slice(-80),
										pageErrors,
										transcript
									},
									null,
									2
								)}`
							);
						}
						if ('expectedFallbackWarning' in testCase) {
							await expect
								.poll(() =>
									consoleMessages.find((message) =>
										message.includes(testCase.expectedFallbackWarning)
									)
								)
								.toContain(testCase.expectedFallbackWarning);
							expect(
								consoleMessages.some((message) =>
									message.includes('using trace debugging for this run')
								)
							).toBe(true);
						}
						let pauseTimeout: ReturnType<typeof setTimeout> | undefined;
						const pauseOutcome = await Promise.race([
							page
								.locator('.debug-status-pill--paused')
								.waitFor({ state: 'visible' })
								.then(() => 'paused' as const),
							debugButton
								.waitFor({ state: 'visible' })
								.then(() => 'finished' as const),
							new Promise<'timed-out'>((resolve) => {
								pauseTimeout = setTimeout(
									() => resolve('timed-out'),
									Number(process.env.WASM_IDLE_DEBUG_PAUSE_TIMEOUT_MS || '120000')
								);
							})
						]).finally(() => {
							if (pauseTimeout !== undefined) clearTimeout(pauseTimeout);
						});
						if (pauseOutcome !== 'paused') {
							const transcript =
								(await page
									.locator('[data-testid="terminal-debug-output"]')
									.textContent()
									.catch(() => '')) || '';
							throw new Error(
								`${testCase.language} debug session did not pause\n${JSON.stringify(
									{
										pauseOutcome,
										consoleTail: consoleMessages.slice(-80),
										pageErrors,
										transcript
									},
									null,
									2
								)}`
							);
						}
						const entryLine = await readPausedLine(page);
						expect(entryLine).toMatch(/^(?:—|L\d+)$/);
						if ('testId' in testCase && testCase.testId === 'cpp-source-entry') {
							const transcript = await page
								.locator('[data-testid="terminal-debug-output"]')
								.textContent();
							// The producer gates its native module-name diagnostic at -v=0.
							expect(transcript).not.toContain(
								'the module name is /workspace/program.wasm'
							);
							expect(transcript).not.toMatch(
								/To get started with the debug console|Running attachCommands|Attached to process/
							);
							const log = page.getByTestId('debugger-log');
							await log.waitFor({ state: 'visible' });
							expect(await log.getAttribute('open')).toBeNull();
							await log.locator('summary').click();
							expect(
								await page.getByTestId('debugger-log-output').textContent()
							).toContain('Running attachCommands');
							await log.locator('summary').click();
						}
						if (requireLldbDebug && testCase.backend === 'lldb') {
							expect(
								(await page.locator('.debug-hero__copy h2').textContent())?.trim()
							).toBe(testCase.expectedTitle);
							expect(Object.fromEntries(debugAssetResponses)).toEqual(
								expect.objectContaining(
									Object.fromEntries(
										requiredLldbAssets.map((asset) => [asset, 200])
									)
								)
							);
						}

						let stepStartLine = entryLine;
						if ('expectedSourceEntry' in testCase) {
							const sourcePath = `/workspace/${testCase.activePath}`;
							const entryState = await page.evaluate(() =>
								(window as any).__wasmIdleDebug.getDebugState()
							);
							expect(entryLine).toBe(`L${testCase.expectedSourceEntry.line}`);
							expect(entryState.callStack[0]).toMatchObject({
								functionName: 'main',
								line: testCase.expectedSourceEntry.line,
								sourcePath
							});
							expect(
								(
									await page
										.locator('.debug-metric')
										.filter({ hasText: 'Breakpoints' })
										.locator('strong')
										.textContent()
								)?.trim()
							).toBe('0');
							await page.waitForFunction(() =>
								(window as any).__wasmIdleDebug
									.getDebugState()
									.callStack.some(
										(frame: { functionName: string }) =>
											frame.functionName === '_start'
									)
							);
							const entryFrames = await page
								.locator('.debug-frame-select')
								.allTextContents();
							expect(entryFrames[0]).toContain('main');
							expect(entryFrames.some((frame) => frame.includes('_start'))).toBe(
								true
							);

							await stepToSourceLine(page, 'Next Line', {
								functionName: 'main',
								line: testCase.expectedSourceEntry.nextLine,
								sourcePath
							});
							expect(await readPausedLine(page)).toBe(
								`L${testCase.expectedSourceEntry.nextLine}`
							);

							await stepToSourceLine(page, 'Step Into', {
								functionName: 'calculate(int)',
								line: testCase.expectedSourceEntry.stepInLine,
								sourcePath
							});
							await page.waitForFunction(
								() =>
									(window as any).__wasmIdleDebug.getDebugState().callStack
										.length === 3
							);
							const steppedState = await page.evaluate(() =>
								(window as any).__wasmIdleDebug.getDebugState()
							);
							expect(
								steppedState.callStack.map(
									(frame: { functionName: string }) => frame.functionName
								)
							).toEqual(['calculate(int)', 'main', '_start']);
							const steppedFrames = await page
								.locator('.debug-frame-select')
								.allTextContents();
							expect(steppedFrames).toHaveLength(3);
							// The stable symbol name is asserted above; the visible label can
							// already contain the asynchronously loaded argument value.
							expect(steppedFrames[0]).toMatch(
								/\bcalculate\((?:int|value\s*=\s*[^)]+)\)/u
							);
							expect(steppedFrames[1]).toContain('main');
							expect(steppedFrames[2]).toContain('_start');
							// LLDB first stops at the callee's declaration/prologue, then its body.
							await stepToSourceLine(page, 'Next Line', {
								functionName: 'calculate(int)',
								line: testCase.expectedSourceEntry.bodyLine,
								sourcePath
							});
							stepStartLine = await readPausedLine(page);
						}
						if (
							testCase.backend === 'lldb' &&
							testCase.breakpointLine !== null &&
							entryLine !== `L${testCase.breakpointLine}`
						) {
							await page.locator('button[aria-label="Continue"]').click();
							let continueTimeout: ReturnType<typeof setTimeout> | undefined;
							const continueOutcome = await Promise.race([
								page
									.waitForFunction((previousLine) => {
										const metric = Array.from(
											document.querySelectorAll('.debug-metric')
										).find(
											(element) =>
												element
													.querySelector('span')
													?.textContent?.trim() === 'Line'
										);
										const currentLine = metric
											?.querySelector('strong')
											?.textContent?.trim();
										return (
											document.querySelector('.debug-status-pill--paused') !=
												null &&
											currentLine !== previousLine &&
											currentLine !== 'L0'
										);
									}, entryLine)
									.then(() => 'paused' as const),
								debugButton
									.waitFor({ state: 'visible' })
									.then(() => 'finished' as const),
								new Promise<'timed-out'>((resolve) => {
									continueTimeout = setTimeout(
										() => resolve('timed-out'),
										Number(
											process.env.WASM_IDLE_DEBUG_PAUSE_TIMEOUT_MS || '120000'
										)
									);
								})
							]).finally(() => {
								if (continueTimeout !== undefined) clearTimeout(continueTimeout);
							});
							if (continueOutcome !== 'paused') {
								const transcript =
									(await page
										.locator('[data-testid="terminal-debug-output"]')
										.textContent()
										.catch(() => '')) || '';
								throw new Error(
									`${testCase.language} did not stop at its source breakpoint\n${JSON.stringify(
										{
											continueOutcome,
											consoleTail: consoleMessages.slice(-80),
											pageErrors,
											transcript
										},
										null,
										2
									)}`
								);
							}
							stepStartLine = await readPausedLine(page);
						}
						if (
							requireLldbDebug &&
							testCase.backend === 'lldb' &&
							testCase.breakpointLine !== null
						) {
							await page.waitForFunction(
								() => {
									const metric = Array.from(
										document.querySelectorAll('.debug-metric')
									).find(
										(element) =>
											element.querySelector('span')?.textContent?.trim() ===
											'Breakpoints'
									);
									return (
										metric?.querySelector('strong')?.textContent?.trim() ===
										'1/1'
									);
								},
								undefined,
								{ timeout: 30_000 }
							);
							const breakpointMetric = await page.evaluate(() => {
								const metric = Array.from(
									document.querySelectorAll('.debug-metric')
								).find(
									(element) =>
										element.querySelector('span')?.textContent?.trim() ===
										'Breakpoints'
								);
								return metric?.querySelector('strong')?.textContent?.trim() || '';
							});
							expect(breakpointMetric).toBe('1/1');
						}
						if ('breakpointSourcePath' in testCase) {
							await page.waitForFunction(
								(sourcePath) => {
									const state = (window as any).__wasmIdleDebug.getDebugState();
									return (
										state.paused &&
										state.callStack.some(
											(frame: { sourcePath?: string }) =>
												frame.sourcePath === sourcePath
										)
									);
								},
								`/workspace/${testCase.breakpointSourcePath}`,
								{
									timeout: Number(
										process.env.WASM_IDLE_DEBUG_PAUSE_TIMEOUT_MS || '120000'
									)
								}
							);
							stepStartLine = await readPausedLine(page);
						}
						if (
							'expectedDeepStack' in testCase ||
							'expectedArrayPageSize' in testCase ||
							'expectedBufferedOutputBytes' in testCase
						) {
							const sourcePath = `/workspace/${testCase.activePath}`;
							await waitForSourceStop(
								page,
								{
									functionName:
										'expectedDeepStack' in testCase ? 'descend' : 'main',
									line: testCase.breakpointLine,
									sourcePath
								},
								10_000
							);
							if ('expectedDeepStack' in testCase) {
								// The first stop must populate both surfaces before any frame or scope click.
								await expect
									.poll(
										() =>
											page.locator('.debug-inline-values').allTextContents(),
										{
											timeout: 10_000
										}
									)
									.toEqual([expect.stringMatching(/\bvalue\s*=\s*0\b/u)]);
								const initialLocals = page.locator('details.debug-scope').filter({
									has: page.locator('summary', { hasText: 'Locals' })
								});
								expect(
									await initialLocals.evaluate(
										(element) => (element as HTMLDetailsElement).open
									)
								).toBe(true);
								await expect
									.poll(() =>
										initialLocals.locator('.debug-key').allTextContents()
									)
									.toEqual(expect.arrayContaining(['depth', 'value']));
								await page.waitForFunction(
									() =>
										(window as any).__wasmIdleDebug.getDebugState().callStack
											.length === 100
								);
								const initialState = await page.evaluate(() =>
									(window as any).__wasmIdleDebug.getDebugState()
								);
								expect(initialState.callStack).toHaveLength(100);
								expect(
									new Set(
										initialState.callStack.map(
											(frame: { id: number }) => frame.id
										)
									).size
								).toBe(100);
								for (const [index, frame] of initialState.callStack.entries()) {
									expect(frame).toMatchObject({
										functionName: 'descend',
										sourcePath,
										line: index === 0 ? 6 : 5
									});
								}
								await page.locator('.debug-frame-select').nth(1).click();
								await page.waitForFunction(
									(frameId) => {
										const state = (
											window as any
										).__wasmIdleDebug.getDebugState();
										return state.frameId === frameId && state.pausedLine === 5;
									},
									initialState.callStack[1].id,
									{ timeout: 10_000 }
								);
								await page.waitForFunction(
									() => {
										const state = (
											window as any
										).__wasmIdleDebug.getDebugState();
										const variables = state.variablesByReference.flatMap(
											([, values]: [number, any[]]) => values
										);
										return (
											variables.some(
												(value: any) =>
													value.name === 'depth' && value.value === '1'
											) &&
											variables.some(
												(value: any) =>
													value.name === 'value' && value.value === '1'
											)
										);
									},
									undefined,
									{ timeout: 10_000 }
								);
								await expect
									.poll(
										() =>
											page.locator('.debug-inline-values').allTextContents(),
										{ timeout: 10_000 }
									)
									.toEqual([expect.stringMatching(/\bdepth\s*=\s*1\b/u)]);
								const localsScope = page.locator('details.debug-scope').filter({
									has: page.locator('summary', { hasText: 'Locals' })
								});
								await localsScope.locator('summary').click();
								await page.locator('.debug-frame-select').first().click();
								await page.waitForFunction(
									(frameId) => {
										const state = (
											window as any
										).__wasmIdleDebug.getDebugState();
										return state.frameId === frameId && state.pausedLine === 6;
									},
									initialState.callStack[0].id,
									{ timeout: 10_000 }
								);
								await expect
									.poll(() =>
										localsScope.evaluate(
											(element) => (element as HTMLDetailsElement).open
										)
									)
									.toBe(false);
								expect(await beginTransportCapture()).toBe(true);
								await page
									.getByRole('button', { name: 'Next Line', exact: true })
									.click();
								await waitForSourceStop(
									page,
									{ functionName: 'descend', line: 7, sourcePath },
									10_000
								);
								await page.waitForFunction(
									() =>
										(window as any).__wasmIdleDebug.getDebugState().callStack
											.length === 100
								);
								const sample = await readTransportCapture();
								expect(sample.rspInput.overrun).toBe(false);
								expect(sample.dapOutput.overrun).toBe(false);
								expect(sample.rspInput.text).toContain('$qWasmCallStack');
								const pcReads = (
									sample.rspInput.text.match(/\$p0(?:[^#]*)#[0-9a-f]{2}/giu) || []
								).length;
								// The stop-scoped stack snapshot supplies caller PCs. Reading every
								// caller's p0 separately previously added 99 RSP round trips here.
								// Up to eight progressive argument labels can add one read each.
								expect(pcReads).toBeLessThanOrEqual(12);
								const responses: any[] = [];
								let pending = Buffer.from(sample.dapOutput.text);
								while (pending.length) {
									const headerEnd = pending.indexOf('\r\n\r\n');
									if (headerEnd < 0) break; // A background argument response may still be arriving.
									const lengthHeader = /Content-Length:\s*(\d+)/iu.exec(
										pending.subarray(0, headerEnd).toString()
									);
									expect(lengthHeader).not.toBeNull();
									const end = headerEnd + 4 + Number(lengthHeader![1]);
									if (end > pending.length) break;
									responses.push(
										JSON.parse(pending.subarray(headerEnd + 4, end).toString())
									);
									pending = pending.subarray(end);
								}
								const stackResponses = responses.filter(
									(response) =>
										response.type === 'response' &&
										response.command === 'stackTrace' &&
										Array.isArray(response.body?.stackFrames) &&
										response.body.stackFrames.every(
											(frame: { name: string }) => frame.name === 'descend'
										)
								);
								expect(
									stackResponses.map(
										(response) => response.body.stackFrames.length
									)
								).toEqual([1, 20, 20, 20, 20, 19]);
								const frames = stackResponses.flatMap(
									(response) => response.body.stackFrames
								);
								expect(frames).toHaveLength(100);
								for (const [index, frame] of frames.entries()) {
									expect(frame).toMatchObject({
										name: 'descend',
										source: { path: sourcePath },
										line: index === 0 ? 7 : 5
									});
									expect(frame.instructionPointerReference).toMatch(
										/^0x[0-9a-f]+$/iu
									);
									if (index > 0) {
										expect(frame.instructionPointerReference).toBe(
											frames[1].instructionPointerReference
										);
										expect(frame.instructionPointerReference).not.toBe(
											frames[0].instructionPointerReference
										);
									}
								}
								console.info(
									`[wasm-idle:deep-stack] ${JSON.stringify({ frames: frames.length, pcReads, rspBytes: sample.rspInput.bytes })}`
								);
								await page
									.getByRole('button', { name: 'Continue', exact: true })
									.click();
							} else if ('expectedArrayPageSize' in testCase) {
								const expand = page.getByRole('button', {
									name: 'Load children for values',
									exact: true
								});
								await expand.click();
								const rows = page.locator(
									'.debug-variable-children > ul > .debug-entry--local'
								);
								await expect
									.poll(() => rows.count(), { timeout: 10_000 })
									.toBe(testCase.expectedArrayPageSize);
								expect(await rows.locator('.debug-key').allTextContents()).toEqual(
									Array.from({ length: 50 }, (_, i) => `[${i}]`)
								);
								expect(
									await rows.locator('.debug-value').allTextContents()
								).toEqual(Array.from({ length: 50 }, (_, i) => String(i)));
								await page
									.getByRole('button', {
										name: 'Load more children for values',
										exact: true
									})
									.click();
								await expect
									.poll(() => rows.count(), { timeout: 10_000 })
									.toBe(100);
								expect(await rows.locator('.debug-key').allTextContents()).toEqual(
									Array.from({ length: 100 }, (_, i) => `[${i}]`)
								);
								expect(
									await rows.locator('.debug-value').allTextContents()
								).toEqual(Array.from({ length: 100 }, (_, i) => String(i)));
								const loaded = await page.evaluate(() => {
									const state = (window as any).__wasmIdleDebug.getDebugState();
									const variables = new Map<number, any[]>(
										state.variablesByReference
									);
									const array = Array.from(variables.values())
										.flat()
										.find((variable) => variable.name === 'values');
									const children = variables.get(array.variablesReference);
									if (!children) {
										throw new Error('Paged array children were not loaded');
									}
									return { array, children };
								});
								expect(loaded.array.indexedVariables).toBe(1000);
								expect(
									loaded.children.map(
										({ name, value }: { name: string; value: string }) => ({
											name,
											value
										})
									)
								).toEqual(
									Array.from({ length: 100 }, (_, i) => ({
										name: `[${i}]`,
										value: String(i)
									}))
								);
								await page
									.getByRole('button', { name: 'Next Line', exact: true })
									.click();
								await waitForSourceStop(
									page,
									{ functionName: 'main', line: 8, sourcePath },
									10_000
								);
								// Expansion persists, but each stop reloads only the first page
								// through the current frame's references.
								await expect
									.poll(() => rows.count(), { timeout: 10_000 })
									.toBe(testCase.expectedArrayPageSize);
								expect(await rows.locator('.debug-key').allTextContents()).toEqual(
									Array.from({ length: 50 }, (_, i) => `[${i}]`)
								);
								expect(
									await rows.locator('.debug-value').allTextContents()
								).toEqual(Array.from({ length: 50 }, (_, i) => String(i)));
								expect(
									await page
										.getByRole('button', {
											name: 'Collapse values',
											exact: true
										})
										.getAttribute('aria-expanded')
								).toBe('true');
								const resumedState = await page.evaluate(() =>
									(window as any).__wasmIdleDebug.getDebugState()
								);
								const resumedVariables = new Map<number, any[]>(
									resumedState.variablesByReference
								);
								const resumedLocals = resumedState.scopes.flatMap(
									(scope: { variablesReference: number; variables: any[] }) =>
										resumedVariables.get(scope.variablesReference) ??
										scope.variables
								);
								const resumedArray = resumedLocals.find(
									(variable: any) => variable.name === 'values'
								);
								expect(resumedArray).toMatchObject({ indexedVariables: 1000 });
								expect(
									resumedLocals.find((variable: any) => variable.name === 'ready')
								).toMatchObject({ value: '1' });
								const resumedChildren = resumedVariables.get(
									resumedArray.variablesReference
								);
								expect(
									resumedChildren?.map(
										({ name, value }: { name: string; value: string }) => ({
											name,
											value
										})
									)
								).toEqual(
									Array.from({ length: 50 }, (_, i) => ({
										name: `[${i}]`,
										value: String(i)
									}))
								);
								await page
									.getByRole('button', {
										name: 'Load more children for values',
										exact: true
									})
									.waitFor({ state: 'visible', timeout: 10_000 });
								await page
									.getByRole('button', { name: 'Continue', exact: true })
									.click();
							} else {
								const outputOwner = await ownerTransportProbe;
								expect(outputOwner).toBeDefined();
								// The UI intentionally retains only a 64 KiB tail. Capture the
								// real owner output events before that tail drops the begin marker.
								await outputOwner!.evaluate((limit) => {
									const scope = globalThis as any;
									const original = scope.postMessage;
									const capture = {
										text: '',
										overflow: false,
										restore: () => {
											scope.postMessage = original;
										}
									};
									scope.__wasmIdleBufferedOutput = capture;
									scope.postMessage = (message: any, ...args: any[]) => {
										if (
											message?.version === 1 &&
											message.type === 'event' &&
											message.event?.name === 'output' &&
											message.event.language === 'C' &&
											typeof message.event.data === 'string'
										) {
											const text = capture.text + message.event.data;
											capture.overflow ||= text.length > limit;
											capture.text = text.slice(0, limit);
										}
										return Reflect.apply(original, globalThis, [
											message,
											...args
										]);
									};
								}, testCase.expectedBufferedOutputBytes + 4096);
								try {
									expect(await beginTransportCapture()).toBe(true);
									await page
										.getByRole('button', { name: 'Continue', exact: true })
										.click();
									await waitForTerminalOutput(
										page,
										'lldb-buffer-input? ',
										30_000
									);
									await waitForTerminalOutput(page, 'lldb-buffer-stderr', 10_000);
									const captured = await outputOwner!.evaluate(() => {
										const capture = (globalThis as any)
											.__wasmIdleBufferedOutput;
										return {
											text: capture.text as string,
											overflow: capture.overflow as boolean
										};
									});
									expect(captured.overflow).toBe(false);
									const transcript = captured.text.replaceAll('\r\n', '\n');
									const stdout = transcript.replace('lldb-buffer-stderr\n', '');
									const startMarker = 'lldb-buffer-begin\n';
									const endMarker = '\nlldb-buffer-end\n';
									const start = stdout.indexOf(startMarker);
									const end = stdout.indexOf(
										endMarker,
										start + startMarker.length
									);
									expect(start).toBeGreaterThanOrEqual(0);
									expect(end).toBeGreaterThan(start);
									const payload = stdout.slice(start + startMarker.length, end);
									const expectedPayload = Array.from(
										{ length: testCase.expectedBufferedOutputBytes },
										(_, i) => String.fromCharCode(65 + (i % 26))
									).join('');
									expect(payload.length).toBe(
										testCase.expectedBufferedOutputBytes
									);
									expect(createHash('sha256').update(payload).digest('hex')).toBe(
										createHash('sha256').update(expectedPayload).digest('hex')
									);
									const sample = await readTransportCapture();
									expect(sample.stdout.bytes).toBeGreaterThanOrEqual(
										testCase.expectedBufferedOutputBytes
									);
									expect(sample.stdout.notifications).toBeGreaterThan(0);
									expect(sample.stdout.notifications).toBeLessThanOrEqual(2048);
									expect(sample.stderr.bytes).toBe('lldb-buffer-stderr\n'.length);
									console.info(
										`[wasm-idle:buffered-output] ${JSON.stringify({ bytes: sample.stdout.bytes, notifications: sample.stdout.notifications })}`
									);
									await typeTerminalLine(page, '73');
								} finally {
									await outputOwner!
										.evaluate(() => {
											const scope = globalThis as any;
											scope.__wasmIdleBufferedOutput?.restore();
											delete scope.__wasmIdleBufferedOutput;
										})
										.catch(() => undefined);
								}
							}
							await waitForTerminalOutput(page, testCase.expectedOutput, 10_000);
							await debugButton.waitFor({ state: 'visible', timeout: 10_000 });
							expect(pageErrors).toEqual([]);
							continue;
						}
						if ('keyboardStdin' in testCase) {
							const sourcePath = `/workspace/${testCase.activePath}`;
							await waitForSourceStop(page, {
								functionName: 'main',
								line: testCase.breakpointLine,
								sourcePath
							});
							await waitForTerminalOutput(page, 'lldb-first? ');
							const beforeInput = await readBrowserLifecycleMetrics(page);
							await page
								.getByRole('button', { name: 'Next Line', exact: true })
								.click();
							await page.waitForFunction(
								() => !(window as any).__wasmIdleDebug.getDebugState().paused,
								undefined,
								{ timeout: sourceStepBudgetMs }
							);
							// Each Enter must unblock fd_read without closing stdin. Keep the same
							// session alive for a second read, then let the program exit normally.
							await typeTerminalLine(page, '35');
							await waitForSourceStop(page, {
								functionName: 'main',
								line: testCase.keyboardStdin.nextLine,
								sourcePath
							});
							await page
								.getByRole('button', { name: 'Continue', exact: true })
								.click();
							await waitForTerminalOutput(page, 'lldb-first=35');
							await waitForTerminalOutput(page, 'lldb-second? ');
							const beforeSecondInput = await readBrowserLifecycleMetrics(page);
							expect(beforeSecondInput.createdDebug).toBe(beforeInput.createdDebug);
							expect(beforeSecondInput.terminatedDebug).toBe(
								beforeInput.terminatedDebug
							);
							await typeTerminalLine(page, '38');
							await waitForTerminalOutput(page, testCase.expectedOutput);
							await debugButton.waitFor({ state: 'visible', timeout: 5_000 });
							await expect
								.poll(
									async () =>
										(await readBrowserLifecycleMetrics(page)).activeDebug
								)
								.toBe(0);
							expect(pageErrors).toEqual([]);
							continue;
						}
						if ('injectStaleGeneration' in testCase) {
							const injected = await injectDebugWorkerFault(
								page,
								'injectStaleGeneration'
							);
							expect(injected).toBe(true);
							const stateAfterFault = await page.evaluate(() =>
								(window as any).__wasmIdleDebug.getDebugState()
							);
							expect(stateAfterFault.paused).toBe(true);
							const transcriptAfterFault =
								(await page
									.locator('[data-testid="terminal-debug-output"]')
									.textContent()) || '';
							expect(transcriptAfterFault).not.toContain('stale-generation-output');
						}
						if ('workerFailures' in testCase) {
							for (const worker of testCase.workerFailures) {
								const beforeFailure = await readBrowserLifecycleMetrics(page);
								const injected = await injectDebugWorkerFault(
									page,
									'terminateWorker',
									worker
								);
								expect(injected).toBe(true);
								console.info(`[wasm-idle:lldb-worker-crash] injected ${worker}`);
								await debugButton.waitFor({
									state: 'visible',
									timeout: Number(
										process.env.WASM_IDLE_DEBUG_DISCONNECT_TIMEOUT_MS || '5000'
									)
								});
								await expect
									.poll(
										async () =>
											(await readBrowserLifecycleMetrics(page)).terminated,
										{ timeout: 5_000 }
									)
									.toBeGreaterThanOrEqual(beforeFailure.terminated + 2);
								const failedState = await page.evaluate(() =>
									(window as any).__wasmIdleDebug.getDebugState()
								);
								expect(failedState.paused).toBe(false);
								console.info(`[wasm-idle:lldb-worker-crash] recovered ${worker}`);
								if (worker !== testCase.workerFailures.at(-1)) {
									await debugButton.click();
									await page
										.getByRole('button', { name: 'Stop Debug' })
										.waitFor({ state: 'visible', timeout: 120_000 });
									await page
										.locator('.debug-status-pill--paused')
										.waitFor({ state: 'visible', timeout: 120_000 });
									console.info(
										`[wasm-idle:lldb-worker-crash] relaunched after ${worker}`
									);
								}
							}
							await page.evaluate(() =>
								(window as any).__wasmIdleDebug.setBreakpoints([])
							);
							await debugButton.click();
							await page
								.getByRole('button', { name: 'Stop Debug' })
								.waitFor({ state: 'visible', timeout: 120_000 });
							await page
								.locator('.debug-status-pill--paused')
								.waitFor({ state: 'visible', timeout: 120_000 });
							await page.locator('button[aria-label="Continue"]').click();
							await page.waitForFunction(
								(expectedOutput) =>
									document
										.querySelector('[data-testid="terminal-debug-output"]')
										?.textContent?.includes(expectedOutput),
								testCase.expectedOutput,
								{ timeout: 120_000 }
							);
							await debugButton.waitFor({ state: 'visible' });
							console.info('[wasm-idle:lldb-worker-crash] final run completed');
							expect(pageErrors).toEqual([]);
							continue;
						}

						if (!('breakpointSourcePath' in testCase)) {
							await page.locator('button[aria-label="Next Line"]').click();
							await page.waitForFunction((previousLine) => {
								const metric = Array.from(
									document.querySelectorAll('.debug-metric')
								).find(
									(element) =>
										element.querySelector('span')?.textContent?.trim() ===
										'Line'
								);
								return (
									document.querySelector('.debug-status-pill--paused') != null &&
									metric?.querySelector('strong')?.textContent?.trim() !==
										previousLine
								);
							}, stepStartLine);
						}
						if (requireLldbDebug && testCase.backend === 'lldb') {
							// The navigable pause precedes scope metadata. Wait for the details
							// before snapshotting references used by the variable assertions below.
							await page.waitForFunction(
								() => {
									const state = (window as any).__wasmIdleDebug.getDebugState();
									return state.paused && state.scopes.length > 0;
								},
								undefined,
								{ timeout: 10_000 }
							);
							const debugState = await page.evaluate(() =>
								(window as any).__wasmIdleDebug.getDebugState()
							);
							expect(debugState.paused).toBe(true);
							expect(debugState.frameId).toBeTypeOf('number');
							expect(debugState.scopes.length).toBeGreaterThan(0);
							await page.waitForFunction(
								() => {
									const state = (window as any).__wasmIdleDebug.getDebugState();
									return state.scopes
										.filter(
											(scope: any) =>
												!scope.expensive &&
												/^(locals|arguments)$/iu.test(scope.name)
										)
										.every((scope: any) =>
											state.variablesByReference.some(
												([reference]: [number]) =>
													reference === scope.variablesReference
											)
										);
								},
								undefined,
								{ timeout: 10_000 }
							);

							const loadedVariables = [];
							for (const scope of debugState.scopes) {
								if (scope.variablesReference <= 0) continue;
								try {
									loadedVariables.push(
										...(await page.evaluate(
											(variablesReference) =>
												(window as any).__wasmIdleDebug.loadDebugVariables(
													variablesReference
												),
											scope.variablesReference
										))
									);
								} catch (error) {
									await page.waitForTimeout(100);
									const transcript =
										(await page
											.locator('[data-testid="terminal-debug-output"]')
											.textContent()
											.catch(() => '')) || '';
									const failedState = await page
										.evaluate(() =>
											(window as any).__wasmIdleDebug.getDebugState()
										)
										.catch(() => null);
									throw new Error(
										`${testCase.language} failed to lazily load the ${scope.name} scope\n${JSON.stringify(
											{
												error:
													error instanceof Error
														? error.stack || error.message
														: String(error),
												scope,
												scopes: debugState.scopes,
												failedState,
												consoleTail: consoleMessages.slice(-80),
												pageErrors,
												transcript
											},
											null,
											2
										)}`
									);
								}
							}
							expect(loadedVariables).toEqual(
								expect.arrayContaining([
									expect.objectContaining(testCase.expectedLocal)
								])
							);
							if ('expectedWatch' in testCase) {
								await page
									.locator('.watch-row input')
									.fill(testCase.expectedWatch.expression);
								await page.locator('.watch-add').click();
								const watchEntry = page.locator('.debug-entry--watch').filter({
									has: page.locator('.debug-expression', {
										hasText: testCase.expectedWatch.expression
									})
								});
								await expect
									.poll(
										async () =>
											(
												await watchEntry
													.locator('.debug-value')
													.textContent()
											)?.trim(),
										{ timeout: 30_000 }
									)
									.toBe(testCase.expectedWatch.value);
							}
							if ('expectedVariableTrees' in testCase) {
								for (const expectedTree of testCase.expectedVariableTrees) {
									const parent = loadedVariables.find(
										(variable) => variable.name === expectedTree.parent
									);
									if (!parent) {
										throw new Error(
											`${testCase.language} did not expose ${expectedTree.parent}`
										);
									}
									expect(parent).toMatchObject({
										name: expectedTree.parent,
										variablesReference: expect.any(Number)
									});
									expect(parent.variablesReference).toBeGreaterThan(0);
									const children = await page.evaluate(
										(variablesReference) =>
											(window as any).__wasmIdleDebug.loadDebugVariables(
												variablesReference
											),
										parent.variablesReference
									);
									expect(children).toEqual(
										expect.arrayContaining(
											expectedTree.variables.map((variable) =>
												expect.objectContaining(variable)
											)
										)
									);
								}
							}
							if ('expectedVariableValueIncludes' in testCase) {
								for (const expectedVariable of testCase.expectedVariableValueIncludes) {
									const variable = loadedVariables.find(
										(candidate) => candidate.name === expectedVariable.name
									);
									expect(variable?.value).toContain(expectedVariable.value);
								}
							}
							if ('expectedPersistentVariable' in testCase) {
								const scope = page.locator('details.debug-scope').filter({
									has: page.locator('summary', { hasText: 'Locals' })
								});
								await scope
									.getByRole('button', {
										name: `Load children for ${testCase.expectedPersistentVariable}`,
										exact: true
									})
									.click();
								await expect
									.poll(() =>
										scope
											.locator('.debug-variable-children .debug-value')
											.allTextContents()
									)
									.toContain('4');
								await scope
									.getByRole('button', {
										name: `Add watch for ${testCase.expectedPersistentVariable}`,
										exact: true
									})
									.click();
								await expect
									.poll(() => page.locator('.debug-expression').allTextContents())
									.toContain('values');
								await page
									.getByRole('button', {
										name: 'Expand watch values',
										exact: true
									})
									.click();
								await page
									.getByRole('button', { name: 'Next Line', exact: true })
									.click();
								await expect
									.poll(
										() =>
											scope
												.locator('.debug-entry--changed .debug-value')
												.allTextContents(),
										{ timeout: 30_000 }
									)
									.toContain('5');
								expect(
									await scope
										.getByRole('button', {
											name: 'Collapse values',
											exact: true
										})
										.getAttribute('aria-expanded')
								).toBe('true');
								const liveLine = await readPausedLine(page);
								await page.getByText(/^Recent stops \(/u).click();
								await page
									.getByRole('button', { name: /^#\d+ /u })
									.first()
									.click();
								await expect
									.poll(() =>
										page
											.getByText(
												'Recorded values. Execution controls apply to the current stop.',
												{
													exact: true
												}
											)
											.isVisible()
									)
									.toBe(true);
								expect(await readPausedLine(page)).toBe(liveLine);
								await page
									.getByRole('button', {
										name: 'Back to live values',
										exact: true
									})
									.click();
							}
							const loadedState = await page.evaluate(() =>
								(window as any).__wasmIdleDebug.getDebugState()
							);
							expect(loadedState.variablesByReference.length).toBeGreaterThan(0);
							if ('expectedMemoryInspector' in testCase) {
								const referenceInput = page.getByLabel('Memory reference');
								const offsetInput = page.getByLabel('Memory offset');
								const countInput = page.getByLabel('Memory byte count');
								expect(await referenceInput.inputValue()).toBe('0x0');
								expect(await offsetInput.inputValue()).toBe('0');
								expect(await countInput.inputValue()).toBe(
									String(testCase.expectedMemoryInspector.count)
								);
								await page
									.locator('.debug-memory-read')
									.evaluate((button: HTMLButtonElement) => button.click());
								const cdpSession = await context.newCDPSession(page);
								await new Promise((resolve) => setTimeout(resolve, 2_000));
								const firstPageResponse = await cdpSession.send(
									'Runtime.evaluate',
									{
										expression: `({
										error: document.querySelector('.debug-memory-error')?.textContent?.trim() ?? '',
										bytes: Array.from(document.querySelectorAll('.debug-memory-byte'), (node) => node.textContent?.trim() ?? '')
									})`,
										returnByValue: true
									}
								);
								const firstPage = firstPageResponse.result.value as {
									bytes: string[];
									error: string;
								};
								expect(
									firstPage,
									JSON.stringify({
										consoleTail: consoleMessages.slice(-80),
										pageErrors
									})
								).toMatchObject({
									error: '',
									bytes: expect.any(Array)
								});
								const displayedBytes = firstPage.bytes;
								expect(displayedBytes).toHaveLength(
									testCase.expectedMemoryInspector.count
								);
								for (const byte of displayedBytes) {
									expect(byte.trim()).toMatch(/^[0-9a-f]{2}$/u);
								}
								await cdpSession.send('Runtime.evaluate', {
									expression: `Array.from(document.querySelectorAll('button')).find((button) => button.textContent?.trim() === 'Next')?.click()`
								});
								await new Promise((resolve) => setTimeout(resolve, 2_000));
								const nextOffsetResponse = await cdpSession.send(
									'Runtime.evaluate',
									{
										expression: `document.querySelector('[aria-label="Memory offset"]')?.value`,
										returnByValue: true
									}
								);
								expect(nextOffsetResponse.result.value).toBe(
									String(testCase.expectedMemoryInspector.count)
								);
								await cdpSession.send('Runtime.evaluate', {
									expression: `Array.from(document.querySelectorAll('button')).find((button) => button.textContent?.trim() === 'Previous')?.click()`
								});
								await new Promise((resolve) => setTimeout(resolve, 2_000));
								const previousOffsetResponse = await cdpSession.send(
									'Runtime.evaluate',
									{
										expression: `document.querySelector('[aria-label="Memory offset"]')?.value`,
										returnByValue: true
									}
								);
								expect(previousOffsetResponse.result.value).toBe('0');
								const inspectLabel = `Inspect memory for ${testCase.expectedMemoryInspector.variable}`;
								await cdpSession.send('Runtime.evaluate', {
									expression: `Array.from(document.querySelectorAll('button')).find((button) => button.getAttribute('aria-label') === ${JSON.stringify(inspectLabel)})?.click()`
								});
								const selectedInputsResponse = await cdpSession.send(
									'Runtime.evaluate',
									{
										expression: `({
											reference: document.querySelector('[aria-label="Memory reference"]')?.value,
											offset: document.querySelector('[aria-label="Memory offset"]')?.value
										})`,
										returnByValue: true
									}
								);
								const selectedInputs = selectedInputsResponse.result.value as {
									offset: string;
									reference: string;
								};
								expect(selectedInputs.reference).not.toBe('');
								expect(selectedInputs.reference).not.toBe('0x0');
								expect(selectedInputs.offset).toBe('0');
							}
							const memory = await page.evaluate(() =>
								(window as any).__wasmIdleDebug.readDebugMemory('0x0', 0, 4)
							);
							expect(memory).toMatchObject({
								data: expect.any(Array),
								unreadableBytes: 0
							});
							expect(memory.data).toHaveLength(4);
							if ('expectedMemoryWrite' in testCase) {
								const variable = loadedVariables.find(
									(candidate) =>
										candidate.name === testCase.expectedMemoryWrite.variable
								);
								expect(variable?.memoryReference).toBeTypeOf('string');
								if (!variable?.memoryReference) {
									throw new Error(
										`${testCase.language} did not expose a memory reference for ${testCase.expectedMemoryWrite.variable}`
									);
								}
								await page
									.getByLabel('Memory reference')
									.fill(variable.memoryReference);
								await page.getByLabel('Memory offset').fill('0');
								await page
									.getByLabel('Memory write bytes')
									.fill(
										testCase.expectedMemoryWrite.data
											.map((byte) => byte.toString(16).padStart(2, '0'))
											.join(' ')
									);
								await page.getByLabel('Write memory').click();
								await expect
									.poll(
										async () =>
											(
												await page
													.locator('.debug-memory-write-status')
													.textContent()
											)?.trim() || '',
										{ timeout: 30_000 }
									)
									.toContain('4 bytes written');
								const writtenMemory = await page.evaluate(
									(memoryReference) =>
										(window as any).__wasmIdleDebug.readDebugMemory(
											memoryReference,
											0,
											4
										),
									variable.memoryReference
								);
								expect(writtenMemory).toMatchObject({
									data: testCase.expectedMemoryWrite.data,
									unreadableBytes: 0
								});
							}
							if ('expectedDataBreakpoint' in testCase) {
								const variable = loadedVariables.find(
									(candidate) =>
										candidate.name === testCase.expectedDataBreakpoint.variable
								);
								expect(variable?.memoryReference).toBeTypeOf('string');
								if (!variable?.memoryReference) {
									throw new Error(
										`${testCase.language} did not expose a memory reference for ${testCase.expectedDataBreakpoint.variable}`
									);
								}
								await page
									.getByLabel('Memory reference')
									.fill(variable.memoryReference);
								const watchOffset =
									'offset' in testCase.expectedDataBreakpoint
										? testCase.expectedDataBreakpoint.offset
										: 0;
								const watchBytes =
									'bytes' in testCase.expectedDataBreakpoint
										? testCase.expectedDataBreakpoint.bytes
										: 4;
								await page.getByLabel('Memory offset').fill(String(watchOffset));
								await page.getByLabel('Memory byte count').fill(String(watchBytes));
								await page
									.getByLabel('Data breakpoint access')
									.selectOption(testCase.expectedDataBreakpoint.accessType);
								await page.getByLabel('Set data breakpoint').click();
								await expect
									.poll(
										async () =>
											(
												await page
													.locator('.debug-data-breakpoint-status')
													.textContent()
											)?.trim() || '',
										{ timeout: 30_000 }
									)
									.toContain(testCase.expectedDataBreakpoint.accessType);
								if ('initialData' in testCase.expectedDataBreakpoint) {
									const readOffset =
										'readOffset' in testCase.expectedDataBreakpoint
											? testCase.expectedDataBreakpoint.readOffset
											: 0;
									const initialMemory = await page.evaluate(
										({ count, memoryReference, offset }) =>
											(window as any).__wasmIdleDebug.readDebugMemory(
												memoryReference,
												offset,
												count
											),
										{
											count: testCase.expectedDataBreakpoint.initialData
												.length,
											memoryReference: variable.memoryReference,
											offset: readOffset
										}
									);
									expect(initialMemory).toMatchObject({
										data: testCase.expectedDataBreakpoint.initialData,
										unreadableBytes: 0
									});
								}
							}
							if ('testId' in testCase && testCase.testId === 'c-basic') {
								const workerMetrics = await readBrowserLifecycleMetrics(page);
								const linearMemoryLimits = {
									lldb: Number(
										process.env
											.WASM_IDLE_DEBUG_LLDB_LINEAR_MEMORY_LIMIT_BYTES ||
											String(320 * 1024 * 1024)
									),
									target: Number(
										process.env
											.WASM_IDLE_DEBUG_TARGET_LINEAR_MEMORY_LIMIT_BYTES ||
											String(80 * 1024 * 1024)
									)
								};
								for (const worker of ['lldb', 'target'] as const) {
									expect(
										workerMetrics.linearMemory[worker].samples,
										`${worker} worker did not report linear-memory telemetry`
									).toBeGreaterThan(0);
									expect(
										workerMetrics.linearMemory[worker].peakBytes
									).toBeLessThanOrEqual(linearMemoryLimits[worker]);
								}
								console.info(
									`[wasm-idle:lldb-linear-memory] ${JSON.stringify({
										limits: linearMemoryLimits,
										workers: workerMetrics.linearMemory
									})}`
								);
							}
							if ('expectedFrameLocals' in testCase) {
								const expectedFrameFunction =
									'expectedFrameFunction' in testCase
										? testCase.expectedFrameFunction
										: 'recurse';
								await page.waitForFunction(
									({ functionName, count }) =>
										(window as any).__wasmIdleDebug
											.getDebugState()
											.callStack.filter((frame: { functionName?: string }) =>
												frame.functionName?.includes(functionName)
											).length === count,
									{
										functionName: expectedFrameFunction,
										count: testCase.expectedFrameLocals.length
									}
								);
								const frameState = await page.evaluate(() =>
									(window as any).__wasmIdleDebug.getDebugState()
								);
								const recursiveFrames = frameState.callStack.filter(
									(frame: { id?: number; functionName?: string }) =>
										frame.functionName?.includes(expectedFrameFunction)
								);
								expect(recursiveFrames).toHaveLength(
									testCase.expectedFrameLocals.length
								);
								expect(
									new Set(
										recursiveFrames.map((frame: { id?: number }) => frame.id)
									).size
								).toBe(recursiveFrames.length);
								await page.waitForFunction(
									({ frames, expected }) => {
										const state = (
											window as any
										).__wasmIdleDebug.getDebugState();
										return frames.every((frame: any, index: number) => {
											const current = state.callStack.find(
												(entry: any) => entry.id === frame.id
											);
											const label =
												current?.displayName ??
												current?.argumentsSummary ??
												'';
											return new RegExp(
												`\\b${expected[index].name}\\s*=\\s*${expected[index].value}\\b`
											).test(label);
										});
									},
									{
										frames: recursiveFrames,
										expected: testCase.expectedFrameLocals
									},
									{ timeout: 10_000 }
								);
								const summarizedState = await page.evaluate(() =>
									(window as any).__wasmIdleDebug.getDebugState()
								);
								// Filling caller labels must preserve the selected frame and its editor values.
								expect(summarizedState.frameId).toBe(debugState.frameId);
								for (
									let index = 0;
									index < testCase.expectedFrameLocals.length;
									index += 1
								) {
									const frame = recursiveFrames[index];
									expect(frame.id).toBeTypeOf('number');
									await page.evaluate(
										(frameId) =>
											(window as any).__wasmIdleDebug.selectDebugFrame(
												frameId
											),
										frame.id
									);
									const selectedState = await page.evaluate(() =>
										(window as any).__wasmIdleDebug.getDebugState()
									);
									expect(selectedState.frameId).toBe(frame.id);
									await expect
										.poll(
											() =>
												page.evaluate(() => {
													const state = (
														window as any
													).__wasmIdleDebug.getDebugState();
													return state.variablesByReference.flatMap(
														([, values]: [number, any[]]) => values
													);
												}),
											{ timeout: 10_000 }
										)
										.toEqual(
											expect.arrayContaining([
												expect.objectContaining(
													testCase.expectedFrameLocals[index]
												)
											])
										);
									const expectedArgument = testCase.expectedFrameLocals[index];
									const frameLabel = await page
										.locator(`.debug-frame-select[data-frame-id="${frame.id}"]`)
										.textContent();
									expect(frameLabel).toMatch(
										new RegExp(
											`\\b${expectedArgument.name}\\s*=\\s*${expectedArgument.value}\\b`
										)
									);
									// This fixture also has a local doubled; it must never be represented as an argument.
									expect(frameLabel).not.toMatch(/\bdoubled\s*=/u);
								}
							}
							if ('breakpointSourcePath' in testCase) {
								const helperPausedLine = await readPausedLine(page);
								expect(helperPausedLine).toBe(`L${testCase.expectedPausedLine}`);
								await page
									.locator(
										`.file-tab.active[title="${testCase.breakpointSourcePath}"]`
									)
									.waitFor({ state: 'visible' });
								const helperSource = testCase.workspaceFiles.find(
									(file) => file.path === testCase.breakpointSourcePath
								)?.content;
								expect(helperSource).toBeDefined();
								await page.waitForFunction(
									(source) =>
										(window as any).__wasmIdleDebug.getEditorValue() === source,
									helperSource
								);
								await page.waitForFunction(
									(sourcePath) =>
										(window as any).__wasmIdleDebug
											.getDebugState()
											.callStack.some(
												(frame: { sourcePath?: string }) =>
													frame.sourcePath === sourcePath
											),
									`/workspace/${testCase.activePath}`
								);
								const multiSourceState = await page.evaluate(() =>
									(window as any).__wasmIdleDebug.getDebugState()
								);
								const helperFrame = multiSourceState.callStack.find(
									(frame: { sourcePath?: string }) =>
										frame.sourcePath ===
										`/workspace/${testCase.breakpointSourcePath}`
								);
								const mainFrame = multiSourceState.callStack.find(
									(frame: { sourcePath?: string }) =>
										frame.sourcePath === `/workspace/${testCase.activePath}`
								);
								expect(helperFrame?.id).toBeTypeOf('number');
								expect(mainFrame?.id).toBeTypeOf('number');
								const editedMainSource = `${testCase.source}
// edited while paused in ${testCase.breakpointSourcePath}`;
								const workspaceReplaced = await page.evaluate(
									async ({ activePath, activeSourcePath, editedMainSource }) =>
										await (window as any).__wasmIdleDebug.setWorkspaceFiles(
											[{ path: activePath, content: editedMainSource }],
											activeSourcePath
										),
									{
										activePath: testCase.activePath,
										activeSourcePath: testCase.breakpointSourcePath,
										editedMainSource
									}
								);
								expect(workspaceReplaced).toBe(true);
								const callStackPanel = page.locator('.debug-panel').filter({
									has: page.locator('h3', { hasText: 'Call Stack' })
								});
								const mainFrameButton = callStackPanel.locator(
									`.debug-frame-select[data-frame-id="${mainFrame.id}"]`
								);
								await mainFrameButton.click();
								await page
									.locator(`.file-tab.active[title="${testCase.activePath}"]`)
									.waitFor({ state: 'visible' });
								await page.waitForFunction(
									(source) =>
										(window as any).__wasmIdleDebug.getEditorValue() === source,
									editedMainSource
								);
								await page.waitForFunction((sourcePath) => {
									const state = (window as any).__wasmIdleDebug.getDebugState();
									return (
										state.paused &&
										state.sourcePath === sourcePath &&
										state.pausedSourcePath === sourcePath &&
										state.sourceRevisionStale &&
										state.pausedLine === null
									);
								}, `/workspace/${testCase.activePath}`);
								const helperFrameButton = callStackPanel.locator(
									`.debug-frame-select[data-frame-id="${helperFrame.id}"]`
								);
								await helperFrameButton.click();
								await page
									.locator(
										`.file-tab.active[title="${testCase.breakpointSourcePath}"]`
									)
									.waitFor({ state: 'visible' });
								await page.waitForFunction(
									(source) =>
										(window as any).__wasmIdleDebug.getEditorValue() === source,
									helperSource
								);
								await page.waitForFunction(
									({ sourcePath, pausedLine }) => {
										const state = (
											window as any
										).__wasmIdleDebug.getDebugState();
										return (
											state.paused &&
											state.sourcePath === sourcePath &&
											state.pausedSourcePath === sourcePath &&
											!state.sourceRevisionStale &&
											state.pausedLine === pausedLine
										);
									},
									{
										sourcePath: `/workspace/${testCase.breakpointSourcePath}`,
										pausedLine: testCase.expectedPausedLine
									}
								);
								expect(helperPausedLine).toBe(`L${testCase.expectedPausedLine}`);
							}
						}
						if (
							requireLldbDebug &&
							testCase.backend === 'lldb' &&
							testCase.activePath === 'main.c'
						) {
							await page.evaluate(
								async (source) =>
									await (window as any).__wasmIdleDebug.setEditorValue(
										`${source}\n// edited after the LLDB artifact was compiled`
									),
								testCase.source
							);
							await page.waitForFunction(() =>
								Array.from(document.querySelectorAll('.debug-metric')).some(
									(metric) =>
										metric.querySelector('span')?.textContent?.trim() ===
											'Source' &&
										metric.querySelector('strong')?.textContent?.trim() ===
											'Changed'
								)
							);
							expect(await readPausedLine(page)).toBe('—');
						}
						await page.locator('button[aria-label="Continue"]').click();
						if ('stdinAfterPrompt' in testCase) {
							await page.waitForFunction(
								(expectedPrompt) =>
									document
										.querySelector('[data-testid="terminal-debug-output"]')
										?.textContent?.includes(expectedPrompt),
								testCase.expectedPrompt
							);
							await typeTerminalLine(page, testCase.stdinAfterPrompt.trimEnd());
						}
						if ('transportStress' in testCase) {
							await page
								.locator('.debug-status-pill--active')
								.waitFor({ state: 'visible' });
							const beforeStress = await readBrowserLifecycleMetrics(page);
							const stressPauseTimeoutMs = Number(
								process.env.WASM_IDLE_DEBUG_TRANSPORT_PAUSE_TIMEOUT_MS || '5000'
							);
							try {
								if (testCase.transportStress === 'output') {
									expect(await beginTransportCapture()).toBe(true);
									const saturation = await saturateDebugOutputAndPause(
										page,
										3_000
									);
									expect(saturation).toMatchObject({
										pauseRequested: true,
										stdout: {
											available: expect.any(Number),
											capacity: expect.any(Number)
										},
										stderr: {
											available: expect.any(Number),
											capacity: expect.any(Number)
										}
									});
									if (!saturation)
										throw new Error('output saturation hook is unavailable');
									for (const channel of [saturation.stdout, saturation.stderr]) {
										expect(channel.available).toBeGreaterThanOrEqual(
											channel.capacity - 16_384
										);
									}
								} else {
									await page.waitForFunction(
										(expectedPrompt) =>
											document
												.querySelector(
													'[data-testid="terminal-debug-output"]'
												)
												?.textContent?.includes(expectedPrompt),
										testCase.expectedPrompt
									);
									const pauseRequested = await page.evaluate(() => {
										const button = document.querySelector<HTMLButtonElement>(
											'button[aria-label="Pause"]'
										);
										if (!button || button.disabled) return false;
										button.click();
										return true;
									});
									expect(pauseRequested).toBe(true);
									// Supply input while Pause is pending; native fd_read cannot service
									// the guest interrupt until the host read returns.
									await typeTerminalLine(page, '73');
								}
								await page
									.locator('.debug-status-pill--paused')
									.waitFor({ state: 'visible', timeout: stressPauseTimeoutMs })
									.catch(async (cause) => {
										let timer: ReturnType<typeof setTimeout> | undefined;
										try {
											const snapshot = await Promise.race([
												Promise.all([
													page.evaluate(() => ({
														state: (
															window as any
														).__wasmIdleDebug.getDebugState(),
														terminalTail: document
															.querySelector(
																'[data-testid="terminal-debug-output"]'
															)
															?.textContent?.slice(-3000)
													})),
													(await ownerTransportProbe)?.evaluate(() =>
														(
															globalThis as any
														).__wasmIdleOwnerDebugTransport.saturationState()
													),
													readTransportCapture().then((sample) =>
														Object.fromEntries(
															Object.entries(sample).map(
																([key, value]) => [
																	key,
																	{
																		...(value as any),
																		text: (
																			value as any
																		).text?.slice(-4000)
																	}
																]
															)
														)
													)
												]),
												new Promise((resolve) => {
													timer = setTimeout(
														() => resolve('diagnostic timed out'),
														3000
													);
												})
											]);
											throw new Error(
												`Stress Pause did not complete within ${stressPauseTimeoutMs}ms: ${JSON.stringify({ snapshot, pageErrors, consoleTail: consoleMessages.slice(-10) })}`,
												{ cause }
											);
										} finally {
											clearTimeout(timer);
										}
									});
								const pausedStressState = await page.evaluate(() =>
									(window as any).__wasmIdleDebug.getDebugState()
								);
								expect(pausedStressState.paused).toBe(true);
								if (testCase.transportStress === 'output')
									await assertDebugPauseOutputSaturation(page);
							} finally {
								if (testCase.transportStress === 'output')
									await releaseDebugOutputReads(page);
							}
							if (testCase.transportStress === 'stdin') {
								const pausedMetrics = await readBrowserLifecycleMetrics(page);
								expect(pausedMetrics.createdDebug).toBe(beforeStress.createdDebug);
								expect(pausedMetrics.terminatedDebug).toBe(
									beforeStress.terminatedDebug
								);
								await page
									.getByRole('button', { name: 'Continue', exact: true })
									.click();
								await waitForTerminalOutput(
									page,
									testCase.expectedAfterInputOutput
								);
							}
							await page.getByRole('button', { name: 'Stop Debug' }).click();
							await debugButton.waitFor({
								state: 'visible',
								timeout: Number(
									process.env.WASM_IDLE_DEBUG_DISCONNECT_TIMEOUT_MS ||
										String(stressPauseTimeoutMs * 2)
								)
							});
							await expect
								.poll(
									async () =>
										(await readBrowserLifecycleMetrics(page)).terminated,
									{ timeout: 5_000 }
								)
								.toBeGreaterThanOrEqual(beforeStress.terminated + 2);
							await page.evaluate(
								async (source) =>
									await (window as any).__wasmIdleDebug.setEditorValue(source),
								testCase.recoverySource
							);
							await page.evaluate(() =>
								(window as any).__wasmIdleDebug.setBreakpoints([])
							);
							await debugButton.click();
							await page
								.getByRole('button', { name: 'Stop Debug' })
								.waitFor({ state: 'visible', timeout: 120_000 });
							await page
								.locator('.debug-status-pill--paused')
								.waitFor({ state: 'visible', timeout: 120_000 });
							await page.locator('button[aria-label="Continue"]').click();
							await page.waitForFunction(
								(expectedOutput) =>
									document
										.querySelector('[data-testid="terminal-debug-output"]')
										?.textContent?.includes(expectedOutput),
								testCase.recoveryOutput,
								{ timeout: 120_000 }
							);
							await debugButton.waitFor({ state: 'visible' });
							await expect
								.poll(
									async () =>
										(await readBrowserLifecycleMetrics(page)).terminated,
									{ timeout: 5_000 }
								)
								.toBeGreaterThanOrEqual(beforeStress.terminated + 4);
							const recoveredMetrics = await readBrowserLifecycleMetrics(page);
							expect(recoveredMetrics.created).toBeGreaterThanOrEqual(
								beforeStress.created + 2
							);
							expect(recoveredMetrics.active).toBeLessThanOrEqual(
								beforeStress.active - 2
							);
							console.info(
								`[wasm-idle:lldb-transport-stress] ${JSON.stringify({
									kind: testCase.transportStress,
									pauseOutcome: 'paused',
									before: beforeStress,
									after: recoveredMetrics
								})}`
							);
							expect(pageErrors).toEqual([]);
							continue;
						}
						if (
							'afterContinue' in testCase &&
							testCase.afterContinue === 'disconnect'
						) {
							await page
								.locator('.debug-status-pill--active')
								.waitFor({ state: 'visible' });
							await page.waitForTimeout(250);
							await page.getByRole('button', { name: 'Stop Debug' }).click();
							await debugButton.waitFor({
								state: 'visible',
								timeout: Number(
									process.env.WASM_IDLE_DEBUG_DISCONNECT_TIMEOUT_MS || '5000'
								)
							});
						} else if (
							'afterContinue' in testCase &&
							testCase.afterContinue === 'relaunch'
						) {
							await page
								.locator('.debug-status-pill--active')
								.waitFor({ state: 'visible' });
							const repeatCount = Number(
								process.env.WASM_IDLE_DEBUG_RELAUNCH_COUNT || testCase.repeatCount
							);
							if (
								!Number.isSafeInteger(repeatCount) ||
								repeatCount < testCase.repeatCount
							) {
								throw new Error(
									`WASM_IDLE_DEBUG_RELAUNCH_COUNT must be an integer greater than or equal to ${testCase.repeatCount}`
								);
							}
							await page.requestGC();
							const baselineMetrics = await readBrowserLifecycleMetrics(page);
							expect(baselineMetrics.activeDebug).toBe(2);
							expect(baselineMetrics.usedJsHeapSize).toBeGreaterThan(0);
							const heapGrowthLimit = Number(
								process.env.WASM_IDLE_DEBUG_HEAP_GROWTH_LIMIT_BYTES ||
									String(64 * 1024 * 1024)
							);
							let latestMetrics = baselineMetrics;
							const lifecycleMetrics = [baselineMetrics];
							for (let run = 1; run < repeatCount; run += 1) {
								const pausedStatus = page.locator('.debug-status-pill--paused');
								try {
									await page
										.getByRole('button', { name: 'Restart Debug' })
										.click();
									await pausedStatus.waitFor({ state: 'hidden' });
									await pausedStatus.waitFor({
										state: 'visible',
										timeout: 120_000
									});
								} catch (error) {
									const failureMetrics = await readBrowserLifecycleMetrics(
										page
									).catch(() => null);
									const debugState = await page
										.evaluate(() =>
											(window as any).__wasmIdleDebug.getDebugState()
										)
										.catch(() => null);
									const debugMetrics = await page
										.evaluate(() =>
											Array.from(
												document.querySelectorAll('.debug-metric')
											).map((metric) => metric.textContent?.trim() || '')
										)
										.catch(() => []);
									const transcript =
										(await page
											.locator('[data-testid="terminal-debug-output"]')
											.textContent()
											.catch(() => '')) || '';
									const previewStatus = await page.request
										.get(previewServer.browserUrl)
										.then((response) => response.status())
										.catch(() => null);
									throw new Error(
										`C LLDB relaunch ${run + 1}/${repeatCount} did not pause\n${JSON.stringify(
											{
												error:
													error instanceof Error
														? error.stack || error.message
														: String(error),
												failureMetrics,
												debugState,
												debugMetrics,
												pageClosed: page.isClosed(),
												pageUrl: page.url(),
												previewStatus,
												consoleTail: consoleMessages.slice(-80),
												pageErrors,
												requestFailures: requestFailures.slice(-80),
												transcript
											},
											null,
											2
										)}`
									);
								}
								latestMetrics = await readBrowserLifecycleMetrics(page);
								lifecycleMetrics.push(latestMetrics);
								console.info(
									`[wasm-idle:lldb-relaunch] ${JSON.stringify({ run: run + 1, repeatCount, metrics: latestMetrics })}`
								);
								expect(latestMetrics.activeDebug).toBe(2);
								expect(latestMetrics.peakActive).toBeLessThanOrEqual(2);
								expect(
									latestMetrics.created - baselineMetrics.created
								).toBeGreaterThanOrEqual(run * 2);
								expect(
									latestMetrics.terminated - baselineMetrics.terminated
								).toBeGreaterThanOrEqual(run * 2);
							}
							await page.getByRole('button', { name: 'Stop Debug' }).click();
							await debugButton.waitFor({
								state: 'visible',
								timeout: Number(
									process.env.WASM_IDLE_DEBUG_DISCONNECT_TIMEOUT_MS || '5000'
								)
							});
							await expect
								.poll(
									async () =>
										(await readBrowserLifecycleMetrics(page)).activeDebug,
									{
										timeout: Number(
											process.env.WASM_IDLE_DEBUG_DISCONNECT_TIMEOUT_MS ||
												'5000'
										)
									}
								)
								.toBe(0);
							await page.requestGC();
							latestMetrics = await readBrowserLifecycleMetrics(page);
							lifecycleMetrics.push(latestMetrics);
							expect(latestMetrics.activeDebug).toBe(0);
							expect(latestMetrics.peakActive).toBeLessThanOrEqual(2);
							expect(
								latestMetrics.usedJsHeapSize - baselineMetrics.usedJsHeapSize
							).toBeLessThanOrEqual(heapGrowthLimit);
							console.info(
								`[wasm-idle:lldb-lifecycle] ${JSON.stringify({
									heapGrowthLimit,
									runs: lifecycleMetrics
								})}`
							);
						} else if ('expectedStoppedReason' in testCase) {
							if ('afterContinue' in testCase && testCase.afterContinue === 'pause') {
								const pauseButton = page.locator('button[aria-label="Pause"]');
								await page.waitForFunction(() => {
									const button = document.querySelector<HTMLButtonElement>(
										'button[aria-label="Pause"]'
									);
									return (
										document.querySelector('.debug-status-pill--active') !=
											null &&
										button != null &&
										!button.disabled
									);
								});
								await page.waitForTimeout(250);
								await pauseButton.click();
							}
							try {
								await page.waitForFunction(
									(expectedReason) =>
										Array.from(document.querySelectorAll('.debug-metric')).some(
											(metric) =>
												metric
													.querySelector('span')
													?.textContent?.trim() === 'Reason' &&
												metric
													.querySelector('strong')
													?.textContent?.trim() === expectedReason
										),
									testCase.expectedStoppedReason,
									{
										timeout: Number(
											process.env.WASM_IDLE_DEBUG_STOP_TIMEOUT_MS || '30000'
										)
									}
								);
							} catch (error) {
								const debugState = await page
									.evaluate(() => (window as any).__wasmIdleDebug.getDebugState())
									.catch(() => null);
								const debugMetrics = await page.evaluate(() =>
									Array.from(document.querySelectorAll('.debug-metric')).map(
										(metric) => metric.textContent?.trim() || ''
									)
								);
								const transcript =
									(await page
										.locator('[data-testid="terminal-debug-output"]')
										.textContent()
										.catch(() => '')) || '';
								throw new Error(
									`${testCase.language} ${
										'afterContinue' in testCase ? 'interrupt' : 'trap'
									} did not stop as ${testCase.expectedStoppedReason}\n${JSON.stringify(
										{
											error:
												error instanceof Error
													? error.stack || error.message
													: String(error),
											debugState,
											debugMetrics,
											consoleTail: consoleMessages.slice(-80),
											pageErrors,
											transcript
										},
										null,
										2
									)}`
								);
							}
							if (!(
								'expectScopesAtStop' in testCase && !testCase.expectScopesAtStop
							)) {
								const stoppedFrameId = await page.evaluate(
									() => (window as any).__wasmIdleDebug.getDebugState().frameId
								);
								await page.waitForFunction(
									(frameId) => {
										const state = (
											window as any
										).__wasmIdleDebug.getDebugState();
										return (
											state.paused &&
											state.frameId === frameId &&
											state.scopes.length > 0
										);
									},
									stoppedFrameId,
									{ timeout: 10_000 }
								);
							}
							const stoppedState = await page.evaluate(() =>
								(window as any).__wasmIdleDebug.getDebugState()
							);
							expect(stoppedState.paused).toBe(true);
							if ('expectScopesAtStop' in testCase && !testCase.expectScopesAtStop) {
								expect(stoppedState.scopes).toEqual([]);
							} else {
								expect(stoppedState.scopes.length).toBeGreaterThan(0);
							}
							if (
								'expectedOutput' in testCase &&
								!('expectedDataBreakpoint' in testCase)
							) {
								await page.waitForFunction(
									(expectedOutput) =>
										document
											.querySelector('[data-testid="terminal-debug-output"]')
											?.textContent?.includes(expectedOutput),
									testCase.expectedOutput
								);
							}
							const stoppedLine = await readPausedLine(page);
							if ('expectedStoppedLine' in testCase) {
								expect(stoppedLine).toBe(
									testCase.expectedStoppedLine == null
										? '—'
										: `L${testCase.expectedStoppedLine}`
								);
							} else if ('afterContinue' in testCase) {
								expect(stoppedLine).toMatch(/^L[34]$/);
							} else {
								expect(stoppedLine).toBe('L3');
							}
							if ('expectedDataBreakpoint' in testCase) {
								const memoryReference = await page
									.getByLabel('Memory reference')
									.inputValue();
								const readOffset =
									'readOffset' in testCase.expectedDataBreakpoint
										? testCase.expectedDataBreakpoint.readOffset
										: 0;
								const watchedMemory = await page.evaluate(
									({ count, memoryReference, offset }) =>
										(window as any).__wasmIdleDebug.readDebugMemory(
											memoryReference,
											offset,
											count
										),
									{
										count: testCase.expectedDataBreakpoint.data.length,
										memoryReference,
										offset: readOffset
									}
								);
								expect(watchedMemory).toMatchObject({
									data: testCase.expectedDataBreakpoint.data,
									unreadableBytes: 0
								});
								await page.getByLabel('Clear data breakpoint').click();
								await page.locator('button[aria-label="Continue"]').click();
								await page.waitForFunction(
									(expectedOutput) =>
										document
											.querySelector('[data-testid="terminal-debug-output"]')
											?.textContent?.includes(expectedOutput),
									testCase.expectedOutput
								);
								await debugButton.waitFor({ state: 'visible' });
							} else {
								await page.getByRole('button', { name: 'Stop Debug' }).click();
							}
						} else {
							try {
								await page.waitForFunction(
									(expectedOutput) =>
										document
											.querySelector('[data-testid="terminal-debug-output"]')
											?.textContent?.includes(expectedOutput),
									testCase.expectedOutput
								);
							} catch (error) {
								const debugState = await page
									.evaluate(() => (window as any).__wasmIdleDebug.getDebugState())
									.catch(() => null);
								const transcript =
									(await page
										.locator('[data-testid="terminal-debug-output"]')
										.textContent()
										.catch(() => '')) || '';
								throw new Error(
									`${testCase.language} did not complete with ${testCase.expectedOutput}\n${JSON.stringify(
										{
											error:
												error instanceof Error
													? error.stack || error.message
													: String(error),
											debugState,
											consoleTail: consoleMessages.slice(-80),
											pageErrors,
											transcript
										},
										null,
										2
									)}`
								);
							}
							if ('expectedTerminalError' in testCase) {
								await debugButton.waitFor({
									state: 'visible',
									timeout: Number(
										process.env.WASM_IDLE_DEBUG_STOP_TIMEOUT_MS || '30000'
									)
								});
								const transcript =
									(await page
										.locator('[data-testid="terminal-debug-output"]')
										.textContent()) || '';
								expect(transcript).toContain(testCase.expectedTerminalError);
							}
						}
						await page
							.locator('button.action-button--debug')
							.waitFor({ state: 'visible' });
						if (
							'expectedFallbackWarning' in testCase &&
							testCase.expectedNoDebugWorkers
						) {
							const workerMetricsAfterFallback =
								await readBrowserLifecycleMetrics(page);
							expect(workerMetricsAfterFallback.createdDebug).toBe(
								workerMetricsBeforeStart?.createdDebug
							);
							expect(workerMetricsAfterFallback.terminatedDebug).toBe(
								workerMetricsBeforeStart?.terminatedDebug
							);
							expect(workerMetricsAfterFallback.activeDebug).toBe(
								workerMetricsBeforeStart?.activeDebug
							);
						}
						expect(pageErrors).toEqual([]);
					} catch (error) {
						recordFailure(error);
					} finally {
						try {
							await page.close();
						} catch (error) {
							recordFailure(error);
						}
						if (!caseFailed) console.info(`[wasm-idle:debug-case] PASS ${caseName}`);
					}
				}
				if (failedCases.length > 0) {
					throw new AggregateError(
						failedCases.map(({ error }) => error),
						`Browser debug cases failed:\n${failedCases
							.map(
								({ name, error }) =>
									`${name}: ${error instanceof Error ? error.message : String(error)}`
							)
							.join('\n')}`
					);
				}
			} finally {
				await context.close();
				await browser.close();
			}
		});
	});
});
