import { chmodSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ERROR_CATALOGUE } from '@koda/contracts/errors';
import { buildCrashEnvelope, type CrashReport } from '@koda/contracts/security/crash-envelope';
import { KodaError, type Clock, type IdGenerator, type Logger } from '../kernel';

/** L29 §2. Main keeps the same number. */
const OUTBOX_MAX_FILES = 50;

export interface CrashFacts {
  clock: Clock;
  ids: IdGenerator;
  logger: Logger;
  /** `diagnostics.crashUpload.enabled`, from the memory of the Core. */
  enabled(): boolean;
  /** `userData/crash/outbox`. Undefined: no desktop sends from there (a Core on a server). */
  outbox: string | undefined;
  /** The folder of the app, whose modules are Koda's own. */
  root: string;
  build: CrashReport['build'];
  system: CrashReport['system'];
  safeMode: boolean;
}

/**
 * The report of an error that ends the Core (L29 §5.9.2). It is written at once and with calls that
 * wait, because the process is over after it. Main sends it.
 */
export function createCrashReporter(facts: CrashFacts) {
  const { clock, ids, logger } = facts;
  const started = clock.monotonic();
  const envelope = (error: unknown, id = ids.ulid()) =>
    buildCrashEnvelope(
      {
        ...{ id, at: clock.now(), process: 'core', uptimeMs: clock.monotonic() - started },
        ...{ safeMode: facts.safeMode, build: facts.build, system: facts.system },
        fact: { kind: 'error', error, root: facts.root },
      },
      ERROR_CATALOGUE,
    );

  function store(text: string, id: string, outbox: string): void {
    mkdirSync(outbox, { recursive: true, mode: 0o700 });
    chmodSync(outbox, 0o700);
    const waiting = readdirSync(outbox).filter((name) => name.endsWith('.json'));
    if (waiting.length >= OUTBOX_MAX_FILES) return;
    const file = join(outbox, `${id}.json`);
    const part = `${file}.tmp`;
    try {
      writeFileSync(part, text, { flag: 'wx', mode: 0o600 });
      renameSync(part, file);
    } catch (error) {
      rmSync(part, { force: true });
      throw error;
    }
  }

  return {
    /** Never throws: the first error is the one to tell. */
    crashed(error: unknown): void {
      const id = ids.ulid();
      try {
        const text = envelope(error, id);
        // What may leave the computer is also all that the log gets: a message can hold anything.
        const event = JSON.parse(text.split('\n')[2] ?? '') as { exception: { values: unknown[] } };
        logger.error('core.uncaught', { report: JSON.stringify(event.exception.values[0]) });
        if (facts.outbox !== undefined && facts.enabled()) store(text, id, facts.outbox);
      } catch {
        logger.error('core.uncaught', { report: 'none' });
      }
    },
    /** What a report looks like, made by the same builder from an error that did not happen. */
    preview: (): string => envelope(new KodaError('core.internal')),
  };
}
export type CrashReporter = ReturnType<typeof createCrashReporter>;
