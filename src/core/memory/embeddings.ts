import type { ContextCaller } from '@koda/contracts/rpc/context-service';
import type { EmbeddingStatus } from '@koda/contracts/entities/memory';
import type { WriteTx } from '../db';
import { asKodaError, KodaError } from '../kernel';
import type { EmbeddingDeps } from './runtime-ports';
import type { Embeddings } from './embedding-ports';
import {
  planBuild,
  consent,
  describe,
  drop,
  findSpace,
  localProfile,
  notify,
  removeRows,
  retire,
  spaces,
  vectorBytes,
  type Choice,
  type Space,
} from './spaces';
import { createChoices } from './quote';
import { retrieval } from './inference';
import { backfill } from './backfill';
import { vectorAvailable } from '../db';
import { corpora } from './vector-tables';
import { prepareChunks } from './chunk-cache';
import { downloads, ocrConsent } from './downloads';
import { progress, reuse } from './indexing';

function check(caller: ContextCaller) {
  if (caller.principal !== 'local-desktop') throw new KodaError('rpc.forbidden');
}
export function createEmbeddings(d: EmbeddingDeps): Embeddings {
  const { db, settings, meta } = d;
  const enabled = d.vectorEnabled !== false && vectorAvailable(db.conn);
  const stop = new AbortController();
  const assets = downloads(d, () => queue.wake());
  const usable = (s: Space) =>
    s.kind === 'provider' ||
    (s.modelRevision === localProfile.revision &&
      s.dimensions === localProfile.dimensions &&
      assets.ready('e5'));
  const locked = (s: Space) => !!s.providerId && d.providerLock?.held(s.providerId) === true;
  const choices = createChoices(d, stop.signal);
  const queue = backfill(d, (s) => usable(s) && !locked(s));
  let off: (() => void) | undefined;
  let offVault: (() => void) | undefined;
  function selected() {
    const s = enabled ? findSpace(db.conn, 'active') : undefined;
    return s && usable(s) ? s : undefined;
  }
  function active() {
    const s = selected();
    return s && !locked(s) ? s : undefined;
  }
  function chunksHeld() {
    const s = selected();
    return !!s && locked(s);
  }
  const download = (): EmbeddingStatus['download'] =>
    assets.allowed('e5')
      ? 'accepted'
      : meta.get('embedding.declined') === true
        ? 'declined'
        : 'not-asked';
  function status() {
    const a = active(),
      b = enabled ? findSpace(db.conn, 'building') : undefined;
    const building = b ? { ...describe(b, download()), progress: progress(db.conn, b.id) } : null;
    return {
      active: a ? describe(a, download()) : null,
      building,
      mode: a ? ('hybrid' as const) : ('text-only' as const),
      download: download(),
      ...(building?.paused ? { paused: building.paused } : {}),
      assets: assets.snapshot(),
    };
  }
  function changed(tx: WriteTx, acquire = false) {
    tx.afterCommit(() => {
      queue.switch();
      if (acquire) void assets.e5.run();
      else if (!spaces(db.conn).some((s) => s.state !== 'retired' && s.kind === 'local'))
        void assets.e5.stop();
    });
    return notify(d, tx);
  }
  function disconnect(providerId: string) {
    const all = spaces(db.conn).filter((s) => s.state !== 'retired');
    if (!all.some((s) => s.providerId === providerId)) return;
    choices.changed();
    db.write((tx) => {
      for (const s of all) {
        if (s.providerId !== providerId) continue;
        if (s.state === 'building') drop(d, tx, s);
        else retire(d, tx);
      }
      if (assets.allowed('e5') && !spaces(db.conn).some((s) => s.state !== 'retired'))
        planBuild(d, { kind: 'local' }, 'automatic')(tx);
      changed(tx);
    });
  }
  function restoreInvalidations() {
    for (const corpus of corpora) {
      const key = 'embedding.invalidated.' + corpus;
      const stale = meta.get(key);
      if (!Array.isArray(stale) || !stale.length) continue;
      db.write((tx) => {
        remove(
          tx,
          corpus,
          stale.filter((n): n is number => typeof n === 'number' && Number.isSafeInteger(n)),
        );
        meta.set(tx, key, []);
      });
    }
  }
  function revalidateProviders() {
    for (const s of spaces(db.conn)) {
      if (s.state === 'retired' || !s.providerId || locked(s)) continue;
      if (!d.provider.profile(s.providerId, s.model)) disconnect(s.providerId);
    }
  }
  async function restoreSelection() {
    if (meta.get('embedding.disabled') === true) {
      const b = findSpace(db.conn, 'building');
      if (b) db.write((tx) => drop(d, tx, b));
      return;
    }
    revalidateProviders();
    const desired = findSpace(db.conn, 'building') ?? findSpace(db.conn, 'active');
    if (desired && locked(desired)) return;
    if (desired?.providerId) {
      const { providerId, model } = desired;
      const choice = { kind: 'provider', providerId, model } as const;
      try {
        db.write(await choices.plan(choice, 'automatic'));
      } catch (error) {
        // The person chose another one while the passages were counted, or Koda is closing.
        if (!stop.signal.aborted && asKodaError(error).code !== 'rpc.cancelled') throw error;
      }
    } else if (assets.allowed('e5')) {
      db.write(planBuild(d, { kind: 'local' }, 'automatic'));
    }
  }
  async function unlocked() {
    if (stop.signal.aborted || !spaces(db.conn).some((s) => s.providerId && s.state !== 'retired'))
      return;
    await restoreSelection();
    if (stop.signal.aborted) return;
    db.write((tx) => notify(d, tx));
    queue.wake();
  }
  let resuming = Promise.resolve();
  function resume() {
    resuming = unlocked().catch((error: unknown) =>
      d.logger?.warn('embedding selection not restored', { code: asKodaError(error).code }),
    );
  }
  async function select(choice: Choice, confirmed: boolean) {
    if (!enabled) throw new KodaError('embedding.unavailable');
    if (choice.kind === 'local' && !assets.allowed('e5')) throw new KodaError('model.unavailable');
    const apply = await choices.plan(choice, confirmed ? 'confirmed' : 'ask');
    return db.write((tx) => {
      const s = apply(tx);
      meta.set(tx, 'embedding.disabled', false);
      return { value: describe(s, download()), changeSeq: changed(tx, choice.kind === 'local') };
    });
  }
  const remove: Embeddings['remove'] = (tx, corpus, seqs) => {
    if (!seqs.length) return;
    if (!enabled) {
      // A missing vec0 module cannot even DELETE. Persist invalidations alongside edits
      // so the restored extension never serves a stale row with the same primary key.
      if (!spaces(tx.conn).length) return;
      const key = 'embedding.invalidated.' + corpus;
      const stale = meta.get(key);
      meta.set(tx, key, [...new Set([...(Array.isArray(stale) ? stale : []), ...seqs])]);
      return;
    }
    for (const s of spaces(tx.conn)) removeRows(d, tx, s, corpus, seqs);
  };
  const combined = (signal?: AbortSignal) =>
    signal ? AbortSignal.any([stop.signal, signal]) : stop.signal;
  return {
    service: {
      embeddingStatus: () => status(),
      acceptModelDownload(_, caller) {
        check(caller);
        if (!enabled) throw new KodaError('embedding.unavailable');
        settings.set(consent, true, caller.principal);
        return select({ kind: 'local' }, false);
      },
      setEmbeddingModel(input, caller) {
        check(caller);
        if (input.kind !== 'none')
          return select(input, input.kind === 'provider' && input.confirmEstimate === true);
        choices.changed();
        return db.write((tx) => {
          meta.set(tx, 'embedding.disabled', true);
          if (!assets.allowed('e5')) meta.set(tx, 'embedding.declined', true);
          const b = findSpace(tx.conn, 'building');
          if (b && enabled) drop(d, tx, b);
          retire(d, tx);
          return { value: null, changeSeq: enabled ? changed(tx) : notify(d, tx) };
        });
      },
      resumeEmbedding({ expectedSpaceId }, caller) {
        check(caller);
        const building = findSpace(db.conn, 'building');
        const held = building && locked(building);
        return db.write((tx) => {
          const b = findSpace(tx.conn, 'building');
          if (!b?.reason || !enabled || (expectedSpaceId !== undefined && expectedSpaceId !== b.id))
            throw new KodaError('embedding.nothing_paused');
          if (held) throw new KodaError('vault.locked');
          tx.conn.prepare('UPDATE embedding_spaces SET paused_reason=NULL WHERE id=?').run(b.id);
          return { value: describe({ ...b, reason: null }, download()), changeSeq: changed(tx) };
        });
      },
    },
    acceptOcrDownload(_, caller) {
      check(caller);
      return db.write((tx) => {
        meta.set(tx, ocrConsent, true);
        tx.afterCommit(() => {
          void assets.ocr.run();
        });
        return { value: { ok: true as const }, changeSeq: notify(d, tx) };
      });
    },
    async ocr(image, signal) {
      if (!assets.ready('ocr')) throw new KodaError('knowledge.needs_reading');
      return d.local.ocr(image, combined(signal));
    },
    retrieve: retrieval(d, active, stop.signal),
    vectorBytes: (agentId) => vectorBytes(db.conn, agentId, enabled),
    chunksHeld,
    async prepareChunks(chunks, confirm, signal) {
      // Treating a temporarily locked selection as absent would bypass the estimate.
      if (chunksHeld()) throw new KodaError('vault.locked');
      return prepareChunks(d, active(), chunks, confirm, combined(signal));
    },
    changed(tx, corpus, seqs) {
      remove(tx, corpus, seqs);
      if (!enabled || !seqs.length) return;
      const a = selected();
      if (corpus === 'knowledge' && a) reuse(d, tx, a, seqs);
      tx.afterCommit(queue.wake);
    },
    remove,
    async start() {
      if (off || stop.signal.aborted) return;
      await Promise.all([assets.ocr.restore(), enabled ? assets.e5.restore() : undefined]);
      if (stop.signal.aborted) return;
      if (enabled) {
        restoreInvalidations();
        await restoreSelection();
        if (stop.signal.aborted) return;
        offVault = d.providerLock?.onUnlocked(() => db.whenIdle(resume));
        off = d.domainBus.on('provider.disconnected', (e) =>
          db.whenIdle(() => disconnect(e.providerId)),
        );
      }
      queue.start(enabled);
    },
    repair() {
      if (enabled) queue.again();
    },
    async idle() {
      await resuming;
      await queue.idle();
    },
    async close() {
      off?.();
      offVault?.();
      stop.abort();
      await Promise.all([queue.close(), assets.close(), d.local.close()]);
    },
  };
}
