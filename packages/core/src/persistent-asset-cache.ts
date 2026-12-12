import { verifyRuntimeAssetIntegrity } from './asset-integrity.js';
import { RUNTIME_ASSET_LOCK_VERSION } from './runtime-asset-version.generated.js';

/** CacheStorage bodies and IndexedDB metadata share the host origin's storage quota. */
export type RuntimeAssetCacheOptions =
	| false
	| {
			enabled?: boolean;
			maxBytes?: number;
			maxEntryBytes?: number;
			maxEntries?: number;
			storageReserveBytes?: number;
			eviction?: 'lru' | 'none';
			namespace?: string;
			version?: string;
	  };

export interface ResolvedRuntimeAssetCacheOptions {
	enabled: boolean;
	maxBytes: number;
	maxEntryBytes: number;
	maxEntries: number;
	storageReserveBytes: number;
	eviction: 'lru' | 'none';
	namespace: string;
	version: string;
}

export interface RuntimePersistentAssetIdentity {
	url: string;
	sha256: string;
	bytes?: number;
	version?: string;
	/** A digest of caller-specific URL/redirect/MIME validation rules, when those affect eligibility. */
	validationKey?: string;
}

export interface RuntimePersistentAssetRequest {
	identity: RuntimePersistentAssetIdentity;
	cache?: RuntimeAssetCacheOptions;
	signal?: AbortSignal;
}

/** Structural producer contract: no dependency on Core is required in nested runtime Workers. */
export interface RuntimeAssetCacheBackendIdentity {
	readonly url: string;
	readonly sha256: string;
	readonly bytes: number;
	readonly validationKey?: string;
}

export interface RuntimeAssetCacheBackend {
	read(
		identity: RuntimeAssetCacheBackendIdentity,
		signal?: AbortSignal
	): Promise<Uint8Array | undefined>;
	write(
		identity: RuntimeAssetCacheBackendIdentity,
		bytes: Uint8Array,
		signal?: AbortSignal
	): Promise<boolean>;
}

/** Locally generated artifacts have a configuration key and a digest computed before storage. */
export interface RuntimeGeneratedAssetCacheBackend {
	read(key: string, signal?: AbortSignal): Promise<Uint8Array | undefined>;
	write(key: string, bytes: Uint8Array, signal?: AbortSignal): Promise<boolean>;
	remove(key: string, signal?: AbortSignal): Promise<void>;
}

const MAX_GENERATED_ENTRY_BYTES = 64 * 1024 * 1024;

