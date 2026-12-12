import { FsError } from '../../fs/errors.js';

/** Only the direct worker channel returns native promises. Keep local, batch and
 * shared-memory calls synchronous, including consecutive chunks of one write. */
export type IoResult<T> = T | Promise<T>;
export type IoMethods<T> = {
  [K in keyof T]: NonNullable<T[K]> extends (...args: infer A) => infer V ? (...args: A) => IoResult<V> : T[K]
};
export function afterIo<T, R>(value: IoResult<T>, next: (value: T) => R): IoResult<R> {
  return value instanceof Promise ? value.then(next) : next(value);
}

/** Advance exactly once per completed iovec or RPC chunk. Never retry a
 * mutation after a yield. Only an errno may turn prior progress into a short
 * transfer, a broken channel always terminates the process. */
export function transferChunks(next: (offset: number) => { length: number; count: IoResult<number> } | undefined): IoResult<number> {
  let total = 0;
  const failed = (error: unknown) => {
    if (total && error instanceof FsError) return total;
    throw error;
  };
  const accept = (count: number, length: number) => {
    if (!Number.isSafeInteger(count) || count < 0 || count > length) throw new FsError('EIO', 'Invalid transfer count');
    total += count;
    return count === length;
  };
  const advance = (): IoResult<number> => {
    try {
      for (;;) {
        const chunk = next(total);
        if (!chunk) return total;
        const { count, length } = chunk;
        if (count instanceof Promise) return count.then(n => accept(n, length) ? advance() : total).catch(failed);
        if (!accept(count, length)) return total;
      }
    } catch (error) { return failed(error); }
  };
  return advance();
}
