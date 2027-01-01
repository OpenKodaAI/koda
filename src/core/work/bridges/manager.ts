import type { BridgeState } from '@koda/contracts/entities/chat-bridge';
import { asKodaError } from '../../kernel';
import type { Inbound } from './inbound';
import { noticeText, type NoticeKey, type NoticeLocale } from './notices';
import type { Outbound } from './outbound';
import { readCursor } from './places';
import type {
  BridgeAccount,
  BridgesDeps,
  BridgeVendor,
  ChatMessage,
  Transport,
  TransportHost,
} from './ports';

/** One transport for each connected account with an agent, and none for any other. */

const CHATS = 50;

interface Running {
  transport: Transport;
  revision: string;
  stop: AbortController;
  done: Promise<void>;
  state: BridgeState;
  readsGroups: boolean | null;
}

interface ManagerDeps extends Pick<
  BridgesDeps,
  'db' | 'clock' | 'logger' | 'feed' | 'accounts' | 'api' | 'sockets' | 'webhook' | 'random'
> {
  transports: Record<BridgeVendor, (host: TransportHost) => Transport>;
  checkAccount(accountId: string): void;
  locale(): NoticeLocale;
}

/** WhatsApp only needs its token to send. The others are online or cannot send either. */
const SENDS: Record<BridgeVendor, readonly BridgeState[]> = {
  telegram: ['online', 'conflict'],
  discord: ['online'],
  whatsapp: ['online', 'connecting', 'no-address'],
};

export function createManager(deps: ManagerDeps) {
  const { db, clock, logger } = deps;
  const running = new Map<string, Running>();
  const ending = new Set<Promise<unknown>>();
  let work: { inbound: Inbound; outbound: Outbound } | undefined;
  let open = false;

  const changed = (accountId: string) =>
    db.write((tx) =>
      deps.feed.append(tx, [{ topic: 'integrations', entityId: accountId, op: 'upsert' }]),
    );

  function hostOf(account: BridgeAccount, own: () => Running | undefined): TransportHost {
    const { id, externalId } = account;
    return {
      accountId: id,
      externalId,
      api: deps.api(id),
      sockets: deps.sockets,
      clock,
      logger,
      random: deps.random,
      receive: (messages, cursors = []) => work?.inbound.receive(id, messages, cursors),
      cursor: (channel) => readCursor(db.conn, id, channel),
      chats: () =>
        db.conn
          .prepare(
            `select chat_id from bridge_chats where account_id = ?
              group by chat_id order by max(last_message_at) desc limit ?`,
          )
          .pluck()
          .all(id, CHATS) as string[],
      webhook: () => deps.webhook(id),
      state(state) {
        const mine = own();
        if (!mine || mine.state === state || mine.stop.signal.aborted) return;
        mine.state = state;
        changed(id);
        work?.outbound.pump(id, mine.stop.signal);
      },
      readsGroupMessages(reads) {
        const mine = own();
        if (!mine || mine.readsGroups === reads || mine.stop.signal.aborted) return;
        mine.readsGroups = reads;
        changed(id);
      },
      rejected: () => deps.checkAccount(id),
    };
  }

  function begin(account: BridgeAccount): void {
    const { id, vendor, revision } = account;
    const stop = new AbortController();
    const own = () => {
      const now = running.get(id);
      return now?.stop === stop ? now : undefined;
    };
    const transport = deps.transports[vendor](hostOf(account, own));
    const mine: Running = {
      transport,
      revision,
      stop,
      state: 'connecting',
      readsGroups: null,
      done: Promise.resolve(),
    };
    running.set(id, mine);
    mine.done = transport.run(stop.signal).catch((error: unknown) => {
      if (stop.signal.aborted) return;
      logger.error('chat bridge stopped', { vendor, code: asKodaError(error).code });
      mine.state = 'failed';
      if (db.conn.open) changed(id);
    });
    work?.inbound.pump(id, stop.signal);
  }

  function end(id: string): void {
    const mine = running.get(id);
    if (!mine) return;
    running.delete(id);
    mine.stop.abort();
    const done = mine.done.finally(() => ending.delete(done));
    ending.add(done);
  }

  /** Starts, restarts and stops transports so that they fit the accounts. */
  function sync(): void {
    if (!open || !db.conn.open) return;
    const wanted = new Map(
      deps.accounts
        .list()
        .filter(({ connected, agentId }) => connected && agentId !== null)
        .map((account) => [account.id, account]),
    );
    for (const [id, { revision }] of running) if (wanted.get(id)?.revision !== revision) end(id);
    for (const [id, account] of wanted) if (!running.has(id)) begin(account);
  }

  const ready = (id: string): Transport | undefined => {
    const mine = running.get(id);
    const vendor = deps.accounts.get(id)?.vendor;
    return mine && vendor && SENDS[vendor].includes(mine.state) ? mine.transport : undefined;
  };

  /** A note to the person in the chat. It is not worth a second try. */
  function say(
    id: string,
    message: ChatMessage,
    key: NoticeKey,
    params?: Record<string, string>,
  ): void {
    const mine = running.get(id);
    const transport = ready(id);
    if (!mine || !transport || mine.stop.signal.aborted || work?.outbound.rests(id)) return;
    const sent = transport
      .send(message, noticeText(deps.locale(), key, params), mine.stop.signal)
      .catch((error: unknown) => {
        logger.info('chat notice not sent', { code: asKodaError(error).code });
        work?.outbound.slow(id, error, mine.stop.signal);
      })
      .finally(() => ending.delete(sent));
    ending.add(sent);
  }

  return {
    sync,
    ready,
    say,
    transport: (id: string) => running.get(id)?.transport,
    signal: (id: string) => running.get(id)?.stop.signal,
    status(id: string): { state: BridgeState; readsGroupMessages: boolean | null } {
      const mine = running.get(id);
      return { state: mine?.state ?? 'off', readsGroupMessages: mine?.readsGroups ?? null };
    },
    start(parts: NonNullable<typeof work>): void {
      work = parts;
      open = true;
      sync();
    },
    end,
    async close(): Promise<void> {
      open = false;
      for (const id of [...running.keys()]) end(id);
      while (ending.size > 0) await Promise.allSettled(ending);
    },
    idle: async () => void (await Promise.allSettled(ending)),
  };
}

export type Manager = ReturnType<typeof createManager>;