/** Generated artifacts share the same namespace, LRU and quota budget as downloaded assets. */
export function createRuntimeGeneratedAssetCacheBackend(
	cache?: RuntimeAssetCacheOptions
): RuntimeGeneratedAssetCacheBackend {
	const policy = Object.freeze(resolveRuntimeAssetCacheOptions(cache));
	const identityFor = async (key: string) => {
		if (!policy.enabled || typeof key !== 'string' || !key || key.length > 64 * 1024)
			return undefined;
		try {
			const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key));
			const hash = Array.from(new Uint8Array(digest), (byte) =>
				byte.toString(16).padStart(2, '0')
			).join('');
			return {
				url: `https://wasm-idle.invalid/.generated-assets/${policy.namespace}/${hash}`,
				validationKey: `generated-v1:${hash}`
			};
		} catch {
			return undefined;
		}
	};
	const matches = (record: AssetRecord, identity: { url: string; validationKey: string }) =>
		record.references.some(
			(reference) =>
				reference.url === identity.url && reference.validationKey === identity.validationKey
		);
	return Object.freeze({
		async read(key: string, signal?: AbortSignal) {
			checkAbort(signal);
			const identity = await identityFor(key);
			if (!identity) return undefined;
			return withStorage(policy, signal, async (cache, db, signal) => {
				const record = (await records(db)).find((record) => matches(record, identity));
				if (
					!record ||
					record.bytes >
						Math.min(policy.maxEntryBytes, policy.maxBytes, MAX_GENERATED_ENTRY_BYTES)
				)
					return undefined;
				const response = await cache.match(bodyKey(policy, record.sha256));
				try {
					if (!response) throw new Error('Generated artifact body is missing');
					const bytes = await readBoundedBody(response, record.bytes, signal);
					await waitForStorage(
						verifyRuntimeAssetIntegrity({
							asset: identity.url,
							bytes,
							expected: record
						}),
						signal
					);
					checkAbort(signal);
					try {
						addReference(
							record,
							{ ...identity, sha256: record.sha256, bytes: record.bytes },
							policy
						);
						await transact(db, 'readwrite', (store) => store.put(record));
					} catch {
						/* Verified bytes survive a metadata/quota failure. */
					}
					return bytes;
				} catch {
					checkAbort(signal);
					await removeRecord(cache, db, policy, record);
					return undefined;
				}
			});
		},
		async write(key: string, contents: Uint8Array, signal?: AbortSignal) {
			checkAbort(signal);
			if (
				!canStore(policy) ||
				!contents.byteLength ||
				contents.byteLength >
					Math.min(policy.maxBytes, policy.maxEntryBytes, MAX_GENERATED_ENTRY_BYTES)
			)
				return false;
			const identity = await identityFor(key);
			if (!identity) return false;
			const bytes = Uint8Array.from(contents);
			let sha256: string;
			try {
				sha256 = Array.from(
					new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)),
					(byte) => byte.toString(16).padStart(2, '0')
				).join('');
			} catch {
				return false;
			}
			return (
				(await withStorage(policy, signal, async (cache, db) => {
					let all = await records(db);
					const known = new Set(all.map((record) => bodyKey(policy, record.sha256)));
					for (const key of await cache.keys())
						if (!known.has(key.url)) await cache.delete(key);
					// A rebuilt configuration must replace its previous body, including rejected PCHs.
					for (const old of all) {
						if (old.sha256 === sha256 || !matches(old, identity)) continue;
						old.references = old.references.filter(
							(reference) =>
								reference.url !== identity.url ||
								reference.validationKey !== identity.validationKey
						);
						if (old.references.length)
							await transact(db, 'readwrite', (store) => store.put(old));
						else await removeRecord(cache, db, policy, old);
					}
					all = await records(db);
					const existing = all.find((record) => record.sha256 === sha256);
					const record: AssetRecord = existing ?? {
						sha256,
						bytes: bytes.byteLength,
						lastUsed: 0,
						references: []
					};
					if (record.bytes !== bytes.byteLength) return false;
					addReference(record, { ...identity, sha256, bytes: bytes.byteLength }, policy);
					if (
						!(await makeRoom(
							cache,
							db,
							policy,
							all,
							existing ? 0 : bytes.byteLength,
							existing ? 0 : 1,
							sha256
						))
					)
						return false;
					checkAbort(signal);
					await cache.put(
						bodyKey(policy, sha256),
						new Response(bytes, {
							headers: {
								'Content-Type': 'application/octet-stream',
								'Content-Length': String(bytes.byteLength)
							}
						})
					);
					try {
						await transact(db, 'readwrite', (store) => {
							store.delete(USAGE_KEY);
							return store.put(record);
						});
					} catch (error) {
						if (!existing) await cache.delete(bodyKey(policy, sha256));
						throw error;
					}
					return true;
				})) ?? false
			);
		},
		async remove(key: string, signal?: AbortSignal) {
			const identity = await identityFor(key);
			if (!identity) return;
			await withStorage(policy, signal, async (cache, db) => {
				for (const record of await records(db)) {
					if (!matches(record, identity)) continue;
					record.references = record.references.filter(
						(reference) =>
							reference.url !== identity.url ||
							reference.validationKey !== identity.validationKey
					);
					if (record.references.length)
						await transact(db, 'readwrite', (store) => store.put(record));
					else await removeRecord(cache, db, policy, record);
				}
			});
		}
	});
}

/** Capture a policy once per operation; later global changes cannot alter in-flight cache decisions. */
export function createRuntimeAssetCacheBackend(
	cache?: RuntimeAssetCacheOptions
): RuntimeAssetCacheBackend {
	const policy = Object.freeze(resolveRuntimeAssetCacheOptions(cache));
	const snapshot = (
		identity: RuntimeAssetCacheBackendIdentity
	): RuntimePersistentAssetIdentity => ({
		url: identity.url,
		sha256: identity.sha256,
		bytes: identity.bytes,
		validationKey: identity.validationKey
	});
	return Object.freeze({
		read: (identity: RuntimeAssetCacheBackendIdentity, signal?: AbortSignal) =>
			readPersistentRuntimeAsset({ identity: snapshot(identity), cache: policy, signal }),
		write: (
			identity: RuntimeAssetCacheBackendIdentity,
			bytes: Uint8Array,
			signal?: AbortSignal
		) =>
			writePersistentRuntimeAsset({
				identity: snapshot(identity),
				bytes,
				cache: policy,
				signal
			})
	});
}

export interface RuntimeAssetCacheStats {
	available: boolean;
	entries: number;
	bytes: number;
	maxBytes: number;
	versions: string[];
	quotaBytes?: number;
	usageBytes?: number;
}

interface AssetRecord {
	sha256: string;
	bytes: number;
	lastUsed: number;
	references: { version: string; url: string; validationKey?: string }[];
}

