import type { Keep } from './keep';

/** Tests only: jsdom has no IndexedDB. The e2e of the phone uses the real one. */
export function memoryKeep(): Keep & { all: Map<string, unknown> } {
  const all = new Map<string, unknown>();
  return {
    all,
    get: (name) => Promise.resolve(all.get(name)),
    put: (name, value) => Promise.resolve(void all.set(name, value)),
    remove: (name) => Promise.resolve(void all.delete(name)),
    clear: () => Promise.resolve(all.clear()),
  };
}
