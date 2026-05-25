/**
 * Async mutex for serializing read-modify-write operations on flat files.
 *
 * Why:
 * - Multiple API routes can fire concurrently (Next.js handles requests in parallel)
 * - Without serialization, two concurrent writes to the same user's settings.json
 *   would race: both read the old value, both write their update, last one wins
 * - Per-user keys mean different users never block each other
 * - Timeout prevents permanent deadlock if a holder crashes without releasing
 *
 * The chain-based approach (each waiter links to the previous promise) means
 * no busy-waiting and FIFO ordering is guaranteed.
 */

type Release = () => void;

const locks = new Map<string, Promise<void>>();

const DEFAULT_MUTEX_TIMEOUT = 30_000; // 30 seconds

export function acquireMutex(key: string, timeoutMs = DEFAULT_MUTEX_TIMEOUT): Promise<Release> {
  const prev = locks.get(key) ?? Promise.resolve();

  let released = false;
  let release!: Release;
  const next = new Promise<void>((resolve) => {
    release = () => {
      if (released) return; // Idempotent — prevent double-release from timeout race
      released = true;
      resolve();
      if (locks.get(key) === next) locks.delete(key);
    };
  });

  locks.set(key, next);

  let timer: ReturnType<typeof setTimeout>;
  return Promise.race([
    prev.then(() => {
      clearTimeout(timer);
      return release;
    }),
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        release(); // Release our slot so the chain isn't permanently blocked
        reject(new Error(`Mutex timeout after ${timeoutMs}ms for key "${key}"`));
      }, timeoutMs);
    }),
  ]);
}

/** Per-user mutex for a named resource (e.g., "settings", "entries"). */
export function getUserMutex(resource: string, userId: string): Promise<Release> {
  return acquireMutex(`${resource}:${userId}`);
}

/** Global mutex for shared resources (e.g., fragments). */
export function getGlobalMutex(resource: string): Promise<Release> {
  return acquireMutex(`global:${resource}`);
}
