import * as z from 'zod';
import { slug } from './operation';
import type { Client } from './request';
import { extra, label, words } from './validation';

/** Who a mail is from, what it is about and when it came, beside the ids that Gmail lists. */

/** So many threads of a search are described. The others keep their id and first words. */
const DESCRIBED = 10;
const NAMES = ['Subject', 'From', 'Reply-To', 'Date', 'Message-ID'];

export const mailFacts = z.object({
  subject: extra(words),
  from: extra(words),
  /** The address that an answer goes to. */
  replyTo: extra(label),
  /** The `Message-ID` that an answer names. */
  messageId: extra(label),
  date: extra(label),
  unread: extra(z.boolean()),
});

const Headers = z.array(z.object({ name: z.string(), value: z.string() }));
const Listing = z.looseObject({ threads: z.array(z.looseObject({ id: slug })).optional() });
const Thread = z.object({
  messages: z
    .array(
      z.object({
        labelIds: z.array(z.string()).optional(),
        payload: z.object({ headers: Headers }),
      }),
    )
    .min(1),
});

function address(value: string | undefined): string | undefined {
  const found = value && (/<([^<>\s]+@[^<>\s]+)>/.exec(value)?.[1] ?? value.trim());
  return found && z.email().safeParse(found).success ? found : undefined;
}

export function facts(headers: z.infer<typeof Headers>): z.infer<typeof mailFacts> {
  const named = (name: string) =>
    headers.find((one) => one.name.toLowerCase() === name.toLowerCase())?.value;
  const from = named('From');
  return {
    subject: named('Subject'),
    from,
    replyTo: address(named('Reply-To')) ?? address(from),
    messageId: named('Message-ID'),
    date: named('Date'),
  };
}

async function described(c: Client, id: string) {
  const query = new URLSearchParams({ format: 'metadata' });
  for (const name of NAMES) query.append('metadataHeaders', name);
  const { data } = await c.json('/gmail/v1/users/me/threads/' + id + '?' + query);
  const thread = Thread.safeParse(data).data;
  const last = thread?.messages.at(-1);
  if (!thread || !last) return {};
  const first = facts(thread.messages[0]?.payload.headers ?? []);
  return {
    ...facts(last.payload.headers),
    subject: first.subject,
    unread: thread.messages.some((one) => one.labelIds?.includes('UNREAD')),
  };
}

/** Adds the facts to the first threads of a list. A thread that cannot be read keeps what it had. */
export async function summaries(c: Client, data: unknown): Promise<unknown> {
  const list = Listing.safeParse(data).data;
  if (!list?.threads?.length) return data;
  const more = await Promise.all(
    list.threads.slice(0, DESCRIBED).map((thread) =>
      described(c, thread.id).catch((error: unknown) => {
        if (c.signal.aborted) throw error;
        return {};
      }),
    ),
  );
  return { ...list, threads: list.threads.map((thread, n) => ({ ...thread, ...more[n] })) };
}
