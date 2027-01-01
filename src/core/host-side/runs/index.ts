import type { WriteTx } from '../../db';
import { createLinkState, type HostlinkServices } from '../link';
import { createLinkApprovals } from './approvals';
import { createLinkBlobs } from './blobs';
import { createGivenCaps } from './budget';
import { createControl } from './control';
import { createHeaders } from './headers';
import type { HostRunsDeps } from './ports';
import { createLinkQuestions } from './questions';
import { createLinkRetention } from './retention';
import { createReplies } from './rows';
import { createSessions } from './sessions';
import { createStart } from './start';
import { createWatch } from './watch';

export { chainRows, createReplies } from './rows';
export { createGivenCaps } from './budget';
export type { HostRunsDeps, RunSnapshot } from './ports';

/**
 * The runs of a desktop on this host (L24b §5.15, §5.16, §5.24). The desktop decides and names
 * things; this Core runs them with its own engine and keeps the log that the desktop copies.
 */
export function createHostRunServices(deps: HostRunsDeps) {
  const { db } = deps;
  const now = () => deps.clock.now();
  const replies = createReplies(deps.db, now);
  const headers = createHeaders(deps.db, now);
  const approvals = createLinkApprovals(deps, replies);
  const questions = createLinkQuestions(deps);
  const watch = createWatch(deps, { runsHead: headers.head, approvals: approvals.list });
  const blobs = createLinkBlobs(deps);
  const sessions = createSessions(deps, replies);
  const control = createControl(deps, replies);
  const caps = createGivenCaps(db);

  const retention = createLinkRetention({ ...deps, state: createLinkState(db) });

  const services: HostlinkServices = {
    runs: {
      after: headers.after,
      start: createStart(deps),
      credentials: control.credentials,
      control: control.control,
      budget({ runId, periodCapMicroUsd }) {
        if (db.write((tx) => caps.replace(tx, runId, periodCapMicroUsd))) deps.budgetRaised(runId);
        return { ok: true as const };
      },
    },
    sessions: {
      watch: (_input, { signal }) => watch.watch(signal ?? new AbortController().signal),
      events: sessions.events,
      ack: sessions.ack,
      close: sessions.close,
      checkpoint: sessions.checkpoint,
      rewind: sessions.rewind,
    },
    usage: {
      after: ({ cursor, limit }) => Promise.resolve(deps.usage.after(cursor, limit)),
    },
    approvals: {
      answer: approvals.answer,
      retry: approvals.retry,
      continueWithout: approvals.continueWithout,
    },
    inputs: { answer: questions.answer },
    messages: { delete: sessions.deleteMessage, react: sessions.react },
    queue: { continue: sessions.continueQueue },
    blobs: { have: blobs.have, put: blobs.put, read: blobs.read },
  };
  return {
    services,
    /** In the transaction that writes a run of this Core. */
    onQueued: (tx: WriteTx, runId: string) => headers.write(tx, runId),
    /** After the commit of a row of the ledger. */
    onSpent: () => watch.moved(),
    /** After the commit of a run of an installed automation, also of one that started nothing. */
    onAutomationRun: () => watch.moved(),
    /** The kill switch was engaged or released here. */
    onKillSwitch: () => watch.moved(),
    /** After the commit of anything that happened to an approval. */
    onApproval: (approvalId: string) => watch.asked(approvalId),
    /** After the commit of an event. */
    onLogged: (sessionId: string) => watch.moved(sessionId),
    onFinished(runId: string) {
      deps.credentials.drop(runId);
    },
    stop() {
      retention.stop();
      blobs.stop();
    },
  };
}
export type HostRunServices = ReturnType<typeof createHostRunServices>;
