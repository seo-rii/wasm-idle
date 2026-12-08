import { PrivateDebugPipe } from './worker/private-transport.js';
import { assertDistinctSharedByteQueueBuffers, SharedByteQueue } from './shared-byte-queue.js';
import type {
	DapEvent,
	DapMessage,
	DapRequest,
	DapRequestOptions,
	DapRequestSession,
	DapResponse,
	SharedByteQueueDescriptor
} from './types.js';

const HEADER_SEPARATOR = new TextEncoder().encode('\r\n\r\n');
const CONTENT_LENGTH_PATTERN = /^Content-Length:\s*(\d+)$/iu;
const CONTENT_LENGTH_HEADER_PATTERN = /^Content-Length:/iu;
const MAXIMUM_DAP_HEADER_BYTES = 8 * 1024;
const MAXIMUM_DAP_BODY_BYTES = 16 * 1024 * 1024;

function concatBytes(left: Uint8Array, right: Uint8Array) {
	const result = new Uint8Array(left.byteLength + right.byteLength);
	result.set(left);
	result.set(right, left.byteLength);
	return result;
}

function decodeDapUtf8(bytes: Uint8Array, section: 'header' | 'body') {
	try {
		return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
	} catch (error) {
		throw new Error(`invalid DAP frame: DAP ${section} is not valid UTF-8`, { cause: error });
	}
}

export function resolveDapTimeout(value: number | undefined, defaultValue: number, label: string) {
	const timeoutMs = value ?? defaultValue;
	if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
		throw new RangeError(`${label} must be a positive finite timeout in milliseconds`);
	}
	return timeoutMs;
}

export function encodeDapMessage(message: DapMessage): Uint8Array {
	const body = new TextEncoder().encode(JSON.stringify(message));
	if (body.byteLength > MAXIMUM_DAP_BODY_BYTES) {
		throw new Error('cannot encode DAP frame: DAP body exceeds 16 MiB');
	}
	const header = new TextEncoder().encode(`Content-Length: ${body.byteLength}\r\n\r\n`);
	return concatBytes(header, body);
}

export class DapMessageParser {
	private readonly header = new Uint8Array(
		MAXIMUM_DAP_HEADER_BYTES + HEADER_SEPARATOR.byteLength
	);
	private headerLength = 0;
	private body?: Uint8Array;
	private bodyLength = 0;

