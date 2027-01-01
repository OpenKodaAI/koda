const KEY = 'koda.seen-version';
const NUMBERS = /^(\d+)\.(\d+)\.(\d+)/;

/** Is `version` newer by its three numbers? A beta counts as the version that it leads to. */
function newer(version: string, than: string): boolean {
  const [a, b] = [NUMBERS.exec(version), NUMBERS.exec(than)];
  if (!a || !b) return false;
  for (const i of [1, 2, 3]) {
    const difference = Number(a[i]) - Number(b[i]);
    if (difference !== 0) return difference > 0;
  }
  return version !== than;
}

/**
 * Is this the first window of a newer version on this computer (L29 §9)? Asks once: the version is
 * remembered. A first start, and a person who went back, updated nothing.
 */
export function sawUpdate(version: string, storage: Storage = localStorage): boolean {
  try {
    const seen = storage.getItem(KEY);
    if (seen === version) return false;
    storage.setItem(KEY, version);
    return seen !== null && newer(version, seen);
  } catch {
    // A window without a storage would say it at every start.
    return false;
  }
}
