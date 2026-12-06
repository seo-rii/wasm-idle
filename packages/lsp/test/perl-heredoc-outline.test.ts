import { expect, it } from 'vitest';
import { createPerlWorkerService } from '../src/perl/service.js';

it('skips heredoc data in a Perl outline', async () => {
	const document = {
		uri: 'file:///workspace/main.perl',
		languageId: 'perl',
		version: 1,
		text: "my $text = <<'DOC';\nsub fake { }\nDOC\nuse constant SHIFT => 2;\nmy $mask = 1<<SHIFT;\nsub real { }\nmy $other = <<'SHIFT';\nsub also_fake { }\nSHIFT"
	};
	const context = {
		documents: new Map([[document.uri, document]]),
		reportProgress() {},
		publishDiagnostics() {}
	};
	const service = createPerlWorkerService();
	expect(await service.documentSymbols?.(document, context)).toMatchObject([{ name: 'real' }]);
});
