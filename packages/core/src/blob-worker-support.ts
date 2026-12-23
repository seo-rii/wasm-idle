const PROBE_TIMEOUT_MS = 10_000;

let support: Promise<boolean> | undefined;

function probe(): Promise<boolean> {
	return new Promise((resolve) => {
		const urls: string[] = [];
		const createUrl = (source: string) => {
			const url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
			urls.push(url);
			return url;
		};
		let worker: Worker | undefined;
		let timeout: ReturnType<typeof setTimeout> | undefined;
		const finish = (supported: boolean) => {
			clearTimeout(timeout);
			worker?.terminate();
			for (const url of urls) URL.revokeObjectURL(url);
			resolve(supported);
		};
		try {
			const file = JSON.stringify(createUrl(''));
			worker = new Worker(
				createUrl(
					`try{importScripts(${file});fetch(${file}).then(()=>postMessage(true),()=>postMessage(false))}catch{postMessage(false)}`
				)
			);
			worker.onmessage = (event) => finish(event.data === true);
			// A policy that blocks the Worker reports an error event instead of throwing.
			worker.onerror = (event) => {
				event.preventDefault?.();
				finish(false);
			};
			timeout = setTimeout(() => finish(false), PROBE_TIMEOUT_MS);
		} catch {
			finish(false);
		}
	});
}

/**
 * Whether a Worker can start from a Blob URL here and read further Blob URLs. A content
 * security policy may forbid either one, and a runtime Worker cannot recover from that after
 * it has started. The policy is fixed for a realm, so the answer is determined once.
 */
export function supportsBlobWorkers(): Promise<boolean> {
	return (support ??= probe());
}
