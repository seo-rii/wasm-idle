import { expect, it, vi } from 'vitest';
import { createFortranWorkerService } from '../src/fortran/service.js';
it('shares concurrent diagnostics and retries failed analyses', async () => {
	const analyze = vi
		.fn()
		.mockRejectedValueOnce(new Error('retry'))
		.mockResolvedValue([{ message: 'undeclared' }]);
	const service = createFortranWorkerService(async () => ({ analyze }));
	const d = {
		uri: 'file:///main.f90',
		text: 'print *,missing',
		version: 0,
		languageId: 'fortran'
	};
	const c = { reportProgress() {}, publishDiagnostics() {}, documents: new Map([[d.uri, d]]) };
	await service.initialize?.({}, c);
	const get = () => service.diagnostics!(d, c);
	const failed = await Promise.allSettled([get(), get()]);
	expect(failed.map((r) => r.status)).toEqual(['rejected', 'rejected']);
	const success = await Promise.all([get(), get(), get()]);
	expect(success).toEqual(Array(3).fill([expect.objectContaining({ message: 'undeclared' })]));
	expect(analyze).toHaveBeenCalledTimes(2);
});
