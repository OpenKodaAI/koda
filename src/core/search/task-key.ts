/** The key Koda gives a task (L17 §5.1), as a person types it. */
const TASK_KEY = /^koda-([1-9][0-9]*)$/i;

/** `KODA-41` for a query that is exactly one task key, else `undefined` (L25 §5.1 rule 2). */
export function exactTaskKey(text: string): string | undefined {
  const digits = TASK_KEY.exec(text)?.[1];
  return digits === undefined ? undefined : `KODA-${digits}`;
}
