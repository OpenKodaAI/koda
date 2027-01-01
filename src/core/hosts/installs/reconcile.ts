import { AutomationIntakeV1Schema } from '@koda/contracts/link/automations';
import { LINK_LIMITS } from '@koda/contracts/link/shared';
import { asKodaError, isKodaError, KodaError } from '../../kernel';
import type { CoreSession } from '../link/ports';
import type { Answers, Taken } from './answers';
import type { Contents } from './contents';
import type { InstallsDeps } from './ports';
import type { Renewals } from './renewals';
import { toReason, type InstallRow, type InstallRows } from './rows';

/**
 * All installs of a host in one call, both ways (L24b §4.8, §5.33.4, R78). What the desktop wants
 * and what the host did are compared by generation, so a call whose answer is lost is made again
 * and changes nothing the second time.
 */

/** Every round brings an answer that was missing, or it is the last one. A person can add some. */
const ROUNDS = 200;
/** What one call takes. */
const LISTED = 1_000;

/** What the rounds of one pass know. `lacks`: how many removed ones had no answer last time. */
interface Pass {
  tried: Set<string>;
  over: Set<string>;
  lacks: number;
  /** The generation of each that the last round asked about. */
  asked: Map<string, number>;
}

const ofLink = (error: unknown) =>
  !isKodaError(error) || error.code === 'host.offline' || error.code === 'rpc.timeout';