const DEFAULTS: Readonly<ResolvedRuntimeAssetCacheOptions> = Object.freeze({
	enabled: true,
	maxBytes: 512 * 1024 * 1024,
	maxEntryBytes: 512 * 1024 * 1024,
	maxEntries: 4096,
	storageReserveBytes: 64 * 1024 * 1024,
	eviction: 'lru',
	namespace: 'wasm-idle',
	version: RUNTIME_ASSET_LOCK_VERSION
});
const STORAGE_TIMEOUT_MS = 3000;
// Queued work behind another tab or call is not a storage failure, but a holder whose native
// mutation never settles must still turn into a cache miss rather than a hung load.
const LOCK_TIMEOUT_MS = 30_000;
// Locks whose last wait expired. A load both reads and writes, so a holder that never releases
// would otherwise cost every later call the full LOCK_TIMEOUT_MS. Acquiring the lock clears it.
const stalledLocks = new Set<string>();
let globalOptions: RuntimeAssetCacheOptions = {};

/** Replace global defaults. Pass {} to reset, or false to disable all persistent access. */
export function configureRuntimeAssetCache(options: RuntimeAssetCacheOptions): void {
	const next = options === false ? false : { ...options };
	resolveOptions([next]);
	globalOptions = next;
}

export function getRuntimeAssetCacheOptions(): ResolvedRuntimeAssetCacheOptions {
	return resolveOptions([globalOptions]);
}

/** Later layers override earlier ones; only enabled:true re-enables an explicitly disabled cache. */
export function resolveRuntimeAssetCacheOptions(
	...layers: (RuntimeAssetCacheOptions | undefined)[]
): ResolvedRuntimeAssetCacheOptions {
	return resolveOptions([globalOptions, ...layers]);
}

function resolveOptions(
	layers: (RuntimeAssetCacheOptions | undefined)[]
): ResolvedRuntimeAssetCacheOptions {
	const result = { ...DEFAULTS };
	for (const layer of layers) {
		if (layer === false) result.enabled = false;
		else if (layer) {
			for (const [key, value] of Object.entries(layer)) {
				if (value !== undefined && Object.hasOwn(DEFAULTS, key)) {
					(result as unknown as Record<string, unknown>)[key] = value;
				}
			}
		}
	}
	for (const key of ['maxBytes', 'maxEntryBytes', 'maxEntries', 'storageReserveBytes'] as const) {
		if (!Number.isSafeInteger(result[key]) || result[key] < 0)
			throw new TypeError(`Invalid asset cache ${key}`);
	}
	if (typeof result.enabled !== 'boolean' || !['lru', 'none'].includes(result.eviction)) {
		throw new TypeError('Invalid asset cache policy');
	}
	if (typeof result.namespace !== 'string' || !/^[a-zA-Z0-9._-]{1,100}$/u.test(result.namespace))
		throw new TypeError('Invalid asset cache namespace');
	if (typeof result.version !== 'string' || !result.version || result.version.length > 256) {
		throw new TypeError('Invalid asset cache version');
	}
	return result;
}

function checkAbort(signal?: AbortSignal): void {
	if (signal?.aborted) {
		throw signal.reason !== undefined
			? signal.reason
			: new DOMException('Aborted', 'AbortError');
	}
}

function validIdentity(identity: RuntimePersistentAssetIdentity): boolean {
	return (
		typeof identity.url === 'string' &&
		identity.url.length > 0 &&
		identity.url.length <= 8192 &&
		!identity.url.includes('\0') &&
		typeof identity.sha256 === 'string' &&
		/^[a-f0-9]{64}$/u.test(identity.sha256) &&
		(identity.bytes === undefined ||
			(Number.isSafeInteger(identity.bytes) && identity.bytes >= 0)) &&
		(identity.validationKey === undefined ||
			(typeof identity.validationKey === 'string' &&
				identity.validationKey.length <= 8192)) &&
		(identity.version === undefined ||
			(typeof identity.version === 'string' &&
				identity.version.length > 0 &&
				identity.version.length <= 256))
	);
}

function snapshotIdentity(
	identity: RuntimePersistentAssetIdentity
): RuntimePersistentAssetIdentity {
	const snapshot = { ...identity };
	if (!validIdentity(snapshot)) throw new TypeError('Invalid runtime asset integrity identity');
	return snapshot;
}

function storageName(options: ResolvedRuntimeAssetCacheOptions): string {
	return `wasm-idle-assets-v1:${options.namespace}`;
}

function bodyKey(options: ResolvedRuntimeAssetCacheOptions, sha256: string): string {
	return `https://wasm-idle.invalid/.runtime-assets/${options.namespace}/${sha256}`;
}

