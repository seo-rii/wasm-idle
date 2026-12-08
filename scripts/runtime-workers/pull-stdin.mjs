/**
 * Request one chunk from the host that owns this execution.
 * @param {string} runId
 * @param {() => void} notify
 * @returns {Promise<string | null>}
 */
export function requestStdinChunk(runId, notify) {
	return new Promise((resolve) => {
		/** @param {MessageEvent} event */
		const onMessage = (event) => {
			const message = event.data;
			if (
				!event.isTrusted ||
				message?.type !== 'stdin-response' ||
				message.runId !== runId ||
				(message.chunk !== null && typeof message.chunk !== 'string')
			)
				return;
			self.removeEventListener('message', onMessage);
			resolve(message.chunk);
		};
		self.addEventListener('message', onMessage);
		try {
			notify();
		} catch (error) {
			self.removeEventListener('message', onMessage);
			throw error;
		}
	});
}
