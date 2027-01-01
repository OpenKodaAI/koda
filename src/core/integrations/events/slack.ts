import * as z from 'zod';
import type { EventSource, SourceDefinition, VendorEvent } from '../../work/intake';
import { KodaError } from '../../kernel';
import { limited, malformed, retryAfter, send } from './http';
import type { AccountEventDeps } from './ports';

/** Messages of Slack channels and mentions of the connected user in them (L18 §5.7.1). */

const SLACK = 'https://slack.com';
const PREFIX = 'slack-channel:';
const PAGE = 200;
const PAGES = 10;

const MessageSchema = z.looseObject({
  type: z.string(),
  subtype: z.string().optional(),
  user: z.string().optional(),
  bot_id: z.string().optional(),
  text: z.string().optional(),
  /** In seconds. A larger number is no time that JavaScript knows. */
  ts: z.string().regex(/^\d{1,12}\.\d{1,9}$/),
  thread_ts: z.string().optional(),
});
type Message = z.infer<typeof MessageSchema>;
const HistorySchema = z.object({
  messages: z.array(MessageSchema),
  response_metadata: z.object({ next_cursor: z.string().optional() }).optional(),
});
const CallbackSchema = z.object({
  type: z.literal('event_callback'),
  event: MessageSchema.extend({ channel: z.string() }),
});
/** Edits, joins and topic changes are no new messages. */
const NEW = new Set([undefined, 'file_share', 'thread_broadcast', 'bot_message', 'me_message']);

function failure(code: string): KodaError {
  if (['invalid_auth', 'token_revoked', 'token_expired', 'account_inactive'].includes(code))
    return new KodaError('integrations.account_expired');
  if (['missing_scope', 'not_in_channel', 'channel_not_found', 'no_permission'].includes(code))
    return new KodaError('integrations.scope_missing');
  return malformed();
}

function received(
  message: Message,
  channel: string,
  event: 'message.channels' | 'app_mention',
): VendorEvent {
  const author = message.user ?? message.bot_id;
  const thread = message.thread_ts ?? message.ts;
  return {
    kind: 'occurrence',
    event,
    // Slack sends a mention as two events. Each may have its own trigger.
    key: `msg:${channel}:${message.ts}${event === 'app_mention' ? ':mention' : ''}`,
    occurredAt: Math.round(Number(message.ts) * 1_000),
    actor: author === undefined ? null : { id: author },
    resource: PREFIX + channel,
    item: { kind: 'message', id: `${channel}:${message.ts}` },
    thread: `${channel}:${thread}`,
    title: (message.text ?? '').slice(0, 200),
    fields: { author: author ?? null, channel, reply: thread !== message.ts },
    raw: { ...message, channel },
  };
}

export function slackSource(deps: AccountEventDeps): SourceDefinition {
  async function call<T>(
    accountId: string,
    signal: AbortSignal,
    method: string,
    schema: z.ZodType<T>,
    query: readonly (readonly [string, string])[] = [],
  ): Promise<T> {
    try {
      const secret = await deps.credentials.account(accountId, signal);
      const { data, headers } = await send(deps, {
        origin: SLACK,
        path: `/api/${method}`,
        query,
        headers: { authorization: `Bearer ${secret}` },
        secret,
        signal,
      });
      const refused = z.object({ ok: z.literal(false), error: z.string() }).safeParse(data);
      if (refused.success)
        throw refused.data.error === 'ratelimited'
          ? limited(retryAfter(headers.get('retry-after'), deps.clock.now()))
          : failure(refused.data.error);
      const parsed = schema.safeParse(data);
      if (!parsed.success) throw malformed();
      return parsed.data;
    } catch (error) {
      if (error instanceof KodaError && error.code === 'integrations.account_expired')
        deps.rejected(accountId);
      throw error;
    }
  }

  function read(message: Message, channel: string, user: string | null): VendorEvent[] {
    if (!NEW.has(message.subtype)) return [];
    const mentioned = user !== null && (message.text ?? '').includes(`<@${user}>`);
    return [
      received(message, channel, 'message.channels'),
      ...(mentioned ? [received(message, channel, 'app_mention')] : []),
    ];
  }

  const adapter: EventSource = {
    async poll({ accountId, resource }, cursor, signal) {
      const channel = resource.slice(PREFIX.length);
      if (cursor === null || deps.actors.get(accountId) === null) {
        const { user_id: user } = await call(
          accountId,
          signal,
          'auth.test',
          z.object({ user_id: z.string() }),
        );
        deps.actors.set(accountId, user);
      }
      const found: Message[] = [];
      let next: string | undefined;
      let complete = false;
      for (let page = 0; page < (cursor === null ? 1 : PAGES) && !complete; page += 1) {
        const history = await call(accountId, signal, 'conversations.history', HistorySchema, [
          ['channel', channel],
          ['limit', cursor === null ? '1' : String(PAGE)],
          ...(cursor === null ? [] : [['oldest', cursor] as const]),
          ...(next === undefined ? [] : [['cursor', next] as const]),
        ]);
        found.push(...history.messages);
        next = history.response_metadata?.next_cursor;
        complete = !next;
      }
      const messages = found.sort((a, b) => Number(a.ts) - Number(b.ts));
      const start = `${Math.floor(deps.clock.now() / 1_000)}.000000`;
      return {
        events:
          cursor === null
            ? []
            : messages.flatMap((message) => read(message, channel, deps.actors.get(accountId))),
        cursor: messages.at(-1)?.ts ?? cursor ?? start,
        nextPollAt: 0,
        ...(cursor !== null && !complete ? { gap: true } : {}),
      };
    },
    ingest(_resource, { body }) {
      const parsed = CallbackSchema.safeParse(body);
      if (!parsed.success) return Promise.resolve([]);
      const { channel, ...message } = parsed.data.event;
      if (!NEW.has(message.subtype)) return Promise.resolve([]);
      // Slack says itself what it is, and sends one delivery for each.
      return Promise.resolve([
        received(
          message,
          channel,
          message.type === 'app_mention' ? 'app_mention' : 'message.channels',
        ),
      ]);
    },
  };

  const fields = ['author', 'channel', 'reply'];
  return {
    source: 'slack',
    events: [
      { name: 'app_mention', fields, scope: 'channel', created: true },
      { name: 'message.channels', fields, scope: 'channel', created: true },
    ],
    paths: { poll: true, webhook: true },
    adapter,
    resources: (_accountId, _event, scope) => (scope?.ids ?? []).map((id) => PREFIX + id),
    // The person adds the address to the manifest of their own app.
    webhook: { scheme: 'slack', recorded: true, secret: 'vendor', koda: false },
  };
}