	push(chunk: Uint8Array): DapMessage[] {
		const messages: DapMessage[] = [];
		let chunkOffset = 0;

		while (true) {
			if (this.body !== undefined) {
				const length = Math.min(
					this.body.byteLength - this.bodyLength,
					chunk.byteLength - chunkOffset
				);
				if (length > 0) {
					this.body.set(
						chunk.subarray(chunkOffset, chunkOffset + length),
						this.bodyLength
					);
					this.bodyLength += length;
					chunkOffset += length;
				}
				if (this.bodyLength < this.body.byteLength) break;

				const body = decodeDapUtf8(this.body, 'body');
				this.body = undefined;
				this.bodyLength = 0;
				let value: unknown;
				try {
					value = JSON.parse(body);
				} catch (error) {
					throw new Error('invalid DAP frame: DAP body is not valid JSON', {
						cause: error
					});
				}
				if (!value || typeof value !== 'object' || Array.isArray(value)) {
					throw new Error('invalid DAP frame body');
				}
				messages.push(value as DapMessage);
				continue;
			}

			if (chunkOffset === chunk.byteLength) break;
			let separator = -1;
			while (chunkOffset < chunk.byteLength) {
				if (this.headerLength === this.header.byteLength) {
					throw new Error('invalid DAP frame: DAP header exceeds 8 KiB');
				}
				this.header[this.headerLength] = chunk[chunkOffset]!;
				this.headerLength += 1;
				chunkOffset += 1;

				if (this.headerLength >= HEADER_SEPARATOR.byteLength) {
					const candidate = this.headerLength - HEADER_SEPARATOR.byteLength;
					let matches = true;
					for (let offset = 0; offset < HEADER_SEPARATOR.byteLength; offset += 1) {
						if (this.header[candidate + offset] !== HEADER_SEPARATOR[offset]) {
							matches = false;
							break;
						}
					}
					if (matches) {
						separator = candidate;
						break;
					}
				}

				if (this.headerLength > MAXIMUM_DAP_HEADER_BYTES) {
					const suffixLength = this.headerLength - MAXIMUM_DAP_HEADER_BYTES;
					let canCompleteSeparator = suffixLength < HEADER_SEPARATOR.byteLength;
					for (
						let offset = 0;
						canCompleteSeparator && offset < suffixLength;
						offset += 1
					) {
						if (
							this.header[MAXIMUM_DAP_HEADER_BYTES + offset] !==
							HEADER_SEPARATOR[offset]
						) {
							canCompleteSeparator = false;
						}
					}
					if (!canCompleteSeparator) {
						throw new Error('invalid DAP frame: DAP header exceeds 8 KiB');
					}
				}
			}
			if (separator < 0) break;
			if (separator > MAXIMUM_DAP_HEADER_BYTES) {
				throw new Error('invalid DAP frame: DAP header exceeds 8 KiB');
			}

			const header = decodeDapUtf8(this.header.subarray(0, separator + 2), 'header');
			const contentLengthHeaders = header
				.split('\r\n')
				.filter((line) => CONTENT_LENGTH_HEADER_PATTERN.test(line));
			if (contentLengthHeaders.length === 0) {
				throw new Error('invalid DAP frame: missing Content-Length header');
			}
			if (contentLengthHeaders.length > 1) {
				throw new Error('invalid DAP frame: duplicate Content-Length header');
			}
			const match = CONTENT_LENGTH_PATTERN.exec(contentLengthHeaders[0]);
			if (!match) throw new Error('invalid DAP frame: invalid Content-Length header');
			const contentLength = Number(match[1]);
			if (!Number.isSafeInteger(contentLength) || contentLength < 0) {
				throw new Error('invalid DAP frame: invalid Content-Length header');
			}
			if (contentLength > MAXIMUM_DAP_BODY_BYTES) {
				throw new Error('invalid DAP frame: DAP body exceeds 16 MiB');
			}
			this.headerLength = 0;
			this.body = new Uint8Array(contentLength);
		}

		return messages;
	}
}

interface PendingRequest {
	command: string;
	resolve: (body: unknown) => void;
	reject: (error: Error) => void;
	sendTimeout?: ReturnType<typeof setTimeout>;
	responseTimeout?: ReturnType<typeof setTimeout>;
}

type HostByteStream = Pick<SharedByteQueue, 'closed' | 'close' | 'read' | 'write'>;

/** Byte stream used by the session's DAP and target-stdin message ports. */
export class DebugPortStream implements HostByteStream {
	private readonly pipe: PrivateDebugPipe;
	closed = false;

	constructor(port: MessagePort) {
		this.pipe = new PrivateDebugPipe(port);
	}

	close() {
		if (this.closed) return;
		this.closed = true;
		this.pipe.close();
	}

	async read(into: Uint8Array, signal?: AbortSignal) {
		signal?.throwIfAborted();
		const abort = () => this.close();
		signal?.addEventListener('abort', abort, { once: true });
		try {
			const bytes = await this.pipe.read(into.length);
			signal?.throwIfAborted();
			if (typeof bytes === 'number') return 0;
			into.set(bytes);
			return bytes.length;
		} finally {
			signal?.removeEventListener('abort', abort);
		}
	}

	async write(bytes: Uint8Array, signal?: AbortSignal) {
		signal?.throwIfAborted();
		const abort = () => this.close();
		signal?.addEventListener('abort', abort, { once: true });
		try {
			const count = await this.pipe.write(bytes);
			signal?.throwIfAborted();
			if (count !== bytes.length) throw new Error('debug message port is closed');
		} finally {
			signal?.removeEventListener('abort', abort);
		}
	}
}

export type DapClientOptions = (
	{ input: SharedByteQueueDescriptor; output: SharedByteQueueDescriptor } | { port: MessagePort }
) & {
	requestTimeoutMs?: number;
	transportWriteTimeoutMs?: number;
	/** Receives event-listener exceptions without closing the DAP transport. */
	onEventError?: (error: unknown, event: DapEvent) => void;
};

