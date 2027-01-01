/**
 * What one person changed in a form that was opened on a stored thing. Another window can save the
 * same thing in the meantime, so a save sends the changes and not the whole form (R5448).
 */
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** The fields of `now` that are not as they were in `opened`. */
export function changedFields<T extends object>(opened: T, now: T): Partial<T> {
  const fields = (Object.keys(now) as (keyof T)[]).filter((key) => !same(opened[key], now[key]));
  return Object.fromEntries(fields.map((key) => [key, now[key]])) as Partial<T>;
}

/** A list that a command takes as a whole: what was added and taken out here, over `newest`. */
export function changedList<T extends string>(
  opened: readonly T[],
  now: readonly T[],
  newest: readonly T[],
): T[] {
  const kept = newest.filter((item) => now.includes(item) || !opened.includes(item));
  return [...kept, ...now.filter((item) => !opened.includes(item) && !kept.includes(item))];
}
