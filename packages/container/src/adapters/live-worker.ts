import { ContainerError } from '../errors.js';
import { FsError } from '../fs/index.js';
import { createMessageRpcServer } from '../transport/message-rpc.js';
import { createRpcBuffer, createRpcRevisionPublisher, createRpcServer } from '../transport/rpc.js';
import type { LiveCommandAdapter } from './types.js';
import type { CommandWorker } from './worker-adapter.js';
import { createLiveIo } from './wasi-live/io.js';

export interface LiveWorkerOptions {
  workerFactory?: () => CommandWorker;
  /** Prefer JSPI and a private MessagePort. Set false for legacy worker bundles. */
  jspi?: boolean;
  /** Capacity per stdin/stdout/stderr endpoint; 1..65536, default 65536. */
  pipeBytes?: number;
  /** Per blocked syscall deadline, including idle stdin; default two minutes. */
  maxBlockedIoMs?: number;
}

export type LiveStartRequest = Parameters<LiveCommandAdapter['start']>[0];
export interface LiveWorkerSetup {
  readonly configuration?: unknown;
  /** An owner service can supply code without cloning raw command bytes. */
  readonly command?: Omit<LiveStartRequest['command'], 'bytes'>;
  readonly transfer?: Transferable[];
  /** Preserve older host Worker proxies that cannot transfer endpoint capabilities. */
  fallback?(): { command: LiveStartRequest['command']; configuration: unknown };
  readonly onFileChange?: Parameters<typeof createLiveIo>[5];
  complete?(code: number, signal: AbortSignal): Promise<void> | void;
  dispose?(): void;
}
interface LiveWorkerAdapterOptions extends LiveWorkerOptions {
  readonly id: string;
  readonly builtIn?: boolean;
  readonly workerFactory: () => CommandWorker;
  readonly configure?: (request: LiveStartRequest) => LiveWorkerSetup;
}

function openJspiChannel() {
  const { port1, port2 } = new MessageChannel();
  return {
    owner: port1, ioPort: port2,
    write: () => { throw new Error('JSPI workers require binary RPC'); },
    writeFrame: (buffer: ArrayBuffer) => port1.postMessage(buffer, [buffer]),
    close: () => { port1.close(); port2.close(); }
  };
}

async function openMessageChannel(signal: AbortSignal) {
  let broker: typeof import('@wasm-idle/core/sync-worker-channel');
  try { broker = await import('@wasm-idle/core/sync-worker-channel'); }
  catch (cause) { throw new ContainerError('UNSUPPORTED_PROFILE', 'Live WASI requires the service worker channel module', { cause }); }
  signal.throwIfAborted();
  const ioUrl = broker.createSyncChannel();
  if (!ioUrl) throw new ContainerError('UNSUPPORTED_PROFILE', 'Live WASI requires the wasm-idle service worker or cross-origin isolation');
  return {
    ioUrl,
    write: (text: string) => broker.writeSyncChannel(ioUrl, text),
    writeFrame: typeof broker.writeSyncChannelFrame === 'function'
      ? (buffer: ArrayBuffer, legacy: () => string) => broker.writeSyncChannelFrame(ioUrl, buffer, legacy)
      : undefined,
    close: () => broker.closeSyncChannel(ioUrl)
  };
}

