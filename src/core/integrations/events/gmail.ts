import * as z from 'zod';
import type { EventSource, SourceDefinition, VendorEvent } from '../../work/intake';
import { KodaError } from '../../kernel';
import { malformed, send } from './http';
import type { AccountEventDeps } from './ports';

/** New mail in a label of a Gmail account (L18 §5.7.1). */

const GMAIL = 'https://gmail.googleapis.com';
const USER = '/gmail/v1/users/me';
const PREFIX = 'gmail-label:';
const DAY = 86_400_000;
const HEADERS = ['From', 'To', 'Subject', 'Date'];
/** More new messages than this are too many to tell one by one. */
const MOST = 500;

const ProfileSchema = z.object({ emailAddress: z.string(), historyId: z.string() });
const HistorySchema = z.object({
  historyId: z.string(),
  nextPageToken: z.string().optional(),
  history: z
    .array(
      z.object({
        messagesAdded: z.array(z.object({ message: z.object({ id: z.string() }) })).optional(),
      }),
    )
    .optional(),
});
const ListSchema = z.object({
  messages: z.array(z.object({ id: z.string() })).optional(),
  nextPageToken: z.string().optional(),
});
const MessageSchema = z.object({
  id: z.string(),
  threadId: z.string(),
  labelIds: z.array(z.string()).optional(),
  snippet: z.string().optional(),
  internalDate: z.string().regex(/^\d+$/),
  payload: z
    .object({ headers: z.array(z.object({ name: z.string(), value: z.string() })).optional() })
    .optional(),
});
type Message = z.infer<typeof MessageSchema>;
type Query = readonly (readonly [string, string])[];

const addressOf = (from: string) => /<([^<>\s]+@[^<>\s]+)>/.exec(from)?.[1] ?? from.trim();

function received(message: Message, label: string, queries: readonly string[]): VendorEvent {
  const header = (name: string) =>
    message.payload?.headers?.find((entry) => entry.name.toLowerCase() === name)?.value ?? '';
  const from = header('from');
  const address = addressOf(from).toLowerCase();
  return {
    kind: 'occurrence',
    event: 'message.received',
    key: `msg:${label}:${message.id}`,
    occurredAt: Number(message.internalDate),
    actor: address === '' ? null : { id: address, name: from },
    resource: PREFIX + label,
    item: { kind: 'message', id: message.id },
    thread: message.threadId,
    title: header('subject'),
    fields: {
      from: address,
      to: header('to'),
      subject: header('subject'),
      label: message.labelIds ?? [],
      query: queries,
    },
    raw: message,
  };
}

export function gmailSource(deps: AccountEventDeps): SourceDefinition {
  function reader(accountId: string, signal: AbortSignal) {
    return async function get<T>(path: string, schema: z.ZodType<T>, query: Query = []) {
      try {
        const secret = await deps.credentials.account(accountId, signal);
        const { status, data } = await send(
          deps,
          {
            origin: GMAIL,
            path: USER + path,
            query,
            headers: { authorization: `Bearer ${secret}` },
            secret,
            signal,
          },
          [404],
        );
        if (status === 404) return null;
        const parsed = schema.safeParse(data);
        if (!parsed.success) throw malformed();
        return parsed.data;
      } catch (error) {
        if (error instanceof KodaError && error.code === 'integrations.account_expired')
          deps.rejected(accountId);
        throw error;
      }
    };
  }
  type Get = ReturnType<typeof reader>;

  async function position(accountId: string, get: Get): Promise<string> {
    const profile = await get('/profile', ProfileSchema);
    if (!profile) throw malformed();
    deps.actors.set(accountId, profile.emailAddress.toLowerCase());
    return profile.historyId;
  }

  /** The new messages that a search of Gmail finds, for the triggers that have one. */
  async function matching(get: Get, label: string, search: string, wanted: ReadonlySet<string>) {
    const found = new Set<string>();
    const after = Math.floor((deps.clock.now() - 7 * DAY) / 1_000);
    let token: string | undefined;
    do {
      const page = await get('/messages', ListSchema, [
        ['q', `(${search}) after:${after}`],
        ['labelIds', label],
        ['maxResults', '500'],
        ...(token === undefined ? [] : [['pageToken', token] as const]),
      ]);
      for (const { id } of page?.messages ?? []) if (wanted.has(id)) found.add(id);
      token = page?.nextPageToken;
    } while (token !== undefined && found.size < wanted.size);
    return found;
  }

  const adapter: EventSource = {
    async poll({ accountId, resource }, cursor, signal, { queries }) {
      const label = resource.slice(PREFIX.length);
      const get = reader(accountId, signal);
      if (cursor === null)
        return { events: [], cursor: await position(accountId, get), nextPollAt: 0 };
      const ids = new Set<string>();
      let token: string | undefined;
      let latest: string;
      do {
        const page: z.infer<typeof HistorySchema> | null = await get('/history', HistorySchema, [
          ['startHistoryId', cursor],
          ['historyTypes', 'messageAdded'],
          ['labelId', label],
          ['maxResults', '500'],
          ...(token === undefined ? [] : [['pageToken', token] as const]),
        ]);
        // Gmail keeps the history for about a week. After that the position starts anew.
        if (!page || ids.size > MOST)
          return {
            events: [],
            cursor: await position(accountId, get),
            nextPollAt: 0,
            gap: true,
          };
        for (const { messagesAdded = [] } of page.history ?? [])
          for (const { message } of messagesAdded) ids.add(message.id);
        latest = page.historyId;
        token = page.nextPageToken;
      } while (token !== undefined);
      const matches = new Map<string, Set<string>>();
      if (ids.size > 0)
        for (const query of queries) matches.set(query, await matching(get, label, query, ids));
      const events: VendorEvent[] = [];
      for (const id of ids) {
        const message = await get(`/messages/${encodeURIComponent(id)}`, MessageSchema, [
          ['format', 'metadata'],
          ...HEADERS.map((name) => ['metadataHeaders', name] as const),
        ]);
        // Deleted since then.
        if (!message) continue;
        const found = [...matches].filter(([, set]) => set.has(id)).map(([query]) => query);
        events.push(received(message, label, found));
      }
      return { events, cursor: latest, nextPollAt: 0 };
    },
    /** A push says only that something changed. */
    async ingest(resource, { cursor }, signal) {
      if (cursor === null) return [];
      const { events } = await adapter.poll(resource, cursor, signal, {
        events: new Set(['message.received']),
        queries: [],
      });
      return events;
    },
  };

  return {
    source: 'gmail',
    events: [
      {
        name: 'message.received',
        fields: ['from', 'to', 'subject', 'label'],
        scope: 'label',
        created: true,
      },
    ],
    paths: { poll: true, webhook: false },
    adapter,
    resources: (_accountId, _event, scope) =>
      (scope?.ids.length ? scope.ids : ['INBOX']).map((id) => PREFIX + id),
    // The token in Google's documentation cannot be checked any more, so Gmail polls (R4111).
    webhook: { scheme: 'gmail-pubsub', recorded: false, secret: 'vendor', koda: false },
  };
}
