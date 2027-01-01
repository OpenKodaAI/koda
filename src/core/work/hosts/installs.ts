import type { HostRefusal } from '@koda/contracts/entities/automations';
import { KodaError } from '../../kernel';
import type { WriteTx } from '../../db';
import type { AutomationRow } from '../automations';
import { notInstallable, occupied, refusalOf } from './checks';
import { adopt, readIntake, seedOf } from './intake';
import type { Notes } from './notes';
import type { Desired, HostEnd, HostFacts, HostWorkDeps, Install } from './ports';
import type { AutomationIntakeV1 } from './schemas';
import type { Specs } from './spec';

/**
 * Giving an automation to a host and taking it back (L18 §5.13.3). Each step is one transaction
 * with the record of the seam, so a crash leaves it on exactly one side.
 */

/** Earlier stays that can still have an event in front of a consumer. */
const STAYS = 16;

export function createInstalls(deps: HostWorkDeps & { notes: Notes; specs: Specs }) {
  const { db, clock, seam, automations, notes, specs } = deps;
  const head = db.conn.prepare('select coalesce(max(seq), 0) from events').pluck();
  const away = (install: Install | undefined): install is Install =>
    install !== undefined && !install.desktopFires;

  function requireHost(hostId: string): HostFacts {
    const host = seam.host(hostId);
    if (!host?.autonomous) throw new KodaError('automation.host_not_autonomous');
    return host;
  }

  /** §5.13.4 item 1: what the row and its agent say, under a new `rev` when the host has to learn. */
  function desiredOf(row: AutomationRow, rev: number): Desired {
    const state = row.agent_id === null ? undefined : deps.agents.get(row.agent_id)?.state;
    if (row.enabled === 0) return { desired: 'paused', reason: row.paused_reason ?? 'user', rev };
    if (state === 'archived') return { desired: 'paused', reason: 'agent-archived', rev };
    if (state === 'paused') return { desired: 'paused', reason: 'agent-paused', rev };
    return { desired: 'installed', reason: null, rev };
  }

  const watched = (row: AutomationRow, seq?: number) =>
    row.trigger_kind === 'event' ? deps.intake.watchedBy(row.id, seq) : [];

  /** Writes only when something is new, so it can follow every change. */
  function follow(tx: WriteTx, id: string): void {
    const install = seam.installs.of(id);
    const row = automations.read(id);
    const note = notes.get(id);
    if (!install || install.desired === 'removed' || !row || !note) return;
    // Nobody can do its work on either side, so the host has nothing to keep (L10 §5.4).
    if (row.agent_id === null || !deps.agents.get(row.agent_id))
      return remove(tx, id, 'agent-deleted');
    const watches = row.enabled === 1 ? watched(row, note.leftAt) : note.watches;
    const digest = specs.digest(row, note.copyKnowledge, watches);
    const rev = digest === note.digest ? note.rev : note.rev + 1;
    if (rev !== note.rev) {
      notes.set(tx, id, { ...note, rev, digest, watches });
      tx.afterCommit(deps.receivers.sync);
    }
    const next = desiredOf(row, rev);
    const { desired, reason } = install;
    if (desired === next.desired && reason === next.reason && install.rev === rev) return;
    seam.installs.want(tx, id, next);
    // A pause is what the person sees at once, so the row says that it is owed.
    deps.feed.append(tx, [{ topic: 'automations', entityId: id, op: 'upsert' }]);
  }

  /** The record says that this computer fires it: everything that follows, in that transaction. */
  function comeBack(
    tx: WriteTx,
    id: string,
    intake: AutomationIntakeV1 | undefined,
    clockAhead: number,
    install = seam.installs.of(id),
  ): void {
    const row = automations.read(id);
    const note = notes.get(id);
    if (!row || !note) return notes.forget(tx, id);
    const now = clock.now();
    // Nothing came back: what a host may have fired is not fired again, and what none had is not lost.
    const fallback = intake || install?.revInstalled == null ? note.at : null;
    const known = readIntake(intake, { now, clockAhead, fallback });
    const backAt = note.backAt ?? (head.get() as number);
    adopt(deps, tx, row, known, note, backAt);
    notes.set(tx, id, { ...note, backAt });
    notes.dropSeed(tx, id);
    automations.arrive(tx, id, known.lastScheduledAt);
    tx.afterCommit(deps.receivers.sync);
  }

  /** Decides that the host must not have it any more. A record that never left goes at once. */
  function remove(
    tx: WriteTx,
    id: string,
    reason: 'user' | 'automation-deleted' | 'agent-deleted' | HostEnd,
  ): void {
    const install = seam.installs.of(id);
    if (!install || install.desired === 'removed') return;
    seam.installs.want(tx, id, { desired: 'removed', reason, rev: install.rev });
    if (reason === 'automation-deleted') return notes.forget(tx, id);
    automations.recall(tx, id, notes.get(id)?.target ?? null);
    if (!away(seam.installs.of(id))) comeBack(tx, id, undefined, 0);
  }

  return {
    /** The host is not to work alone any more, or is on its way out. It has to confirm it. */
    removeAll(tx: WriteTx, hostId: string, reason: HostEnd): void {
      for (const install of seam.installs.wanted())
        if (install.hostId === hostId) remove(tx, install.automationId, reason);
    },
    /** Nobody will confirm anything. This computer fires from the next hour on (L24b §4.8 rule 5). */
    lost(tx: WriteTx, hostId: string): void {
      for (const install of seam.installs.lost(tx, hostId)) {
        const { automationId: id } = install;
        if (install.desired !== 'removed')
          automations.recall(tx, id, notes.get(id)?.target ?? null);
        comeBack(tx, id, undefined, 0, install);
      }
    },
    away,
    requireHost,
    follow,
    comeBack,
    remove,
    /** Agents, their memory and their skills change without a change of the automation. */
    followAll(): void {
      const ids = seam.installs.wanted().map(({ automationId }) => automationId);
      if (ids.length > 0)
        db.write((tx) => {
          for (const id of ids) follow(tx, id);
        });
    },
    /** Asked before the person decides. A host that is away cannot say whether a folder is there. */
    async refusal(row: AutomationRow, hostId: string): Promise<HostRefusal | undefined> {
      const host = requireHost(hostId);
      const path = host.linked ? row.precheck_cwd : null;
      const asked = { ...row, precheck_cwd: path };
      return (await refusalOf(deps, asked, host)) ?? occupied(seam.installs.of(row.id), hostId);
    },
    async install(id: string, hostId: string, copyKnowledge: boolean): Promise<void> {
      const read = () => {
        const row = automations.read(id);
        if (!row) throw new KodaError('rpc.not_found');
        return row;
      };
      const reason = await refusalOf(deps, read(), requireHost(hostId));
      if (reason) throw notInstallable(reason);
      db.write((tx) => {
        // The host was asked in between.
        const current = read();
        if (current.enabled === 0) throw notInstallable('not_confirmed');
        const before = seam.installs.of(id);
        const taken = occupied(before, hostId);
        if (taken) throw notInstallable(taken);
        if (before && before.desired !== 'removed') return;
        const seed = seedOf(deps, current);
        const last = notes.get(id);
        const stayed = last?.backAt == null ? [] : [[last.leftAt, last.backAt] as [number, number]];
        const watches = watched(current);
        const digest = specs.digest(current, copyKnowledge, watches);
        const rev = Math.max(current.rev, (last?.rev ?? 0) + 1);
        notes.set(tx, id, {
          hostId,
          at: clock.now(),
          leftAt: head.get() as number,
          backAt: null,
          before: [...stayed, ...(last?.before ?? [])].slice(0, STAYS),
          rev,
          digest,
          copyKnowledge,
          watches,
          target: current.host_id,
        });
        notes.setSeed(tx, id, seed);
        seam.installs.create(tx, {
          automationId: id,
          hostId,
          rev,
          resumeAfter: current.last_scheduled_at,
        });
        automations.leave(tx, id, hostId);
        tx.afterCommit(deps.receivers.sync);
      });
    },
    /** The host that had it. */
    uninstall(id: string): string {
      if (!automations.read(id)) throw new KodaError('rpc.not_found');
      return db.write((tx) => {
        const install = seam.installs.of(id);
        if (!install || (install.desired === 'removed' && install.desktopFires))
          throw new KodaError('automation.not_installed');
        remove(tx, id, 'user');
        return install.hostId;
      });
    },
    /** "Take over now" (L24b `hosts.takeOverAutomation`), after the person accepted its risk. */
    takeOver(id: string): void {
      db.write((tx) => {
        const install = seam.installs.of(id);
        const note = notes.get(id);
        if (!away(install) || !note || !automations.read(id))
          throw new KodaError('automation.not_installed');
        const from = install.lastReconciledAt ?? note.at;
        seam.installs.takeOver(tx, id);
        automations.recall(tx, id, note.target);
        notes.set(tx, id, { ...note, backAt: head.get() as number });
        notes.dropSeed(tx, id);
        automations.restart(tx, id, Math.min(from, clock.now()));
        tx.afterCommit(deps.receivers.sync);
      });
    },
  };
}

export type Moves = ReturnType<typeof createInstalls>;
