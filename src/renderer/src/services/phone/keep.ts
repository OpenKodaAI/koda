/**
 * The few things that a phone keeps between two visits (L24 §5.8): in IndexedDB, because only there
 * a `CryptoKey` can be stored that no script can read. Each place has a database of its own, so a
 * page of one room never opens what belongs to another.
 */
export interface Keep {
  get(name: string): Promise<unknown>;
  put(name: string, value: unknown): Promise<void>;
  remove(name: string): Promise<void>;
  /** Everything of this place. */
  clear(): Promise<void>;
}

const STORE = 'kept';

function settled<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('storage'));
  });
}

export function indexedDbKeep(name: string, factory: IDBFactory = indexedDB): Keep {
  async function run<T>(
    mode: IDBTransactionMode,
    work: (store: IDBObjectStore) => IDBRequest<T>,
  ): Promise<T> {
    const opening = factory.open(name, 1);
    opening.onupgradeneeded = () => opening.result.createObjectStore(STORE);
    const db = await settled(opening);
    try {
      const change = db.transaction(STORE, mode);
      const done = new Promise<void>((resolve, reject) => {
        change.oncomplete = () => resolve();
        change.onabort = () => reject(change.error ?? new Error('storage'));
      });
      const [result] = await Promise.all([settled(work(change.objectStore(STORE))), done]);
      return result;
    } finally {
      db.close();
    }
  }
  return {
    get: (key) => run<unknown>('readonly', (store) => store.get(key)),
    put: async (key, value) => void (await run('readwrite', (store) => store.put(value, key))),
    remove: async (key) => void (await run('readwrite', (store) => store.delete(key))),
    clear: async () => void (await settled(factory.deleteDatabase(name))),
  };
}
