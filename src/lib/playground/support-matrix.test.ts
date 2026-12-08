// @vitest-environment node

import { describe, expect, it } from 'vitest';
import { format, resolveConfig } from 'prettier';

import {
	blockedCandidateRows,
	renderBlockedCandidatesTable,
	renderSupportMatrixSection,
	supportMatrixRows,
	validateSupportMatrix
} from '../../../scripts/support-matrix.mjs';

describe('README support matrix', () => {
	it('is generated from the shared support matrix data', async () => {
		await expect(validateSupportMatrix()).resolves.toBeUndefined();
		expect(renderSupportMatrixSection()).toContain('| Pascal');
		expect(renderSupportMatrixSection()).toContain('| Scheme');
		expect(renderSupportMatrixSection()).toContain('@php-wasm/web-8-4@3.1.60');
		expect(renderSupportMatrixSection()).not.toContain('@php-wasm/web-8-4@unknown');
		const section = renderSupportMatrixSection();
		expect(
			(
				await format(section, { ...(await resolveConfig('README.md')), parser: 'markdown' })
			).trimEnd()
		).toBe(section.trimEnd());
		expect(section).toContain('## Browser LLDB debug runtime');
		expect(section).toContain('DAP over a MessagePort');
		expect(section).toContain('The legacy shared-ring v2 profile');
		expect(section).not.toContain('v2 inspection preview');
		expect(section).toContain(
			'one-byte watched subrange that overlaps a four-byte scalar store'
		);
		expect(section).toContain(
			'Bulk-memory operations and host-side memory writes do not trigger'
		);
		expect(section).toContain(
			'write data breakpoint stops when at least one watched byte changes'
		);
		expect(section).toContain('DAP is an internal product protocol boundary');
		expect(section).toContain(
			'`script-src`, `worker-src`, and `connect-src` must permit `blob:`'
		);
		expect(section).toContain('Workers receive the verified executable bytes before launch');
		expect(section).toMatch(
			/Clean Pages builds fetch the exact pinned producer revision and\s+manifest receipt/
		);
		expect(section).toMatch(
			/deployment\s+refuses publication when any logical LLDB\/WAMR asset is missing or mismatched/
		);
		expect(section).toContain('LLDB-designated browser fixtures reject trace fallback');
		expect(section).toMatch(
			/a separate missing-asset\s+fixture qualifies the pre-session trace alternative/
		);
		expect(section).toMatch(
			/`wasm32-wasi` C write, C\+\+ read\/write, and\s+`wasm32-wasip1` Rust read access/
		);
		expect(section).toMatch(/typed variable mutation through DAP\s+`setVariable`/);
		expect(
			/synchronous WAMR stdin read may time out instead of\s+producing an inspectable pause/.test(
				section
			)
		).toBe(true);
		expect(
			/\*\*Stop Debug\*\* still performs bounded\s+Worker cleanup and permits a fresh debug execution/.test(
				section
			)
		).toBe(true);
	});

	it('keeps every execution language tied to real browser coverage', () => {
		const rowsMissingBrowserIo = supportMatrixRows
			.filter((row) => !row.browserTest)
			.map((row) => row.language);

		expect(rowsMissingBrowserIo).toEqual([]);
		expect(supportMatrixRows.find((row) => row.language === 'C')?.stdin).toBe('Yes');
		expect(supportMatrixRows.find((row) => row.language === 'C++')?.stdin).toBe('Yes');
		expect(supportMatrixRows.find((row) => row.language === 'C')?.debug).toBe('Trace / LLDB');
		expect(supportMatrixRows.find((row) => row.language === 'C++')?.debug).toBe('Trace / LLDB');
		expect(supportMatrixRows.find((row) => row.language === 'Rust')?.debug).toBe('Trace / LLDB');
		expect(supportMatrixRows.find((row) => row.language === 'Objective-C')?.debug).toBe('Trace / LLDB');
		expect(supportMatrixRows.find((row) => row.language === 'F#')?.stdin).toBe('Yes');
		expect(supportMatrixRows.find((row) => row.language === 'Fortran')?.stdin).toBe('Yes');
		expect(supportMatrixRows.find((row) => row.language === 'Haskell')?.stdin).toBe('Yes');
		expect(supportMatrixRows.find((row) => row.language === 'Scheme')).toMatchObject({
			stdin: 'Yes',
			browserTest: { language: 'LISP' }
		});
	});

	it('keeps Swift listed only as a blocked candidate until a real browser compiler bundle exists', () => {
		const swiftSupportRow = supportMatrixRows.find((row) => row.ids.includes('SWIFT'));
		const swiftBlockedRow = blockedCandidateRows.find((row) =>
			row.candidateIds.includes('SWIFT')
		);
		const blockedTable = renderBlockedCandidatesTable();
		const fullSection = renderSupportMatrixSection();

		expect(swiftSupportRow).toBeUndefined();
		expect(swiftBlockedRow).toMatchObject({
			language: 'Swift',
			candidateIds: ['SWIFT']
		});
		expect(swiftBlockedRow?.currentEvidence).toContain('production WASM worker');
		expect(swiftBlockedRow?.currentEvidence).toContain('preloaded input, shared buffers or JSPI messages');
		expect(swiftBlockedRow?.blocker).toContain('browser-hosted real Swift compiler');
		expect(swiftBlockedRow?.requiredFollowUp).toContain('source compilation, diagnostics');
		expect(blockedTable).toContain('| Swift');
		expect(blockedTable).toContain('SWIFT remains unregistered');
		expect(fullSection).toContain('### Blocked candidates');
		expect(fullSection).toContain('`SWIFT`');
	});

	it('publishes TinyGo only through the upstream browser compiler path', () => {
		const tinyGoSupportRow = supportMatrixRows.find((row) => row.ids.includes('TINYGO'));
		const tinyGoBlockedRow = blockedCandidateRows.find((row) =>
			row.candidateIds.includes('TINYGO')
		);
		const blockedTable = renderBlockedCandidatesTable();

		expect(tinyGoSupportRow).toMatchObject({
			language: 'TinyGo',
			ids: ['TINYGO'],
			runtime: 'wasm-tinygo'
		});
		expect(tinyGoBlockedRow).toBeUndefined();
		expect(blockedTable).not.toContain('| TinyGo');
	});
});