export function createReconcile(
  deps: Pick<InstallsDeps, 'db' | 'clock' | 'logger' | 'host' | 'work' | 'runs' | 'sync'>,
  {
    rows,
    contents,
    answers,
    renewals,
    prepare,
  }: {
    rows: InstallRows;
    contents: Contents;
    answers: Answers;
    renewals: Renewals;
    /** Their contents as they are now, and the credentials that those name. True for a new one. */
    prepare(hostId: string): Promise<boolean>;
  },
) {
  const { db, clock, logger } = deps;
  /** How far the clock of each host is before this one. */
  const ahead = new Map<string, number>();

  const desiredOf = (row: InstallRow, templateSha256: string, leaseUntil: number | null) => {
    const reason = toReason(row.desired_reason);
    return {
      ...{ installId: row.install_id, automationId: row.automation_id as `aut_${string}` },
      ...{ generation: row.generation, desired: row.desired, rev: row.rev_wanted },
      ...(reason === null ? {} : { reason }),
      ...{ templateSha256, resumeAfter: row.resume_after, leaseUntil },
    };
  };

  /** What is wrong with one of them stays with it, and the link goes on. */
  function failed({ install_id: id, host_id: hostId }: InstallRow, error: unknown): void {
    const { code } = asKodaError(error);
    logger.warn('an install of a host waits', { hostId, installId: id, code });
    db.write((tx) => {
      if (rows.get(id)) rows.patch(tx, id, { last_error: code });
    });
  }

  function take(
    session: CoreSession,
    asked: InstallRow,
    seen: Parameters<Answers['take']>[1],
  ): Taken {
    try {
      return answers.take(asked, seen, (row) => renewals.take(session, row));
    } catch (error) {
      failed(asked, error);
      return { again: false, over: false };
    }
  }

  /** True when the host has now what it asked for, or what it asked about is another install. */
  async function put(session: CoreSession, id: string): Promise<boolean> {
    const row = rows.get(id);
    if (!row || row.desired === 'removed') return false;
    try {
      const made = await contents.of(row);
      if (!made) return true;
      await deps.runs.push(session, made.files);
      const spec = deps.work().spec(row.automation_id);
      const intake =
        row.intake_json === null
          ? spec.intake
          : AutomationIntakeV1Schema.parse(JSON.parse(row.intake_json));
      const input = {
        ...{ installId: id, content: made.content, handoff: spec.handoff },
        // Only for one that never worked there.
        ...(row.rev_installed === null && intake ? { intake } : {}),
      };
      if (Buffer.byteLength(JSON.stringify(input)) > LINK_LIMITS.messageBytes)
        throw new KodaError('host.bundle_too_large');
      await session.call.hostlink.automations.putTemplate(input, { signal: session.signal });
      return true;
    } catch (error) {
      if (ofLink(error)) throw error;
      const { code } = asKodaError(error);
      if (code !== 'host.install_tombstoned' && code !== 'host.install_stale') {
        failed(row, error);
        return false;
      }
      const owed = code === 'host.install_stale';
      db.write((tx) => {
        const now = rows.get(id);
        if (!now || now.desired === 'removed') return;
        if (!renewals.take(session, now)) return void answers.waits(tx, now);
        answers.renew(tx, now, { resumeAfter: now.resume_after, owed });
      });
      return true;
    }
  }

  async function round(session: CoreSession, state: Pass): Promise<boolean> {
    const { hostId, call, signal } = session;
    const { tried, over } = state;
    const leaseMs = deps.host(hostId)?.leaseMs ?? null;
    const now = clock.now();
    // One that could not be made yet is nothing that the host could have.
    const asked = rows
      .ofHost(hostId)
      .filter(({ template_sha256: sha256 }) => sha256 !== null)
      .slice(0, LISTED);
    if (asked.some(({ install_sent_at: sentAt }) => sentAt === null))
      db.write((tx) => {
        for (const { install_id: id, install_sent_at: sentAt } of asked)
          if (sentAt === null) rows.patch(tx, id, { install_sent_at: now });
      });
    const leaseUntil = leaseMs === null ? null : now + leaseMs;
    const answer = await call.hostlink.automations.reconcile(
      { desired: asked.map((row) => desiredOf(row, row.template_sha256 ?? '', leaseUntil)), now },
      { signal },
    );
    ahead.set(hostId, answer.now - clock.now());
    state.asked = new Map(asked.map((row) => [row.install_id, row.generation]));
    const byId = new Map(asked.map((row) => [row.install_id, row]));
    const seenIds = new Set<string>(answer.observed.map(({ installId }) => installId));
    // One answer for each install that was asked about, and for nothing else.
    if (seenIds.size !== answer.observed.length || seenIds.size !== byId.size)
      throw new KodaError('rpc.invalid_input', { detail: 'installs' });
    let again = false;
    let lacks = 0;
    for (const seen of answer.observed) {
      const row = byId.get(seen.installId);
      if (!row) throw new KodaError('rpc.invalid_input', { detail: 'installs' });
      const taken = take(session, row, seen);
      again ||= taken.again;
      if (taken.lacks) lacks += 1;
      if (taken.over) over.add(row.install_id);
    }
    // An answer has room for some of them. One that brought none brings none the next time either.
    again ||= lacks > 0 && lacks < state.lacks;
    state.lacks = lacks || Infinity;
    db.write((tx) => deps.sync.set(tx, hostId, { reconciled_at: clock.now() }));
    for (const id of answer.needsTemplate) {
      // A host that asks for the same version again and again does not get it for ever.
      const key = `${id}:${rows.get(id)?.template_sha256 ?? ''}`;
      const row = byId.get(id);
      if (!row || tried.has(key) || renewals.isHeld(session, row)) continue;
      tried.add(key);
      again = (await put(session, id)) || again;
    }
    return again;
  }

  return {
    ahead: (hostId: string) => ahead.get(hostId) ?? 0,
    /**
     * The removed installs of which nothing runs there any more. `first`: what the host has to know
     * before it gets an install, which is its agent and its credentials. An order can come at any
     * moment, so that is said again when there is another content (R5136).
     */
    async run(
      session: CoreSession,
      first: () => Promise<void>,
    ): Promise<{ over: string[]; atLimit: boolean; asked: ReadonlyMap<string, number> }> {
      const state: Pass = { tried: new Set(), over: new Set(), lacks: Infinity, asked: new Map() };
      let atLimit = true;
      try {
        for (let at = 0; at < ROUNDS; at += 1) {
          if ((await prepare(session.hostId)) || at === 0) await first();
          if (await round(session, state)) continue;
          atLimit = false;
          break;
        }
        return { over: [...state.over], atLimit, asked: state.asked };
      } finally {
        contents.release();
      }
    },
  };
}
export type Reconcile = ReturnType<typeof createReconcile>;
