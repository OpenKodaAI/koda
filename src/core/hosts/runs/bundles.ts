import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { HistorySeedV1Schema } from '@koda/contracts/link/history';
import {
  blobsOfBundle,
  RunBundleV1Schema,
  type RunBundleV1,
} from '@koda/contracts/link/run-bundle';
import { LINK_LIMITS } from '@koda/contracts/link/shared';
import { canonicalJson, KodaError } from '../../kernel';
import { createKeyedMutex } from '../../storage';
import { bundleOwner } from './outbox';
import type { HostRunsDeps } from './ports';
import { hostRun, mirrorRow, patchHostRun, startsWith, type HostRunRow } from './rows';

/**
 * The bundle of each run (L24b §4.6 rule 1). It is made once and kept as a file with its digest for
 * a name, so what is sent again after a lost answer, or after a restart of this Core, are the same
 * bytes. It holds no secret.
 */

const sha256Of = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');

export function createBundles(
  { db, blobs, bundles, files: shown }: Pick<HostRunsDeps, 'db' | 'blobs' | 'bundles' | 'files'>,
  /** What a run before found out about the models is known. */
  settled: () => Promise<void>,
) {
  const here = (id: string) => blobs.info(id)?.status === 'ok';

  /**
   * The files that go to the host before the run. One that only the history names may be gone from
   * this computer: the host then shows it as missing, as this desktop does. A file that a message
   * of a host only names is not sent, though its bytes may be here: they never came from there, so
   * they are of somebody else (R5319).
   */
  async function filesOf(bundle: RunBundleV1): Promise<string[]> {
    const { run, session } = bundle;
    const kept = keptFiles(run.id);
    if (kept.length) return kept;
    const own = new Set(shown.carried(run.id));
    const asked = new Set<string>(run.input.attachments.map(({ blobId }) => blobId));
    const ids = new Set(blobsOfBundle(bundle).filter((id) => !asked.has(id) || own.has(id)));
    if (session.seed !== 'none') {
      const text = await readFile(blobs.pathOf(session.seed.historyBlobId), 'utf8');
      for (const { id, files } of HistorySeedV1Schema.parse(JSON.parse(text)).messages)
        for (const { blobId } of files ?? []) if (shown.shows(id, blobId)) ids.add(blobId);
    }
    return [...ids];
  }
  /** What it was made with stays with it, whatever becomes of the messages and the skills. */
  const keptFiles = (runId: string) =>
    db.conn
      .prepare(
        "select distinct blob_id from blob_refs where owner_kind = 'host_run' and owner_id glob ?",
      )
      .pluck()
      .all(`${bundleOwner(runId)}:file-*`) as string[];

  async function stored(runId: string, sha256: string): Promise<RunBundleV1> {
    const id = `blb_${sha256}`;
    if (!here(id)) throw new KodaError('blob.not_found', { params: { id } });
    const bytes = await readFile(blobs.pathOf(id));
    if (sha256Of(bytes) !== sha256)
      throw new KodaError('host.bundle_mismatch', { params: { runId } });
    return RunBundleV1Schema.parse(JSON.parse(bytes.toString('utf8')));
  }

  /**
   * One after the other. What is left of a budget goes into a bundle and is taken from that budget
   * when the bundle is stored, so two runs never get the same money.
   */
  const turns = createKeyedMutex();
  async function made(row: HostRunRow): Promise<RunBundleV1> {
    const { run_id: runId, host_id: hostId, session_id: sessionId, input_json: input } = row;
    const mirror = mirrorRow(db, sessionId);
    if (!input || !mirror) throw new KodaError('run.not_found', { params: { id: runId } });
    await settled();
    let kept = 0;
    const keep = async (bytes: Uint8Array) => {
      kept += 1;
      const owner = { kind: 'host_run' as const, id: `${bundleOwner(runId)}:${kept}` };
      return (await blobs.put(bytes, owner)).id;
    };
    const bundle = RunBundleV1Schema.parse(
      await bundles.build(
        { runId, hostId, sessionId, hostSessionId: mirror.mirror_of, input },
        keep,
      ),
    );
    const files = await filesOf(bundle);
    const bytes = Buffer.from(canonicalJson(bundle), 'utf8');
    if (bytes.byteLength > LINK_LIMITS.bundleBytes) throw new KodaError('host.bundle_too_large');
    const sha256 = sha256Of(bytes);
    const { budget, models, home } = bundle;
    await blobs.put(
      bytes,
      { kind: 'host_run', id: bundleOwner(runId) },
      {
        ...{ mime: 'application/json', expectedId: `blb_${sha256}` },
        bind(tx) {
          // The person may have stopped it while its bundle was made.
          if (hostRun(tx, runId)?.state !== 'outbox') throw new KodaError('rpc.cancelled');
          // A skill or a message may go while its run waits for the host.
          for (const [i, id] of files.entries())
            blobs.addRef(tx, id, { kind: 'host_run', id: `${bundleOwner(runId)}:file-${i}` });
          startsWith(tx, runId, bundle.models[0]?.modelId);
          patchHostRun(tx, runId, {
            bundle_sha256: sha256,
            model_ids: JSON.stringify([...new Set(models.map(({ modelId }) => modelId))]),
            home_grants: JSON.stringify(home),
            run_cap_micro_usd: budget.runCapMicroUsd,
            period_cap_micro_usd: budget.periodCapMicroUsd,
            cap_basis: budget.basis === 'billable' ? 'billed' : 'equivalent',
          });
        },
      },
    );
    return bundle;
  }

  return {
    /** The bundle that this run goes with, made at the first call. */
    of: (row: HostRunRow): Promise<RunBundleV1> =>
      row.bundle_sha256
        ? stored(row.run_id, row.bundle_sha256)
        : turns.run('caps', () => made(row)),
    filesOf,
    stored,
  };
}
export type Bundles = ReturnType<typeof createBundles>;