function canStore(options: ResolvedRuntimeAssetCacheOptions): boolean {
	// Without a cross-tab lock, do not perform quota-sensitive writes or garbage collection.
	try {
		return (
			options.enabled &&
			options.maxBytes > 0 &&
			options.maxEntryBytes > 0 &&
			options.maxEntries > 0 &&
			typeof globalThis.caches !== 'undefined' &&
			typeof globalThis.indexedDB !== 'undefined' &&
			typeof globalThis.navigator?.locks?.request === 'function'
		);
	} catch {
		return false;
	}
}

/** Only reads may be abandoned. Non-cancellable writes retain the namespace lock until settled. */
type StorageCache = Pick<Cache, 'match' | 'put' | 'delete' | 'keys'>;
interface StorageDatabase {
	connection: IDBDatabase;
	signal: AbortSignal;
}

function waitForStorage<T>(pending: Promise<T>, signal: AbortSignal): Promise<T> {
	return new Promise((resolve, reject) => {
		const abort = () => {
			signal.removeEventListener('abort', abort);
			reject(signal.reason);
		};
		pending.then(
			(value) => {
				signal.removeEventListener('abort', abort);
				if (signal.aborted) reject(signal.reason);
				else resolve(value);
			},
			(error) => {
				signal.removeEventListener('abort', abort);
				reject(error);
			}
		);
		if (signal.aborted) abort();
		else signal.addEventListener('abort', abort, { once: true });
	});
}

function openDatabase(name: string, signal: AbortSignal): Promise<IDBDatabase> {
	checkAbort(signal);
	return new Promise((resolve, reject) => {
		let finished = false;
		const request = indexedDB.open(name, 1);
		const abort = () => {
			finished = true;
			signal.removeEventListener('abort', abort);
			reject(signal.reason);
		};
		signal.addEventListener('abort', abort, { once: true });
		request.onupgradeneeded = () => {
			if (finished) request.transaction?.abort();
			else request.result.createObjectStore('assets', { keyPath: 'sha256' });
		};
		request.onsuccess = () => {
			signal.removeEventListener('abort', abort);
			if (finished) request.result.close();
			else {
				finished = true;
				resolve(request.result);
			}
		};
		request.onerror = () => {
			signal.removeEventListener('abort', abort);
			finished = true;
			reject(request.error);
		};
	});
}

function transact<T>(
	db: StorageDatabase,
	mode: IDBTransactionMode,
	operation: (store: IDBObjectStore) => IDBRequest<T>
): Promise<T> {
	checkAbort(db.signal);
	return new Promise((resolve, reject) => {
		const transaction = db.connection.transaction('assets', mode);
		const abort = () => {
			try {
				transaction.abort();
			} catch {
				/* The transaction may have just completed. */
			}
		};
		const timer = setTimeout(abort, STORAGE_TIMEOUT_MS);
		db.signal.addEventListener('abort', abort, { once: true });
		const cleanup = () => {
			clearTimeout(timer);
			db.signal.removeEventListener('abort', abort);
		};
		let request: IDBRequest<T>;
		try {
			request = operation(transaction.objectStore('assets'));
		} catch (error) {
			cleanup();
			try {
				transaction.abort();
			} catch {
				/* Already inactive. */
			}
			reject(error);
			return;
		}
		transaction.oncomplete = () => {
			cleanup();
			if (db.signal.aborted) reject(db.signal.reason);
			else resolve(request.result);
		};
		// A request error starts the browser's abort; wait for onabort before releasing the lock.
		transaction.onabort = () => {
			cleanup();
			reject(
				db.signal.aborted
					? db.signal.reason
					: (transaction.error ?? new Error('Asset cache database transaction failed'))
			);
		};
	});
}

