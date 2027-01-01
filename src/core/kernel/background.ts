import type { Logger } from './logger';

/**
 * Runs work that nobody waits for: a step of a timer, a listener, what follows a promise. A throw
 * there would end the step after it, and a rejection without a listener ends the process, so both
 * go to the log (R5769). False when `work` threw at once.
 */
export function inBackground(
  logger: Pick<Logger, 'warn'> | undefined,
  what: string,
  work: () => unknown,
): boolean {
  const failed = (error: unknown) => logger?.warn('work in the background failed', { what, error });
  try {
    const result = work();
    if (result instanceof Promise) result.catch(failed);
    return true;
  } catch (error) {
    failed(error);
    return false;
  }
}
