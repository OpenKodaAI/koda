import * as z from 'zod';
import { extra } from './validation';

/** What the Graph tools share: how an answer is read, and how the next page of a list is asked for. */
export const root = '/v1.0';
/** Outlook writes ids in Base64. Each is one segment of an address once it is encoded. */
export const outlookId = z.string().regex(/^[a-zA-Z0-9_=+/-]{1,1024}$/);
export const chatId = z.string().regex(/^\d{1,4}:[a-zA-Z0-9_.@-]{1,512}$/);

export const text = extra(z.string().trim().min(1).max(8192));
export const flag = extra(z.boolean());
export const link = extra(z.url({ protocol: /^https$/ }).max(8192));
export const instant = extra(z.iso.datetime({ offset: true }));

const address = z.object({ name: text, address: text });
export const person = extra(z.object({ emailAddress: address }).transform((p) => p.emailAddress));
export const people = extra(
  z.array(z.object({ emailAddress: address }).transform((p) => p.emailAddress)).max(1000),
);
export const addresses = z.array(z.email().max(254)).min(1).max(50);
export const recipients = (list: readonly string[] | undefined) =>
  (list ?? []).map((one) => ({ emailAddress: { address: one } }));

const marks = ['$skiptoken', '$skip'] as const;
export const pageToken = z
  .string()
  .regex(/^\$skip(?:token)?=[^\s&#]{1,8192}$/)
  .optional();
/** Koda never follows a link of the answer. It takes the mark of the next page and asks itself. */
function following(raw: string | undefined) {
  const query = raw === undefined ? undefined : URL.parse(raw)?.searchParams;
  for (const mark of marks)
    for (const [name, value] of query ?? [])
      if (name.toLowerCase() === mark) return mark + '=' + encodeURIComponent(value);
  return undefined;
}
export const paged = <T>(item: z.ZodType<T>) =>
  z
    .object({
      value: z.array(item).max(1000),
      '@odata.nextLink': z.string().max(16_384).optional(),
    })
    .transform((page) => ({
      items: page.value,
      nextPageToken: following(page['@odata.nextLink']),
    }));
export function query(fields: Record<string, string | undefined>, token?: string) {
  const parts = Object.entries(fields).flatMap(([name, value]) =>
    value === undefined ? [] : [name + '=' + encodeURIComponent(value)],
  );
  return '?' + [...parts, ...(token ? [token] : [])].join('&');
}
