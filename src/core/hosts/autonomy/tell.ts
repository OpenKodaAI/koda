import { createHash } from 'node:crypto';
import { canonicalJson, KodaError } from '../../kernel';
import { publishEvent } from '../../db';
import type { CoreSession, HostHello } from '../link/ports';
import type { HostRow } from '../registry';
import type { Boot } from './boot';
import { either, envelopeOf } from './envelope';
import type { Installs } from './installs';
import type { AutonomyDeps } from './ports';
import type { SentRows } from './sent';

/** What a host that runs on its own hears from this desktop, and in which order (L24b §5.28). */

const DAY = 86_400_000;

export function createTelling(
  deps: AutonomyDeps,
  { installs, sent, boot }: { installs: Installs; sent: SentRows; boot: Pick<Boot, 'settle'> },
) {
  const { db, clock, rows, vault } = deps;

  function messageOf(row: HostRow) {
    const agents = installs.agents(row.id);
    // The host takes the newer of two, so a clock that went back must not make this one the older.
    const at = Math.max(clock.now(), (sent.get(row.id)?.at ?? 0) + 1);
    const policy = deps.policy(row.id, agents, at);
    const envelope = envelopeOf(deps, { id: row.id, pct: row.autonomy_envelope_pct }, agents);
    const orphanAfterMs = row.autonomy_orphan_days === null ? null : row.autonomy_orphan_days * DAY;
    const { autonomy_webhook_base: baseUrl } = row;
    const input = {
      ...{ enabled: true, orphanAfterMs, envelope, policy },
      // Where the vendors reach the listener of the host. It has none of its own to ask (§5.33.6).
      ...(baseUrl === null ? {} : { webhookBind: { port: deps.webhookPort(), baseUrl } }),
    } as const;
    const known = canonicalJson({ ...input, policy: { ...policy, at: 0 } });
    const digest = createHash('sha256').update(known).digest('hex');
    return { at, digest, input };
  }

  /** The current policy, whole. `rotateKey` is only sent for a person who asked for it (R5000). */
  async function tell(
    session: CoreSession,
    options: { rotateKey?: boolean; onlyNew?: boolean } = {},
  ): Promise<void> {
    const { hostId, call, signal } = session;
    const row = rows.get(hostId);
    if (row.autonomy !== 'on') return;
    const { at, digest, input } = messageOf(row);
    if (options.onlyNew && sent.get(hostId)?.digest === digest) return;
    const { envelope } = input;
    // The answer can be lost, and then the host has these amounts or the ones before.
    db.write((tx) => {
      const before = sent.get(hostId);
      const held = either(before?.envelope, envelope);
      sent.set(tx, hostId, { ...before, at, digest: before?.digest ?? '', envelope: held });
    });
    const { vaultKey } = await call.hostlink.autonomy.set({
      ...input,
      ...(options.rotateKey ? { rotateKey: true } : {}),
    });
    db.write((tx) => sent.set(tx, hostId, { ...sent.get(hostId), at, digest, envelope }));
    if (options.rotateKey || vault.problem(hostId) !== 'key_file_insecure')
      await vault.repaired(hostId, signal);
    // A key that did not exist before opens nothing that was there.
    if (vaultKey !== 'present') db.write((tx) => vault.refill(tx, hostId));
    // The keys of its room are in that vault, so the first list before it could make none.
    if (vaultKey !== 'present') await deps.room?.send(session);
  }

  /** What an install needs there. The policy only goes when it is another one. */
  const first = (session: CoreSession) => async (): Promise<void> => {
    await tell(session, { onlyNew: true });
    await vault.settle(session);
  };

  /** The host holds no install any more, so it may forget the rest (§5.33.10). */
  async function end(session: CoreSession): Promise<void> {
    const { hostId, call } = session;
    if (rows.get(hostId).autonomy === 'on' || !sent.get(hostId)) return;
    if (installs.of(hostId).some(({ uninstallOwed }) => uninstallOwed)) return;
    try {
      const now = clock.now();
      await call.hostlink.autonomy.set({
        ...{ enabled: false, orphanAfterMs: null, envelope: { agentDay: {}, workspaceMonth: 0 } },
        policy: deps.policy(hostId, [], Math.max(now, (sent.get(hostId)?.at ?? 0) + 1)),
      });
    } catch (error) {
      // It knows an install that this side does not. The next reconcile finds it.
      if (error instanceof KodaError && error.code === 'host.installs_remain') return;
      throw error;
    }
    await vault.empty(session);
    // While that is still there, the host counts as one that may run by itself.
    if (!(await boot.settle(session))) return;
    db.write((tx) => {
      sent.set(tx, hostId, null);
      deps.feed.append(tx, [{ topic: 'hosts', entityId: hostId, op: 'upsert' }]);
    });
  }

  return {
    tell,
    end,
    /** §5.28 step 2. The devices come before the policy, so one that was revoked is out first. */
    async policy(session: CoreSession, hello: HostHello): Promise<void> {
      const { hostId } = session;
      db.write((tx) => {
        const gone = vault.heard(tx, hostId, hello.vault);
        if (gone && hello.vault === 'orphan_deleted')
          publishEvent(
            deps,
            tx,
            'host.vault_orphan_deleted',
            'system',
            { hostId: rows.get(hostId).id, at: new Date(clock.now()).toISOString() },
            { entityKind: 'host', entityId: hostId },
          );
        if (gone) deps.feed.append(tx, [{ topic: 'hosts', entityId: hostId, op: 'upsert' }]);
      });
      await deps.room?.send(session);
      await deps.installs.prepare(session);
      await tell(session);
    },
    /** §5.28 step 3: credentials, installs, and at the very end what is turned off. */
    async installs(session: CoreSession): Promise<void> {
      await deps.installs.reconcile(session, first(session));
      if (rows.get(session.hostId).autonomy === 'on') await boot.settle(session);
      await end(session);
    },
    /** What changed while the link was up, in the same order. */
    async news(session: CoreSession): Promise<void> {
      await deps.installs.deliver(session, first(session));
      if (rows.get(session.hostId).autonomy === 'on') await boot.settle(session);
      await end(session);
    },
  };
}
export type Telling = ReturnType<typeof createTelling>;
