import type { CoreSession, ReconnectStep } from '../link/ports';
import type { Delivery } from './delivery';
import type { Dispatch } from './dispatch';
import type { Feed } from './feed';
import type { Follow } from './follow';
import type { LogJobs } from './jobs';
import type { HostKillSwitch } from './kill-switch';
import { isTransport } from './link';
import type { LocalModelWays } from './local-models';
import type { PeriodCaps } from './period-caps';
import type { HostRunsDeps } from './ports';
import type { Rewinds } from './rewinds';

interface Parts extends Pick<HostRunsDeps, 'db' | 'cores' | 'logger'> {
  kill: HostKillSwitch;
  delivery: Delivery;
  feed: Feed;
  follow: Follow;
  rewinds: Rewinds;
  jobs: LogJobs;
  local: LocalModelWays;
  dispatch: Dispatch;
  caps: PeriodCaps;
  stopped(): boolean;
  /** Every step is done. What is new goes to the host at once from now on. */
  open(session: CoreSession): void;
}

/** The reconnect order of L24b §5.28, as far as it is about runs and their logs. */
export function reconnectSteps(parts: Parts): ReconnectStep[] {
  const { db, cores, logger, kill, delivery, feed, follow, rewinds, jobs, local, dispatch, caps } =
    parts;
  return [
    { number: 2, name: 'the kill switch', run: kill.reconnect },
    { number: 2, name: 'owed stops', run: (session) => delivery.stops(session) },
    {
      number: 4,
      name: 'the runs of the host',
      async run(session) {
        db.write((tx) => jobs.running(tx, session.hostId));
        await feed.read(session);
      },
    },
    {
      number: 5,
      name: 'the logs of its sessions',
      async run(session) {
        await follow.start(session, (error) => {
          // Without this stream nothing of the host arrives any more, so the link starts again.
          if (!session.signal.aborted) session.drop();
          if (!parts.stopped() && !isTransport(error))
            logger.warn('the log of a host is not followed', { hostId: session.hostId, error });
        });
        db.write((tx) => jobs.done(tx, session.hostId));
      },
    },
    { number: 5, name: 'rewinds without an answer', run: (session) => rewinds.settle(session) },
    {
      number: 7,
      name: 'starts without an answer',
      async run(session) {
        // What works there already lost its way to the models of this computer with the link.
        await local.settle(session);
        await dispatch.resend(session);
      },
    },
    { number: 8, name: 'credentials', run: (session) => delivery.allCredentials(session) },
    { number: 8, name: 'budgets', run: (session) => caps.send(session, { always: true }) },
    { number: 9, name: 'answers', run: (session) => delivery.answers(session) },
    { number: 9, name: 'deleted messages', run: (session) => delivery.deletions(session) },
    { number: 10, name: 'closed sessions', run: (session) => delivery.closes(session) },
    {
      number: 11,
      name: 'waiting messages',
      run({ hostId }) {
        const session = cores.current(hostId);
        if (session) parts.open(session);
        return Promise.resolve();
      },
    },
  ];
}