async function withStorage<T>(
	options: ResolvedRuntimeAssetCacheOptions,
	signal: AbortSignal | undefined,
	operation: (cache: StorageCache, db: StorageDatabase, signal: AbortSignal) => Promise<T>,
	mode: LockMode = 'exclusive'
): Promise<T | undefined> {
	checkAbort(signal);
	if (!canStore(options)) return undefined;
	const lockAbort = new AbortController();
	const abortLock = () => lockAbort.abort(signal?.reason);
	signal?.addEventListener('abort', abortLock, { once: true });
	const lockName = storageName(options);
	let timer = setTimeout(
		() => {
			stalledLocks.add(lockName);
			lockAbort.abort(new Error('Asset cache lock timed out'));
		},
		stalledLocks.has(lockName) ? STORAGE_TIMEOUT_MS : LOCK_TIMEOUT_MS
	);
	try {
		const pending = navigator.locks.request(
			lockName,
			{ signal: lockAbort.signal, mode },
			async () => {
				const signal = lockAbort.signal;
				// A grant proves no incompatible writer still holds the namespace lock.
				stalledLocks.delete(lockName);
				checkAbort(signal);
				// Time queued behind earlier holders must not eat into this operation's deadline
				// for storage opening, body reads and metadata work.
				clearTimeout(timer);
				timer = setTimeout(
					() => lockAbort.abort(new Error('Asset cache operation timed out')),
					STORAGE_TIMEOUT_MS
				);
				const db = await openDatabase(storageName(options), signal);
				try {
					checkAbort(signal);
					const cache = await waitForStorage(caches.open(storageName(options)), signal);
					checkAbort(signal);
					const guarded: StorageCache = {
						match: (...args) => {
							checkAbort(signal);
							return waitForStorage(cache.match(...args), signal);
						},
						keys: (...args) => {
							checkAbort(signal);
							return waitForStorage(cache.keys(...args), signal);
						},
						put: async (...args) => {
							checkAbort(signal);
							await cache.put(...args);
							checkAbort(signal);
						},
						delete: async (...args) => {
							checkAbort(signal);
							const result = await cache.delete(...args);
							checkAbort(signal);
							return result;
						}
					};
					const result = await operation(guarded, { connection: db, signal }, signal);
					checkAbort(signal);
					return result;
				} finally {
					db.close();
				}
			}
		);
		// Settle the caller even if a native mutation cannot stop. Its callback still owns the lock,
		// and all subsequent mutations are fenced off. Queued callers miss after LOCK_TIMEOUT_MS,
		// and later callers after STORAGE_TIMEOUT_MS until the lock is granted again.
		return await waitForStorage(pending, lockAbort.signal);
	} catch {
		// Storage denial, quota exhaustion, unsupported APIs and lock timeouts are cache misses.
		checkAbort(signal);
		return undefined;
	} finally {
		clearTimeout(timer);
		signal?.removeEventListener('abort', abortLock);
	}
}

function addReference(
	record: AssetRecord,
	identity: RuntimePersistentAssetIdentity,
	options: ResolvedRuntimeAssetCacheOptions
): void {
	const version = identity.version ?? options.version;
	if (
		!record.references.some(
			(reference) =>
				reference.version === version &&
				reference.url === identity.url &&
				reference.validationKey === identity.validationKey
		)
	) {
		// Bound metadata independently of body sizes. Dropping a reference is never safe for version GC.
		if (record.references.length >= 4096)
			throw new Error('Asset cache reference limit reached');
		record.references.push({
			version,
			url: identity.url,
			validationKey: identity.validationKey
		});
	}
	record.lastUsed = Date.now();
}

function validRecord(value: AssetRecord): boolean {
	return (
		!!value &&
		/^[a-f0-9]{64}$/u.test(value.sha256) &&
		Number.isSafeInteger(value.bytes) &&
		value.bytes >= 0 &&
		Number.isFinite(value.lastUsed) &&
		Array.isArray(value.references) &&
		value.references.length <= 4096 &&
		value.references.every(
			(reference) =>
				typeof reference?.version === 'string' &&
				typeof reference.url === 'string' &&
				(reference.validationKey === undefined ||
					typeof reference.validationKey === 'string')
		)
	);
}

// Outside the SHA-256 key space. Keep the aggregate in the same IDB transaction
// as each insertion, under the existing exclusive namespace lock. Older readers
// remove this optional row, in which case the next writer rebuilds it.
const USAGE_KEY = '!usage-v1';
interface Usage {
	sha256: typeof USAGE_KEY;
	bytes: number;
	count: number;
	writes: number;
}
async function forgetRecord(db: StorageDatabase, sha256: string) {
	await transact(db, 'readwrite', (store) => {
		store.delete(USAGE_KEY);
		return store.delete(sha256);
	});
}

async function canAppend(
	db: StorageDatabase,
	options: ResolvedRuntimeAssetCacheOptions,
	bytes: number
) {
	const usage = await transact<Usage | undefined>(db, 'readonly', (store) =>
		store.get(USAGE_KEY)
	);
	if (
		!usage ||
		usage.sha256 !== USAGE_KEY ||
		![usage.bytes, usage.count, usage.writes].every(
			(value) => Number.isSafeInteger(value) && value >= 0
		) ||
		usage.writes >= 64 ||
		usage.count >= options.maxEntries
	)
		return;
	if (usage.bytes + bytes > (await effectiveBudget(options, usage.bytes, db.signal))) return;
	return usage;
}

