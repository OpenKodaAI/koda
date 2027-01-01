import * as z from 'zod';
import type { RunBundleV1 } from '@koda/contracts/link/run-bundle';
import type { WriteTx } from '../../db';
import type { HostRuns } from '../../engine';
import type { HostRunsDeps } from './ports';

/** No provider has a longer window. A host that says more is wrong, or lies. */
const FARTHEST_MS = 8 * 86_400_000;
const Granted = z.object({
  runId: z.string(),
  sha256: z.string().nullable(),
  models: z.string().transform((text) => z.array(z.string()).parse(JSON.parse(text))),
});

/**
 * A model of this desktop that has nothing to give until a time, as a host found out (L04 §5.9).
 * The next run does not ask it before that. Only the account of the bundle is meant, and only for a
 * model that is in it, so a host cannot stop another one.
 */
export function createCooled(
  { db, clock, logger, limited }: Pick<HostRunsDeps, 'db' | 'clock' | 'logger' | 'limited'>,
  read: (runId: string, sha256: string) => Promise<RunBundleV1>,
) {
  const granted = db.conn.prepare(
    `select g.run_id as runId, g.bundle_sha256 as sha256, g.model_ids as models from host_runs h
       join host_runs g on g.run_id = h.grants_run_id where h.run_id = ?`,
  );
  let last: Promise<void> = Promise.resolve();

  function until(resetsAt: string | undefined): number | null {
    const at = resetsAt === undefined ? NaN : Date.parse(resetsAt);
    const now = clock.now();
    return at > now && at <= now + FARTHEST_MS ? at : null;
  }

  const fell: HostRuns['fell'] = (tx: WriteTx, runId, { from, to, reason, resetsAt }) => {
    const row = Granted.safeParse(granted.get(runId));
    if (!row.success) return false;
    const { runId: name, sha256, models } = row.data;
    const resetAt = until(resetsAt);
    const usageLimit = reason === 'usage_limit';
    if (sha256 && models.includes(from) && (resetAt !== null || usageLimit))
      tx.afterCommit(() => {
        last = last
          .then(async () => {
            const model = (await read(name, sha256)).models.find((one) => one.modelId === from);
            if (model)
              limited({ modelId: from, credentialRef: model.credentialRef, resetAt, usageLimit });
          })
          .catch((error: unknown) => {
            logger.warn('the limit that a host met is not known here', { runId, error });
          });
      });
    return models.includes(to);
  };

  return { fell, /** What is known of the limits is written down. */ settled: () => last };
}
