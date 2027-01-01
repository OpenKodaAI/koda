import { KodaError } from '../../kernel';

/** At most ten calls of one run at the desktop. The next one waits here (L24b §5.19). */
const AT_ONCE = 10;

export function createSlots() {
  const runs = new Map<string, { busy: number; next: (() => void)[] }>();

  return async function slot<T>(
    runId: string,
    signal: AbortSignal,
    work: () => Promise<T>,
  ): Promise<T> {
    const run = runs.get(runId) ?? { busy: 0, next: [] };
    runs.set(runId, run);
    if (run.busy >= AT_ONCE)
      // Whoever leaves gives its place away, so nobody can take it in between.
      await new Promise<void>((resolve, reject) => {
        const go = () => {
          signal.removeEventListener('abort', leave);
          resolve();
        };
        const leave = () => {
          run.next = run.next.filter((one) => one !== go);
          reject(new KodaError('context.cancelled'));
        };
        run.next.push(go);
        signal.addEventListener('abort', leave, { once: true });
      });
    else run.busy += 1;
    try {
      return await work();
    } finally {
      const next = run.next.shift();
      if (next) next();
      else if (--run.busy === 0) runs.delete(runId);
    }
  };
}