/** Common owner lifecycle for real single-module WASI and nested LLVM tool workers. */
export function createLiveWorkerAdapter(options: LiveWorkerAdapterOptions): LiveCommandAdapter {
  const pipeBytes = options.pipeBytes ?? 65536, maxBlockedIoMs = options.maxBlockedIoMs ?? 120000;
  if (!Number.isSafeInteger(pipeBytes) || pipeBytes < 1 || pipeBytes > 65536 || !Number.isSafeInteger(maxBlockedIoMs) || maxBlockedIoMs < 1 || maxBlockedIoMs > 3600000) throw new ContainerError('INVALID_ARGUMENT', 'Invalid live channel limits');
  const workerFactory = options.workerFactory;
  const configure = options.configure;
  const jspi = options.jspi;
  if (jspi !== undefined && typeof jspi !== 'boolean') throw new ContainerError('INVALID_ARGUMENT', 'jspi must be boolean');
  return {
    id: options.id, filesystem: 'live',
    async start(request) {
      request.signal.throwIfAborted();
      const shared = typeof SharedArrayBuffer === 'function' && globalThis.crossOriginIsolated !== false && globalThis.isSecureContext !== false;
      // A custom Worker may predate the JSPI protocol or use a proxy that
      // cannot transfer MessagePorts. Its owner must explicitly opt in.
      const wasm = WebAssembly as typeof WebAssembly & { Suspending?: unknown; promising?: unknown };
      const direct = (jspi ?? options.builtIn) && typeof MessageChannel === 'function' &&
        typeof wasm.Suspending === 'function' && typeof wasm.promising === 'function';
      const transport = direct ? openJspiChannel() : shared ? { buffer: createRpcBuffer(request.generation) } : await openMessageChannel(request.signal);
      const lifetime = new AbortController();
      let readyResolve!: () => void, readyReject!: (error: unknown) => void;
      const ready = new Promise<void>((resolve, reject) => { readyResolve = resolve; readyReject = reject; });
      void ready.catch(() => {});
      let resultResolve!: (result: { code: number }) => void, resultReject!: (error: unknown) => void;
      const result = new Promise<{ code: number }>((resolve, reject) => { resultResolve = resolve; resultReject = reject; });
      void result.catch(() => {});
      let worker: CommandWorker | undefined, dead = false, running = false, isReady = false, completed = false;
      let disposal: Promise<void> | undefined;
      let setup: LiveWorkerSetup | undefined;
      let io: ReturnType<typeof createLiveIo> | undefined, server: ReturnType<typeof createRpcServer> | undefined;
      let unpublish: (() => void) | undefined;
      const dispose = () => disposal ??= (async () => {
        dead = true; lifetime.abort();
        const errors: unknown[] = [];
        for (const close of [() => unpublish?.(), () => server?.stop(), () => { if ('close' in transport) transport.close(); }, () => io?.dispose(), () => setup?.dispose?.()]) {
          try { close(); } catch (error) { errors.push(error); }
        }
        request.signal.removeEventListener('abort', abort);
        readyReject(new ContainerError('ABORTED', 'Live worker stopped'));
        resultReject(new ContainerError('ABORTED', 'Live worker stopped'));
        if (worker) {
          worker.onmessage = null; worker.onerror = null; worker.onmessageerror = null;
          try { await worker.terminate(); } catch (error) { errors.push(error); }
        }
        if (errors.length) throw new AggregateError(errors, 'Live worker cleanup failed');
      })();
      const fail = (error: unknown) => { readyReject(error); resultReject(error); void dispose().catch(() => {}); };
      const abort = () => fail(new ContainerError('ABORTED', 'Live command cancelled'));
      try {
        setup = configure?.(request);
        io = createLiveIo(request.fs, request.limits, pipeBytes, (error) => fail(error), request.stdio, setup?.onFileChange);
        // Filesystem syscalls finish synchronously before dispatch can await stdio.
        // The source is bound by this owner, never supplied by guest RPC metadata.
        const dispatch: Parameters<typeof createRpcServer>[2] = (...args) =>
          request.fs.withMutationSource(request.mutationSource ?? request.generation, () => io!.dispatch(...args));
        if ('buffer' in transport) {
          server = createRpcServer(transport.buffer, request.generation, dispatch);
          const publish = createRpcRevisionPublisher(transport.buffer, request.generation);
          try { unpublish = request.fs.onGenerationChange(publish); publish(request.fs.generation); }
          catch (error) { if (!(error instanceof FsError)) throw error; }
        } else {
          // Without a shared revision counter, each lookup observes the live owner filesystem.
          server = createMessageRpcServer(request.generation, maxBlockedIoMs, dispatch, transport.write, transport.writeFrame);
          if ('owner' in transport) {
            transport.owner.onmessage = event => { void server!.accept(event.data).catch(fail); };
            transport.owner.onmessageerror = () => fail(new Error('RPC request cannot be decoded'));
          }
        }
        worker = workerFactory();
        worker.onmessage = ({ data }) => {
          if (dead) return;
          if (!data || data.version !== 1 || data.generation !== request.generation) { fail(new ContainerError('STARTUP_FAILED', 'Invalid live worker generation')); return; }
          if (data.type === 'io' && !('owner' in transport)) { void server!.accept(data).catch(fail); return; }
          if (data.type === 'ready' && !isReady) { isReady = true; readyResolve(); }
          else if (data.type === 'complete' && running && !completed && Number.isSafeInteger(data.code) && data.code >= 0 && data.code <= 0xffffffff) {
            completed = true;
            void (async () => {
              await setup?.complete?.(data.code, lifetime.signal);
              if (!dead) resultResolve({ code: data.code });
            })().catch(fail);
          }
          else if (data.type === 'error') fail(new ContainerError(isReady ? 'STARTUP_FAILED' : 'UNSUPPORTED_PROFILE', typeof data.message === 'string' ? data.message.slice(0, 512) : 'Live worker failed'));
          else fail(new ContainerError('STARTUP_FAILED', 'Invalid live worker response'));
        };
        worker.onerror = () => fail(new ContainerError('STARTUP_FAILED', 'Live worker crashed'));
        worker.onmessageerror = () => fail(new ContainerError('STARTUP_FAILED', 'Live worker message could not be decoded'));
        request.signal.addEventListener('abort', abort, { once: true });
        if (request.signal.aborted) abort();
        if (!dead) {
          const message = { type: 'prepare', version: 1, generation: request.generation, command: setup?.command ?? request.command, invocation: request.invocation, limits: request.limits, ...('buffer' in transport ? { buffer: transport.buffer } : 'ioPort' in transport ? { ioPort: transport.ioPort } : { ioUrl: transport.ioUrl }), maxBlockedIoMs, openStdio: io.openStdio, configuration: setup?.configuration };
          const ports = 'ioPort' in transport ? [transport.ioPort] : [];
          try { worker.postMessage(message, [...ports, ...(setup?.transfer ?? [])]); }
          catch (error) {
            if (!(error && typeof error === 'object' && 'name' in error && error.name === 'DataCloneError') || !setup?.fallback) throw error;
            worker.postMessage({ ...message, ...setup.fallback() }, ports);
          }
        }
        await ready;
        return {
          stdin: io.stdin, stdout: io.stdout, stderr: io.stderr,
          run() {
            if (dead || running) return Promise.reject(new ContainerError('STARTUP_FAILED', 'Live worker run is single-use'));
            running = true; worker!.postMessage({ type: 'run', version: 1, generation: request.generation }); return result;
          },
          dispose
        };
      } catch (error) { await dispose(); throw error; }
    }
  };
}
