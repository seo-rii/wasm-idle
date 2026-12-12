// WASI Preview 1 uses byte lengths, including the terminating NUL of every string.
// Encode once so sizes_get and get always use the same snapshot.
export function wasiStringImports(memory, args, env = []) {
    const encoder = new TextEncoder();
    function table(values) {
        const entries = values.map((value) => encoder.encode(value + '\0'));
        const size = entries.reduce((n, bytes) => n + bytes.length, 0);
        return {
            sizes(count, length) {
                const view = new DataView(memory());
                view.setUint32(count >>> 0, entries.length, true);
                view.setUint32(length >>> 0, size, true);
                return 0;
            },
            get(pointers, address) {
                const buffer = memory();
                const view = new DataView(buffer);
                const bytes = new Uint8Array(buffer);
                let ptr = address >>> 0;
                let index = pointers >>> 0;
                for (const entry of entries) {
                    view.setUint32(index, ptr, true);
                    bytes.set(entry, ptr);
                    index += 4;
                    ptr += entry.length;
                }
                return 0;
            }
        };
    }
    const argv = table(args);
    const environ = table(env);
    return {
        args_sizes_get: argv.sizes,
        args_get: argv.get,
        environ_sizes_get: environ.sizes,
        environ_get: environ.get
    };
}
function now(clock) {
    return clock === 1 && typeof performance !== 'undefined'
        ? BigInt(Math.floor(performance.now() * 1e6))
        : BigInt(Date.now()) * 1000000n;
}
/** Install as a JSPI suspending import. Keep FD and multi-event polling on the host. */
export function createWasiClockPoll(memory, fallback, signal) {
    return (input, output, count, size) => {
        signal?.throwIfAborted();
        const original = () => (fallback ? Number(fallback(input, output, count, size)) : 52); // NOSYS
        if (count !== 1)
            return original();
        const view = new DataView(memory());
        const sub = input >>> 0;
        if (view.getUint8(sub + 8) !== 0)
            return original();
        const clock = view.getUint32(sub + 16, true);
        const flags = view.getUint16(sub + 40, true);
        if (clock > 1 || flags > 1)
            return original();
        const userdata = view.getBigUint64(sub, true);
        const timeout = view.getBigUint64(sub + 24, true);
        // Relative waits must not jump when the wall clock is adjusted.
        const source = flags === 1 ? clock : 1;
        const end = flags === 1 ? timeout : now(source) + timeout;
        function complete() {
            // The guest memory can grow while suspended.
            const result = new DataView(memory());
            new Uint8Array(result.buffer, output >>> 0, 32).fill(0);
            result.setBigUint64(output >>> 0, userdata, true);
            result.setUint32(size >>> 0, 1, true);
            return 0;
        }
        if (end <= now(source))
            return complete();
        return new Promise((resolve, reject) => {
            let timer;
            function abort() {
                clearTimeout(timer);
                reject(signal.reason);
            }
            function wake() {
                const remaining = end - now(source);
                if (remaining > 0n) {
                    timer = setTimeout(wake, Math.min(2147483647, Number((remaining + 999999n) / 1000000n)));
                    return;
                }
                signal?.removeEventListener('abort', abort);
                try {
                    resolve(complete());
                }
                catch (error) {
                    reject(error);
                }
            }
            signal?.addEventListener('abort', abort, { once: true });
            wake();
        });
    };
}
//# sourceMappingURL=wasi-host.js.map