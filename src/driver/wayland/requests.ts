import * as z from 'zod';
import { ANSWER_MS, BUS, BusError, type Bus, type BusMessage } from './bus';
import { options, readDict, type Dict, type Variant } from './values';

export const PORTAL_PATH = '/org/freedesktop/portal/desktop';
const REQUEST = 'org.freedesktop.portal.Request';
export const SESSION = 'org.freedesktop.portal.Session';

const DONE = 0;
const CANCELLED = 1;
const Response = z.tuple([z.int().min(0), z.unknown()]);

export interface Requests {
  sessionPath(token: string): string;
  watchSession(path: string): void;
  /**
   * Calls a method that asks the person or the compositor and waits for its `Response`. Null: the
   * person cancelled. Rejects when the portal fails, goes away or does not answer.
   */
  ask(input: {
    iface: string;
    member: string;
    head: readonly Variant[];
    options: Record<string, Variant>;
    limitMs?: number;
  }): Promise<Dict | null>;
  over(): boolean;
  onOver(listener: () => void): void;
}

/**
 * The questions to a portal. Every process of this user can send a signal, so a `Response` counts
 * only from the owner of the portal and on the path that belongs to a token that nobody can guess.
 */
export async function createRequests(
  bus: Bus,
  owner: string,
  random: () => string,
): Promise<Requests> {
  const self = bus.name.slice(1).replaceAll('.', '_');
  const pathOf = (kind: 'request' | 'session', token: string) =>
    `${PORTAL_PATH}/${kind}/${self}/${token}`;
  const waiting = new Map<string, (message: BusMessage | null) => void>();
  const closers = new Set<() => void>();
  let session: string | undefined;
  let ended = false;

  function end() {
    if (ended) return;
    ended = true;
    for (const settle of [...waiting.values()]) settle(null);
    for (const listener of [...closers]) listener();
  }
  bus.onClosed(end);
  bus.onSignal((message) => {
    const { sender, member, path } = message;
    if (sender === BUS && message.interface === BUS && member === 'NameOwnerChanged') {
      // The process behind the portal ended, and its sessions with it.
      if (message.body?.[0] === owner && message.body[2] === '') end();
      return;
    }
    if (sender !== owner || path === undefined) return;
    if (message.interface === REQUEST && member === 'Response') waiting.get(path)?.(message);
    if (message.interface === SESSION && member === 'Closed' && path === session) end();
  });
  // Before the first call, because an answer can come with the reply.
  await bus.watch(`type='signal',sender='${owner}',interface='${REQUEST}',member='Response'`);
  await bus.watch(`type='signal',sender='${owner}',interface='${SESSION}',member='Closed'`);
  await bus.watch(
    `type='signal',sender='${BUS}',interface='${BUS}',member='NameOwnerChanged',arg0='${owner}'`,
  );

  function response(path: string, limitMs: number): Promise<BusMessage> {
    return new Promise((resolve, reject) => {
      if (ended) return reject(new BusError('koda.closed'));
      const done = () => {
        clearTimeout(timer);
        waiting.delete(path);
      };
      const timer = setTimeout(() => {
        done();
        reject(new BusError('koda.no_answer'));
      }, limitMs);
      waiting.set(path, (message) => {
        done();
        if (message) resolve(message);
        else reject(new BusError('koda.closed'));
      });
    });
  }

  return {
    sessionPath: (token) => pathOf('session', token),
    watchSession: (path) => void (session = path),
    async ask({ iface, member, head, options: given, limitMs = ANSWER_MS }) {
      const token = random();
      const path = pathOf('request', token);
      const answer = response(path, limitMs);
      // The call can fail first.
      answer.catch(() => undefined);
      const reply = await bus.call({
        destination: owner,
        path: PORTAL_PATH,
        interface: iface,
        member,
        signature: `${head.map(([type]) => type).join('')}a{sv}`,
        body: [
          ...head.map(([, value]) => value),
          options({ handle_token: ['s', token], ...given }),
        ],
      });
      // An older portal takes another path. Nobody could say whose answer comes there.
      if (reply.body?.[0] !== path) throw new Error('request');
      const message = await answer;
      if (message.signature !== 'ua{sv}') throw new Error('response');
      const [code, results] = Response.parse(message.body);
      if (code === CANCELLED) return null;
      if (code !== DONE) throw new Error('response');
      return readDict(results);
    },
    over: () => ended,
    onOver(listener) {
      if (ended) listener();
      else closers.add(listener);
    },
  };
}
