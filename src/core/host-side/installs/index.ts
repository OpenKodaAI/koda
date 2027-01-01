import * as z from 'zod';
import type { InstallContentV1 } from '@koda/contracts/link/automations';
import type { WriteTx } from '../../db';
import { asKodaError, KodaError } from '../../kernel';
import { createApply, receiversOf, type Applied } from './apply';
import { createContents } from './content';
import type { Desired, HostInstallsDeps, InstallServices, Observed } from './ports';
import { createInstallRows } from './rows';
import { createInstallRuns } from './runs';

export type { HostInstallsDeps, InstallServices, InstallTargets } from './ports';

/** One message of the link takes 4 MiB. What is left out is asked for again. */
const ANSWER_BYTES = 3_000_000;
const ORDER = { removed: 0, paused: 1, installed: 2 } as const;
const Cursor = z.coerce.number().int().min(0).catch(0);

/** The automations that a desktop installed on this host (L24b §4.8, §5.33.4). */
export function createHostInstalls(deps: HostInstallsDeps) {
  const { db, clock, autonomy, targets } = deps;
  const rows = createInstallRows(db);
  const contents = createContents(deps);
  const apply = createApply(deps, rows);
  const runs = createInstallRuns(deps);
  /** Contents never change under their name, so what was read once is known. */
  const known = new Map<string, Pick<InstallContentV1, 'trigger'> & { refs: string[] }>();
  let work: Promise<unknown> = Promise.resolve();

  /** One order after the other. A desktop that asks again may still have one under way. */
  const inTurn = <T>(task: () => Promise<T>): Promise<T> => {
    const next = work.then(task, task);
    work = next.catch(() => undefined);
    return next;
  };
  const live = () => rows.installs().filter(({ desired }) => desired !== 'removed');

  async function read(sha256: string): Promise<InstallContentV1 | undefined> {
    const content = await contents.read(sha256);
    if (content) known.set(sha256, { trigger: content.trigger, refs: standing(content) });
    return content;
  }

  /** The content for an order that is new here, when this host has it. */
  function contentOf(want: Desired): Promise<InstallContentV1 | undefined> {
    const at = rows.install(want.installId);
    const put = rows.put(want.installId);
    const same = at?.template_sha256 === want.templateSha256 && at.rev === want.rev;
    const here = put?.sha256 === want.templateSha256 && put.rev === want.rev;
    return want.desired === 'removed' || same || !here
      ? Promise.resolve(undefined)
      : read(want.templateSha256);
  }

  async function one(want: Desired, ahead: number): Promise<Applied> {
    try {
      const content = await contentOf(want);
      return db.write((tx) => {
        const result = apply.one(tx, want, content, ahead);
        const at = rows.install(want.installId);
        const versions = [at?.template_sha256, rows.put(want.installId)?.sha256];
        if (at) contents.keepOnly(tx, want.installId, versions.filter(isText));
        return result;
      });
    } catch (error) {
      const { code } = asKodaError(error);
      deps.logger.warn('an install could not be applied', { installId: want.installId, code });
      return {
        observed: { ...apply.report(want.installId, ahead), error: code },
        needsTemplate: false,
      };
    }
  }

  /** What the desktop does not list is nothing that it knows of, so it cannot stop it either (R5122). */
  function settle(listed: ReadonlySet<string>): void {
    db.write((tx) => {
      for (const { install_id: id, generation } of live())
        if (!listed.has(id)) apply.remove(tx, id, generation);
      rows.listed(tx, listed, clock.now());
      clear(tx);
    });
  }

  /** Installs that are over and that the desktop has everything of. */
  function clear(tx: WriteTx): void {
    const { automations } = targets();
    const running = new Set(live().map(({ automation_id: id }) => id));
    for (const { install_id: id, automation_id: automationId } of rows.over()) {
      if (rows.isOpen(automationId) || runs.unseen(automationId) > 0) continue;
      contents.keepOnly(tx, id, []);
      rows.forget(tx, id);
      if (!running.has(automationId)) automations.drop(tx, automationId);
    }
  }

  async function follow(): Promise<void> {
    const wanted = live().flatMap(({ template_sha256: sha256 }) => (sha256 ? [sha256] : []));
    for (const sha256 of wanted) if (!known.has(sha256)) await read(sha256);
    for (const sha256 of known.keys()) if (!wanted.includes(sha256)) known.delete(sha256);
    const receivers = new Map(
      [...known.values()].flatMap((content) =>
        receiversOf(content).map((receiver) => [receiver.token, receiver] as const),
      ),
    );
    db.write((tx) => targets().intake.receivers(tx, [...receivers.values()]));
  }

  const services: InstallServices = {
    reconcile: ({ desired, now: theirs }) =>
      inTurn(async () => {
        const ahead = theirs - clock.now();
        autonomy.returned();
        const applied = new Map<string, Applied>();
        for (const want of [...desired].sort((a, b) => ORDER[a.desired] - ORDER[b.desired]))
          applied.set(want.installId, await one(want, ahead));
        settle(new Set(desired.map(({ installId }) => installId)));
        await follow();
        autonomy.reconciled();
        const results = desired.flatMap(({ installId }) => applied.get(installId) ?? []);
        return {
          observed: fitting(results.map(({ observed }) => observed)),
          needsTemplate: results.flatMap(({ observed, needsTemplate }) =>
            needsTemplate ? [observed.installId] : [],
          ),
          now: clock.now(),
        };
      }),

    putTemplate: ({ installId, content, handoff, intake }) =>
      inTurn(async () => {
        const { spec } = content;
        if (rows.tombstone(installId)) throw new KodaError('host.install_tombstoned');
        const at = rows.install(installId);
        if (at && (at.rev > spec.rev || at.automation_id !== spec.automationId))
          throw new KodaError('host.install_stale');
        await contents.put(installId, content, (tx, sha256) =>
          rows.keepPut(tx, installId, {
            ...{ rev: spec.rev, sha256, handoff, at: clock.now() },
            // One that works here already has its own past.
            intake: at ? undefined : intake,
          }),
        );
        return { ok: true as const };
      }),

    async runNow({ installId, controlId, kind }) {
      const before = deps.replies.of(controlId);
      if (before !== undefined) return { ok: true, arnId: before as `arn_${string}` };
      const install = rows.install(installId);
      if (!install || install.desired === 'removed')
        throw new KodaError('automation.not_installed');
      const cause = kind === 'test' ? 'test' : 'manual';
      const id = await targets().byHand(install.automation_id, cause, (tx, runId) =>
        deps.replies.keep(tx, controlId, runId),
      );
      return { ok: true, arnId: id as `arn_${string}` };
    },

    runsAfter({ cursor, limit }) {
      const at = Cursor.parse(cursor ?? 0);
      db.write((tx) => {
        for (const { automation_id: id } of rows.installs()) runs.number(tx, id);
        runs.acknowledge(tx, at);
        clear(tx);
      });
      return runs.after(at, limit);
    },
  };

  return {
    services,
    contentOf: contents.read,
    /** For `Elsewhere` of the automations. */
    changed: runs.number,
    unseen: runs.unseen,
    handedOver(automationId: string) {
      const install = live().find(({ automation_id: id }) => id === automationId);
      return install && rows.put(install.install_id)?.handoff;
    },
    /** What the listener and the poller of each install read, for as long as it is here. */
    standing: () =>
      live().flatMap(
        ({ install_id: installId, automation_id: automationId, template_sha256: sha }) => {
          const refs = known.get(sha ?? '')?.refs ?? [];
          return refs.length ? [{ installId, automationId, refs }] : [];
        },
      ),
    start: () => inTurn(follow),
  };
}
export type HostInstalls = ReturnType<typeof createHostInstalls>;

const isText = (value: string | null | undefined): value is string => typeof value === 'string';

function standing({ spec, trigger }: InstallContentV1): string[] {
  const { account, api, receivers } = trigger;
  return [
    ...new Set([
      ...(account?.credentials ?? []).map(({ ref }) => ref),
      ...(api ? [api.ref] : []),
      ...receivers.flatMap(({ secretRef }) => secretRef ?? []),
      ...(spec.webhook?.secretRef ? [spec.webhook.secretRef] : []),
    ]),
  ];
}

/** The state of all of them, and what they handled until the message is full. The first one always. */
function fitting(observed: Observed[]): Observed[] {
  let used = 0;
  return observed.map(({ intake, ...rest }) => {
    const size = intake ? Buffer.byteLength(JSON.stringify(intake)) : 0;
    if (!intake || (used > 0 && used + size > ANSWER_BYTES)) return rest;
    used += size;
    return { ...rest, intake };
  });
}