export class DapClient implements DapRequestSession {
	private readonly input: HostByteStream;
	private readonly output: HostByteStream;
	private readonly parser = new DapMessageParser();
	private readonly pending = new Map<number, PendingRequest>();
	private readonly eventListeners = new Set<(event: DapEvent) => void>();
	private readonly abortController = new AbortController();
	private readonly requestTimeoutMs: number;
	private readonly transportWriteTimeoutMs: number;
	private readonly onEventError?: DapClientOptions['onEventError'];
	private readLoopPromise?: Promise<void>;
	private writeQueue: Promise<void> = Promise.resolve();
	private sequence = 1;

	constructor(options: DapClientOptions) {
		if ('port' in options) {
			this.input = this.output = new DebugPortStream(options.port);
		} else {
			const input = new SharedByteQueue(options.input);
			const output = new SharedByteQueue(options.output);
			assertDistinctSharedByteQueueBuffers(
				[input, output],
				'DAP input and output must not reuse shared buffers'
			);
			this.input = input;
			this.output = output;
		}
		this.requestTimeoutMs = resolveDapTimeout(
			options.requestTimeoutMs,
			15_000,
			'requestTimeoutMs'
		);
		this.transportWriteTimeoutMs = resolveDapTimeout(
			options.transportWriteTimeoutMs,
			15_000,
			'transportWriteTimeoutMs'
		);
		this.onEventError = options.onEventError;
	}

	start() {
		if (!this.readLoopPromise) this.readLoopPromise = this.readLoop();
		return this;
	}

	request<TBody = unknown>(
		command: string,
		args?: unknown,
		options: DapRequestOptions = {}
	): Promise<TBody> {
		if (this.abortController.signal.aborted) {
			return Promise.reject(new Error('DAP client is closed'));
		}
		if (typeof command !== 'string' || command.length === 0) {
			return Promise.reject(new TypeError('DAP request command must be a non-empty string'));
		}
		let responseTimeoutMs: number | null;
		try {
			responseTimeoutMs =
				options.responseTimeoutMs === null
					? null
					: resolveDapTimeout(
							options.responseTimeoutMs,
							this.requestTimeoutMs,
							'responseTimeoutMs'
						);
		} catch (error) {
			return Promise.reject(error);
		}
		const seq = this.sequence;
		this.sequence += 1;
		const request: DapRequest = {
			seq,
			type: 'request',
			command,
			...(args === undefined ? {} : { arguments: args })
		};
		let frame: Uint8Array;
		try {
			frame = encodeDapMessage(request);
		} catch (error) {
			return Promise.reject(
				new Error(`failed to encode DAP request: ${command}`, { cause: error })
			);
		}

		const response = new Promise<TBody>((resolve, reject) => {
			const pending: PendingRequest = {
				command,
				resolve: (body) => resolve(body as TBody),
				reject
			};
			this.pending.set(seq, pending);
			pending.sendTimeout = setTimeout(() => {
				if (this.pending.get(seq) !== pending) return;
				this.fail(new Error(`DAP request send timed out: ${command}`));
			}, this.transportWriteTimeoutMs);
		});
		const write = this.writeQueue.then(() =>
			this.input.write(frame, this.abortController.signal)
		);
		this.writeQueue = write.catch(() => undefined);
		void write.then(
			() => {
				const pending = this.pending.get(seq);
				if (!pending) return;
				if (pending.sendTimeout !== undefined) clearTimeout(pending.sendTimeout);
				pending.sendTimeout = undefined;
				if (responseTimeoutMs !== null) {
					pending.responseTimeout = setTimeout(() => {
						this.pending.delete(seq);
						pending.reject(new Error(`DAP request timed out: ${command}`));
					}, responseTimeoutMs);
				}
			},
			(error: unknown) => {
				this.fail(
					error instanceof Error
						? error
						: new Error(`failed to send DAP request: ${command}`)
				);
			}
		);
		return response;
	}

