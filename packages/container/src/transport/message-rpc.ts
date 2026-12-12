// The worker sends bounded syscall arguments to the owner. Its synchronous WASI host
// reads the matching reply through the service worker while the owner dispatches it.
import { FsError } from '../fs/index.js';
import { createRpcClient, Operation, RPC_BYTES, RPC_VERSION, type RpcCall, type RpcNotice, type RpcReply } from './rpc.js';

type MessageRequest = RpcNotice & { operation: Operation; args: unknown[]; bytes: Uint8Array; binary?: boolean };
type Post = (notice: RpcNotice, transfer?: Transferable[]) => void;
type WriteFrame = (buffer: ArrayBuffer, legacy: () => string) => void;
type Dispatch = (op: Operation, args: unknown[], bytes: Uint8Array) => Promise<RpcReply>;
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });
// One little-endian length, one bounded JSON metadata block and the original bytes.
// Keep the JSON fallback for old controllers and worker bundles.
const metadataLimit = RPC_BYTES + 128;

export function decodeRpcFrame(buffer: ArrayBuffer, generation: number, id: number): RpcReply {
  if (buffer.byteLength < 4) throw new Error('Truncated RPC response');
  const length = new DataView(buffer).getUint32(0, true);
  const size = buffer.byteLength - 4 - length;
  if (length > metadataLimit || size < 0 || size > RPC_BYTES) throw new Error('Invalid RPC response length');
  const reply = JSON.parse(decoder.decode(new Uint8Array(buffer, 4, length)));
  if (reply.id !== id || reply.generation !== generation || reply.size !== size)
    throw new Error('Invalid RPC response sequence or size');
  if (reply.error) throw new FsError(reply.error, `Live I/O failed: ${reply.error}`);
  return { value: reply.value, bytes: new Uint8Array(buffer, 4 + length) };
}

export type LiveRpcTransport = { buffer: SharedArrayBuffer } | { ioUrl: string };

export function createLiveRpcClient(transport: LiveRpcTransport, generation: number, post: Post, maxBlockedIoMs: number) {
  return 'buffer' in transport
    ? createRpcClient(transport.buffer, generation, post, maxBlockedIoMs)
    : createMessageRpcClient(transport.ioUrl, generation, post, maxBlockedIoMs);
}

function createMessageRpcClient(url: string, generation: number, post: Post, maxBlockedIoMs: number): RpcCall {
  let sequence = 0;
  return (operation, args, bytes = new Uint8Array()) => {
    if (sequence === 0x7fffffff || bytes.byteLength > RPC_BYTES || encoder.encode(JSON.stringify(args)).length > RPC_BYTES)
      throw new FsError('ENOSPC', 'RPC request exceeds bounded channel');
    const id = ++sequence;
    const payload = new Uint8Array(bytes);
    const notice: MessageRequest = { type: 'io', version: RPC_VERSION, generation, id, operation, args: [...args], bytes: payload, binary: true };
    post(notice, payload.length ? [payload.buffer] : []);
    // This worker entry is also distributed as native, unbundled ESM. Dedicated workers
    // do not inherit a document import map. Only the owner imports the core channel SDK.
    const deadline = performance.now() + maxBlockedIoMs;
    for (;;) {
      const remaining = Math.ceil(deadline - performance.now());
      if (remaining <= 0) throw new Error('RPC wait deadline exceeded');
      const request = new XMLHttpRequest();
      request.open('POST', url, false);
      request.responseType = 'arraybuffer';
      request.timeout = remaining;
      request.send();
      if (request.getResponseHeader('X-Wasm-Idle-IO') !== '1') throw new Error('Missing container I/O service worker');
      if (request.status === 204) continue;
      if (request.status !== 200) throw new Error('Live command I/O channel closed');
      if (request.getResponseHeader('Content-Type') === 'application/octet-stream')
        return decodeRpcFrame(request.response, generation, id);
      const reply = JSON.parse(JSON.parse(decoder.decode(request.response)));
      if (reply.id !== id) throw new Error('Invalid RPC response sequence');
      if (reply.error) throw new FsError(reply.error, `Live I/O failed: ${reply.error}`);
      if (!Array.isArray(reply.bytes) || reply.bytes.length > RPC_BYTES || encoder.encode(JSON.stringify(reply.value)).length > RPC_BYTES)
        throw new Error('Invalid RPC response length');
      return { value: reply.value, bytes: Uint8Array.from(reply.bytes) };
    }
  };
}

export function createMessageRpcServer(generation: number, maxBlockedIoMs: number, dispatch: Dispatch, write: (text: string) => void, writeFrame?: WriteFrame) {
  let sequence = 0, stopped = false, busy = false;
  return {
    stop() { stopped = true; },
    async accept(raw: RpcNotice) {
      if (stopped) return;
      const notice = raw as MessageRequest;
      if (busy || !notice || notice.type !== 'io' || notice.version !== RPC_VERSION || notice.generation !== generation ||
          notice.id !== sequence + 1 || notice.id > 0x7fffffff || !Number.isInteger(notice.operation) ||
          notice.operation < Operation.Open || notice.operation > Operation.PathSetTimes ||
          !Array.isArray(notice.args) || notice.args.length > 4 || encoder.encode(JSON.stringify(notice.args)).length > RPC_BYTES ||
          !(notice.bytes instanceof Uint8Array) || notice.bytes.length > RPC_BYTES) throw new Error('Invalid live command I/O request');
      busy = true;
      sequence = notice.id;
      const replyId = sequence;
      const send = (metadata: { value?: unknown; error?: string }, bytes = new Uint8Array() as Uint8Array) => {
        const legacy = () => JSON.stringify({ id: replyId, ...metadata, ...(!metadata.error && { bytes: Array.from(bytes) }) });
        if (!notice.binary || !writeFrame) return write(legacy());
        const header = encoder.encode(JSON.stringify({ id: replyId, generation, size: bytes.length, ...metadata }));
        if (header.length > metadataLimit) throw new Error('RPC response exceeds bounded channel');
        const packet = new Uint8Array(4 + header.length + bytes.length);
        new DataView(packet.buffer).setUint32(0, header.length, true);
        packet.set(header, 4);
        packet.set(bytes, 4 + header.length);
        writeFrame(packet.buffer, legacy);
      };
      let deadline: ReturnType<typeof setTimeout> | undefined;
      try {
        const reply = await Promise.race([
          dispatch(notice.operation, notice.args, notice.bytes),
          new Promise<never>((_, reject) => { deadline = setTimeout(() => reject(new Error('RPC wait deadline exceeded')), maxBlockedIoMs); })
        ]);
        if (stopped) return;
        const value = reply.value ?? null;
        if (encoder.encode(JSON.stringify(value)).length > RPC_BYTES || (reply.bytes?.length ?? 0) > RPC_BYTES)
          throw new Error('RPC response exceeds bounded channel');
        send({ value }, reply.bytes);
      } catch (error) {
        if (!(error instanceof FsError)) throw error;
        if (!stopped) send({ error: error.code });
      } finally {
        clearTimeout(deadline);
        busy = false;
      }
    }
  };
}