async function records(db: StorageDatabase): Promise<AssetRecord[]> {
	const result = await transact<AssetRecord[]>(db, 'readonly', (store) => store.getAll());
	// Drop corrupt records rather than failing every write, prune and stats call for the namespace.
	// Orphan sweeps reclaim their bodies, and hits always re-verify the body digest.
	for (const record of result)
		if (record.sha256 !== USAGE_KEY && !validRecord(record))
			await forgetRecord(db, record.sha256);
	return result.filter(validRecord);
}

async function removeRecord(
	cache: StorageCache,
	db: StorageDatabase,
	options: ResolvedRuntimeAssetCacheOptions,
	record: AssetRecord
): Promise<void> {
	await cache.delete(bodyKey(options, record.sha256));
	await forgetRecord(db, record.sha256);
}

async function estimateStorage(signal: AbortSignal): Promise<StorageEstimate | undefined> {
	try {
		checkAbort(signal);
		return await waitForStorage(Promise.resolve(navigator.storage?.estimate?.()), signal);
	} catch {
		checkAbort(signal);
		return undefined;
	}
}

async function readBoundedBody(
	response: Response,
	maxBytes: number,
	signal: AbortSignal
): Promise<Uint8Array> {
	checkAbort(signal);
	const reader = response.body?.getReader();
	if (!reader) return new Uint8Array();
	const chunks: Uint8Array[] = [];
	let size = 0;
	try {
		while (true) {
			checkAbort(signal);
			const { done, value } = await waitForStorage(reader.read(), signal);
			if (done) break;
			size += value.byteLength;
			if (size > maxBytes) throw new Error('Cached asset exceeds expected size');
			chunks.push(value);
		}
	} catch (error) {
		// Stream cancellation may itself never settle; it must not retain the storage lock.
		void reader.cancel().catch(() => {});
		throw error;
	} finally {
		reader.releaseLock();
	}
	const bytes = new Uint8Array(size);
	let offset = 0;
	for (const chunk of chunks) {
		bytes.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return bytes;
}

async function effectiveBudget(
	options: ResolvedRuntimeAssetCacheOptions,
	existingBytes: number,
	signal: AbortSignal
): Promise<number> {
	const estimate = await estimateStorage(signal);
	if (
		typeof estimate?.quota !== 'number' ||
		typeof estimate.usage !== 'number' ||
		!Number.isFinite(estimate.quota) ||
		!Number.isFinite(estimate.usage)
	)
		return options.maxBytes;
	return Math.max(
		0,
		Math.min(
			options.maxBytes,
			estimate.quota - estimate.usage + existingBytes - options.storageReserveBytes
		)
	);
}

async function makeRoom(
	cache: StorageCache,
	db: StorageDatabase,
	options: ResolvedRuntimeAssetCacheOptions,
	all: AssetRecord[],
	incomingBytes: number,
	incomingEntries: number,
	keepHash?: string
): Promise<boolean> {
	let bytes = all.reduce((sum, record) => sum + record.bytes, 0);
	let count = all.length;
	const budget = await effectiveBudget(options, bytes, db.signal);
	if (incomingBytes > budget || incomingEntries > options.maxEntries) return false;
	const fits = () =>
		bytes + incomingBytes <= budget && count + incomingEntries <= options.maxEntries;
	if (fits()) return true;
	if (options.eviction === 'none') return false;
	for (const record of [...all].sort(
		(a, b) => a.lastUsed - b.lastUsed || a.sha256.localeCompare(b.sha256)
	)) {
		if (record.sha256 === keepHash) continue;
		await removeRecord(cache, db, options, record);
		bytes -= record.bytes;
		all.splice(all.indexOf(record), 1);
		count--;
		if (fits()) return true;
	}
	return fits();
}

/** Only an expected digest supplied by a trusted release/custom manifest can yield a hit. */
export async function readPersistentRuntimeAsset(
	request: RuntimePersistentAssetRequest
): Promise<Uint8Array | undefined> {
	request = { ...request, identity: snapshotIdentity(request.identity) };
	const options = resolveRuntimeAssetCacheOptions(request.cache);
	checkAbort(request.signal);
	if (
		!options.enabled ||
		(request.identity.bytes !== undefined &&
			request.identity.bytes > Math.min(options.maxBytes, options.maxEntryBytes))
	)
		return undefined;
	const invalidBody = Symbol('invalid cached asset body');
	const read =
		(repair: boolean) =>
		async (cache: StorageCache, db: StorageDatabase, signal: AbortSignal) => {
			const record = await transact<AssetRecord | undefined>(db, 'readonly', (store) =>
				store.get(request.identity.sha256)
			);
			if (
				!record ||
				!validRecord(record) ||
				record.sha256 !== request.identity.sha256 ||
				record.bytes > Math.min(options.maxBytes, options.maxEntryBytes) ||
				(request.identity.bytes !== undefined && request.identity.bytes !== record.bytes)
			)
				return undefined;
			if (
				request.identity.validationKey !== undefined &&
				!record.references.some(
					(reference) =>
						reference.url === request.identity.url &&
						reference.validationKey === request.identity.validationKey
				)
			)
				return undefined;
			const response = await cache.match(bodyKey(options, request.identity.sha256));
			if (!response) {
				if (!repair) return invalidBody;
				await forgetRecord(db, record.sha256);
				return undefined;
			}
			let bytes: Uint8Array;
			try {
				bytes = await readBoundedBody(
					response,
					Math.min(record.bytes, options.maxBytes, options.maxEntryBytes),
					signal
				);
				await waitForStorage(
					verifyRuntimeAssetIntegrity({
						asset: request.identity.url,
						bytes,
						expected: {
							sha256: request.identity.sha256,
							bytes: request.identity.bytes ?? record.bytes
						}
					}),
					signal
				);
			} catch {
				checkAbort(signal);
				if (!repair) return invalidBody;
				await removeRecord(cache, db, options, record);
				return undefined;
			}
			checkAbort(request.signal);
			try {
				// Shared readers may add different version references to the same body.
				// Read/merge/write in one IDB transaction so neither reader loses the other.
				await transact(db, 'readwrite', (store) => {
					const current = store.get(record.sha256) as IDBRequest<AssetRecord | undefined>;
					current.onsuccess = () => {
						try {
							const latest = current.result;
							if (!latest || !validRecord(latest)) return;
							addReference(latest, request.identity, options);
							store.put(latest);
						} catch {
							// Event-handler exceptions would otherwise escape as global errors.
							// Let transact observe abort before releasing the shared lock.
							try {
								store.transaction.abort();
							} catch {}
						}
					};
					return current;
				});
			} catch {
				// A bookkeeping/quota failure must not hide already verified offline bytes.
			}
			return bytes;
		};
	// Concurrent readers keep writers/clear/prune fenced until verification and
	// reference publication finish, without serializing independent body reads.
	const result = await withStorage(options, request.signal, read(false), 'shared');
	if (result !== invalidBody) return result;
	// Never upgrade a held shared lock. Recheck under an exclusive lock before
	// removing corruption: a queued writer may have repaired the body meanwhile.
	const repaired = await withStorage(options, request.signal, read(true));
	return repaired === invalidBody ? undefined : repaired;
}

/** Verify before publishing. Storage failures return false; integrity/abort failures reject. */
export async function writePersistentRuntimeAsset(
	request: RuntimePersistentAssetRequest & { bytes: Uint8Array }
): Promise<boolean> {
	request = { ...request, identity: snapshotIdentity(request.identity) };
	const options = resolveRuntimeAssetCacheOptions(request.cache);
	checkAbort(request.signal);
	if (
		!options.enabled ||
		!canStore(options) ||
		request.bytes.byteLength > Math.min(options.maxBytes, options.maxEntryBytes)
	)
		return false;
	const bytes = Uint8Array.from(request.bytes);
	await verifyRuntimeAssetIntegrity({
		asset: request.identity.url,
		bytes,
		expected: { sha256: request.identity.sha256, bytes: request.identity.bytes }
	});
	checkAbort(request.signal);
	return (
		(await withStorage(options, request.signal, async (cache, db) => {
			let usage = await canAppend(db, options, bytes.byteLength);
			let existing: AssetRecord | undefined;
			if (usage) {
				existing = await transact<AssetRecord | undefined>(db, 'readonly', (store) =>
					store.get(request.identity.sha256)
				);
				if (existing && !validRecord(existing)) usage = undefined;
			}
			if (!usage) {
				// Sweep on cold start, under budget pressure, and periodically, not per file.
				const all = await records(db);
				const known = new Set(all.map((record) => bodyKey(options, record.sha256)));
				for (const key of await cache.keys())
					if (!known.has(key.url)) await cache.delete(key);
				existing = all.find((record) => record.sha256 === request.identity.sha256);
				if (
					!(await makeRoom(
						cache,
						db,
						options,
						all,
						existing ? 0 : bytes.byteLength,
						existing ? 0 : 1,
						request.identity.sha256
					))
				)
					return false;
				usage = {
					sha256: USAGE_KEY,
					count: all.length,
					bytes: all.reduce((n, record) => n + record.bytes, 0),
					writes: 0
				};
			}
			const record: AssetRecord = existing ?? {
				sha256: request.identity.sha256,
				bytes: bytes.byteLength,
				lastUsed: 0,
				references: []
			};
			if (record.bytes !== bytes.byteLength) return false;
			addReference(record, request.identity, options);
			if (!existing) {
				usage.count++;
				usage.bytes += bytes.byteLength;
			}
			usage.writes++;
			checkAbort(request.signal);
			await cache.put(
				bodyKey(options, record.sha256),
				new Response(bytes, {
					headers: {
						'Content-Type': 'application/octet-stream',
						'Content-Length': String(bytes.byteLength)
					}
				})
			);
			try {
				await transact(db, 'readwrite', (store) => {
					store.put(usage);
					return store.put(record);
				});
			} catch (error) {
				// Do not leave unaccounted large bodies behind after a metadata/quota failure.
				if (!existing) await cache.delete(bodyKey(options, record.sha256));
				throw error;
			}
			return true;
		})) ?? false
	);
}

/** The load callback's own network, validation and cancellation errors are never swallowed. */
export async function loadPersistentRuntimeAsset(
	request: RuntimePersistentAssetRequest & { load: () => Promise<Uint8Array> }
): Promise<Uint8Array> {
	request = { ...request, identity: snapshotIdentity(request.identity) };
	const cache = resolveRuntimeAssetCacheOptions(request.cache);
	const hit = await readPersistentRuntimeAsset({ ...request, cache });
	if (hit) return hit;
	checkAbort(request.signal);
	const bytes = Uint8Array.from(await request.load());
	checkAbort(request.signal);
	// Validate downloads even if the user disabled caching or storage is unavailable.
	await verifyRuntimeAssetIntegrity({
		asset: request.identity.url,
		bytes,
		expected: { sha256: request.identity.sha256, bytes: request.identity.bytes }
	});
	await writePersistentRuntimeAsset({ ...request, cache, bytes });
	checkAbort(request.signal);
	return bytes;
}

export async function getRuntimeAssetCacheStats(
	cache?: RuntimeAssetCacheOptions
): Promise<RuntimeAssetCacheStats> {
	const options = resolveRuntimeAssetCacheOptions(cache);
	const empty: RuntimeAssetCacheStats = {
		available: false,
		entries: 0,
		bytes: 0,
		maxBytes: options.maxBytes,
		versions: []
	};
	return (
		(await withStorage(options, undefined, async (_cache, db) => {
			const all = await records(db);
			const estimate = await estimateStorage(db.signal);
			return {
				available: true,
				entries: all.length,
				bytes: all.reduce((sum, record) => sum + record.bytes, 0),
				maxBytes: options.maxBytes,
				versions: [
					...new Set(
						all.flatMap((record) =>
							record.references.map((reference) => reference.version)
						)
					)
				].sort(),
				quotaBytes: estimate?.quota,
				usageBytes: estimate?.usage
			};
		})) ?? empty
	);
}

/** Clear only this library's selected namespace; a version clear preserves other versions' bodies. */
export async function clearRuntimeAssetCache(
	request: { cache?: RuntimeAssetCacheOptions; version?: string } = {}
): Promise<void> {
	const options = resolveRuntimeAssetCacheOptions(request.cache);
	await withStorage(options, undefined, async (cache, db) => {
		if (request.version === undefined) {
			// This reset also works if metadata itself is corrupt; never inspect another namespace.
			for (const key of await cache.keys()) await cache.delete(key);
			await transact(db, 'readwrite', (store) => store.clear());
			return;
		}
		for (const record of await records(db)) {
			record.references = record.references.filter(
				(reference) => reference.version !== request.version
			);
			if (!record.references.length) await removeRecord(cache, db, options, record);
			else await transact(db, 'readwrite', (store) => store.put(record));
		}
	});
}

export async function pruneRuntimeAssetCache(cache?: RuntimeAssetCacheOptions): Promise<void> {
	const options = resolveRuntimeAssetCacheOptions(cache);
	await withStorage(options, undefined, async (storage, db) => {
		const all = await records(db);
		const known = new Set(all.map((record) => bodyKey(options, record.sha256)));
		for (const key of await storage.keys()) if (!known.has(key.url)) await storage.delete(key);
		await makeRoom(storage, db, options, all, 0, 0);
	});
}

/** Explicit opt-in only: ordinary loads never ask the browser for persistent-storage permission. */
export async function requestRuntimeAssetCachePersistence(
	cache?: RuntimeAssetCacheOptions
): Promise<boolean> {
	if (!resolveRuntimeAssetCacheOptions(cache).enabled) return false;
	try {
		return (await globalThis.navigator?.storage?.persist?.()) ?? false;
	} catch {
		return false;
	}
}