	onEvent(listener: (event: DapEvent) => void) {
		this.eventListeners.add(listener);
		return () => this.eventListeners.delete(listener);
	}

	async close(error = new Error('DAP client closed')) {
		this.fail(error);
		await Promise.all([
			this.readLoopPromise?.catch(() => undefined) ?? Promise.resolve(),
			this.writeQueue
		]);
	}

	private async readLoop() {
		const chunk = new Uint8Array(16 * 1024);
		try {
			while (!this.abortController.signal.aborted) {
				const length = await this.output.read(chunk, this.abortController.signal);
				if (length === 0) {
					this.fail(new Error('DAP response transport closed'));
					break;
				}
				for (const message of this.parser.push(chunk.slice(0, length))) {
					this.handleMessage(message);
				}
			}
		} catch (error) {
			if (!this.abortController.signal.aborted) {
				this.fail(
					error instanceof Error ? error : new Error('failed to read DAP transport')
				);
			}
		}
	}

	private fail(error: Error) {
		if (!this.abortController.signal.aborted) this.abortController.abort(error);
		for (const queue of [this.input, this.output]) {
			try {
				if (!queue.closed) queue.close();
			} catch {
				// Corrupt queue metadata must not prevent pending request cleanup.
			}
		}
		for (const pending of this.pending.values()) {
			if (pending.sendTimeout !== undefined) clearTimeout(pending.sendTimeout);
			if (pending.responseTimeout !== undefined) clearTimeout(pending.responseTimeout);
			pending.reject(error);
		}
		this.pending.clear();
	}

	private handleMessage(message: DapMessage) {
		if (!Number.isSafeInteger(message.seq) || message.seq <= 0) {
			this.fail(new Error('invalid DAP message: seq must be a positive safe integer'));
			return;
		}
		if (message.type !== 'request' && message.type !== 'response' && message.type !== 'event') {
			this.fail(new Error('invalid DAP message: type must be request, response, or event'));
			return;
		}
		if (message.type === 'event') {
			if (typeof message.event !== 'string' || message.event.length === 0) {
				this.fail(new Error('invalid DAP event: event must be a non-empty string'));
				return;
			}
			for (const listener of [...this.eventListeners]) {
				if (!this.eventListeners.has(listener)) continue;
				try {
					listener(message);
				} catch (error) {
					try {
						this.onEventError?.(error, message);
					} catch {
						// Consumer error reporting must not close the DAP transport.
					}
				}
			}
			return;
		}
		if (message.type === 'request') {
			if (typeof message.command !== 'string' || message.command.length === 0) {
				this.fail(new Error('invalid DAP request: command must be a non-empty string'));
				return;
			}
			this.fail(new Error(`unsupported DAP reverse request: ${message.command}`));
			return;
		}
		this.handleResponse(message);
	}

	private handleResponse(response: DapResponse) {
		if (!Number.isSafeInteger(response.request_seq) || response.request_seq <= 0) {
			this.fail(
				new Error('invalid DAP response: request_seq must be a positive safe integer')
			);
			return;
		}
		if (typeof response.command !== 'string' || response.command.length === 0) {
			this.fail(new Error('invalid DAP response: command must be a non-empty string'));
			return;
		}
		if (typeof response.success !== 'boolean') {
			this.fail(new Error('invalid DAP response: success must be a boolean'));
			return;
		}
		if (response.message !== undefined && typeof response.message !== 'string') {
			this.fail(new Error('invalid DAP response: message must be a string when provided'));
			return;
		}
		const pending = this.pending.get(response.request_seq);
		if (!pending) return;
		if (response.command !== pending.command) {
			this.fail(
				new Error(
					`DAP response command mismatch: expected ${pending.command}, received ${response.command}`
				)
			);
			return;
		}
		this.pending.delete(response.request_seq);
		if (pending.sendTimeout !== undefined) clearTimeout(pending.sendTimeout);
		if (pending.responseTimeout !== undefined) clearTimeout(pending.responseTimeout);
		if (!response.success) {
			pending.reject(new Error(response.message || `DAP request failed: ${pending.command}`));
			return;
		}
		pending.resolve(response.body);
	}
}
