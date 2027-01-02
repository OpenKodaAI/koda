import { SERVICE_PERSON_ROLES, type ServicePersonRole } from '@koda/contracts/service-cards';
import { amountOf } from './amount';
import { mediaOf } from './media';
import { NAMES } from './names';
import type { Args, CardRule, Fact, Item } from './ports';
import { dataOf, refOf } from './ref';
import { toneOf } from './state';
import { fields, instant, isDay, line, prose, seconds, valuesAt, web, whole } from './values';

/** One item of a card, from what the service said about it. A missing fact is left out. */

const TEXT_ALONE = 4_000;
const TEXT_IN_LIST = 300;
const DAY_MS = 86_400_000;

interface Read {
  /** Every value of a fact: of the exact path first, and of the common names after it. */
  all(fact: Fact): unknown[];
}

function reader(rule: CardRule, record: unknown, args: Args): Read {
  const made = (rule.outcome ?? 'found') !== 'found';
  return {
    all(fact) {
      const own = (rule.paths?.[fact] ?? []).flatMap((path) => valuesAt(record, path));
      const asked = (rule.args?.[fact] ?? []).flatMap((path) => valuesAt(args, path));
      const common = NAMES[fact].flatMap((path) => valuesAt(record, path));
      // What was asked for is what a write made, when the service answers with an id alone.
      const filled =
        made && (fact === 'title' || fact === 'text' || fact === 'to')
          ? NAMES[fact].flatMap((path) => valuesAt(args, path))
          : [];
      return [...own, ...common, ...asked, ...filled];
    },
  };
}

function first<V, T>(values: readonly V[], read: (value: V) => T | undefined): T | undefined {
  for (const value of values) {
    const found = read(value);
    if (found !== undefined) return found;
  }
  return undefined;
}

/** What services call the name of a person, the one that people use first. */
const CALLED = ['displayName', 'name', 'summary', 'username', 'login', 'email', 'address'];

/** `Ana Souza <ana@example.com>` is Ana Souza, and so is a record with her name and address. */
function person(value: unknown): string | undefined {
  const record = fields(value);
  const text = record ? first(CALLED, (name) => line(record[name])) : line(value);
  if (!text) return undefined;
  const named = /^"?([^"<]+?)"?\s*<[^<>]+>$/.exec(text);
  return named?.[1] ?? text.replace(/^<([^<>]+)>$/, '$1');
}

function people(read: Read): Item['people'] {
  const found: { name: string; role: ServicePersonRole }[] = [];
  for (const role of SERVICE_PERSON_ROLES) {
    const names = read.all(role).flatMap((value) => {
      if (Array.isArray(value)) return value.flatMap((one) => person(one) ?? []);
      // The addresses of a mail stand in one line.
      const list = typeof value === 'string' && /@.*,.*@/.test(value) ? value.split(',') : [value];
      return list.flatMap((one) => person(one) ?? []);
    });
    const many = role === 'to' || role === 'attendee' || role === 'assignee';
    for (const name of new Set(many ? names : names.slice(0, 1))) found.push({ name, role });
  }
  return found.length ? found.slice(0, 20) : undefined;
}

function labels(read: Read): Item['labels'] {
  const names = new Set(read.all('labels').flatMap((value) => line(value) ?? []));
  return names.size ? [...names].slice(0, 10) : undefined;
}

function times(rule: CardRule, read: Read): Pick<Item, 'at' | 'until' | 'allDay' | 'dueAt'> {
  // When an event was changed is not when it is.
  const starts = rule.kind === 'event' ? read.all('at').slice(0, 1) : read.all('at');
  const at = first(starts, instant);
  const allDay =
    rule.kind === 'event' && (starts.some(isDay) || read.all('allDay').some((one) => one === true));
  const end = first(read.all('until'), instant);
  // A calendar ends a whole day at the midnight after it. The card says the last day.
  const until = end && allDay ? new Date(Date.parse(end) - DAY_MS).toISOString() : end;
  const dueAt = first(read.all('dueAt'), instant);
  return {
    ...(at ? { at } : {}),
    ...(until && at && (allDay ? until > at : until >= at) ? { until } : {}),
    ...(allDay ? { allDay: true } : {}),
    ...(dueAt ? { dueAt } : {}),
  };
}

function numbers(read: Read) {
  const facts = ['sizeBytes', 'count', 'users', 'views', 'likes', 'attachments'] as const;
  const found: Partial<Record<(typeof facts)[number], number>> = {};
  for (const fact of facts) {
    const value = first(read.all(fact), whole);
    if (value !== undefined) found[fact] = value;
  }
  const long = first(read.all('durationSeconds'), seconds);
  const stock = first(read.all('stock'), (value) =>
    Number.isSafeInteger(value) ? (value as number) : undefined,
  );
  const progress = first(read.all('progress'), (value) =>
    typeof value === 'number' && value >= 0 && value <= 100 ? value : undefined,
  );
  return {
    ...found,
    ...(long !== undefined ? { durationSeconds: long } : {}),
    ...(stock !== undefined ? { stock } : {}),
    ...(progress !== undefined ? { progress } : {}),
  };
}

function words(rule: CardRule, read: Read, title: string, alone: boolean) {
  const facts = {
    key: first(read.all('key'), line),
    place: first(read.all('place'), line),
    priority: first(read.all('priority'), line),
    location: first(read.all('location'), (value) => line(value, 500)),
    email: first(read.all('email'), line),
    phone: first(read.all('phone'), line),
    company: first(read.all('company'), line),
    mime: first(read.all('mime'), line),
    branch: first(read.all('branch'), line),
    commit: first(read.all('commit'), line),
  };
  const shown: Partial<Record<keyof typeof facts, string>> = {};
  for (const [fact, value] of Object.entries(facts) as [keyof typeof facts, string | undefined][])
    if (value !== undefined && value !== title && applies(fact, rule.kind)) shown[fact] = value;
  const text = first(read.all('text'), (one) => prose(one, alone ? TEXT_ALONE : TEXT_IN_LIST));
  return { ...shown, ...(text && text !== title ? { text } : {}) };
}

/** A name that means something else for another kind: `ref` of a repository is its branch. */
const ONLY: Partial<Record<string, readonly CardRule['kind'][]>> = {
  branch: ['deployment'],
  commit: ['deployment'],
  email: ['contact'],
  phone: ['contact'],
  company: ['contact'],
  location: ['event'],
  key: ['issue', 'alert', 'page', 'deployment', 'payment'],
  priority: ['issue', 'alert'],
};
const applies = (fact: string, kind: CardRule['kind']) => ONLY[fact]?.includes(kind) ?? true;

function flags(rule: CardRule, read: Read): Pick<Item, 'unread' | 'folder'> {
  const unread = read.all('unread')[0];
  const seen = read.all('read')[0];
  const folder = read
    .all('folder')
    .some((value) =>
      typeof value === 'string' ? /(?:^|\.)folder$|^drive$/.test(value) : value !== false,
    );
  return {
    ...(unread === true || seen === false ? { unread: true } : {}),
    ...(rule.kind === 'file' && folder ? { folder: true } : {}),
  };
}

export function readItem(
  rule: CardRule,
  record: unknown,
  args: Args,
  /** The card has this item only, so there is room for all of its text. */
  alone: boolean,
): Item | null {
  const read = reader(rule, record, args);
  const title = first(read.all('title'), (value) => line(value, 500)) ?? headline(rule, read);
  if (!title) return null;
  const ref = refOf(rule, record, args);
  const data = dataOf(rule, record, args);
  const label = first(read.all('state'), line);
  const url =
    first(read.all('url'), web) ?? web(ref ? rule.page?.({ ref, args, record }) : undefined);
  const joinUrl = first(read.all('joinUrl'), web);
  const picture = first(read.all('image'), web);
  const named = people(read);
  const tags = labels(read);
  const amount = amountOf(rule, read.all('amount'), read.all('currency'));
  return {
    kind: rule.kind,
    ...(ref ? { ref } : {}),
    ...(data ? { data } : {}),
    title,
    ...(url ? { url } : {}),
    ...(picture ? { remoteImage: { url: picture, host: new URL(picture).hostname } } : {}),
    ...(label ? { state: { label, tone: toneOf(label) } } : {}),
    ...words(rule, read, title, alone),
    ...(named ? { people: named } : {}),
    ...(tags ? { labels: tags } : {}),
    ...times(rule, read),
    ...(joinUrl ? { joinUrl } : {}),
    ...flags(rule, read),
    ...numbers(read),
    ...(amount ? { amount } : {}),
    ...(rule.kind === 'media' ? mediaOf(record, rule.paths?.media?.[0]) : {}),
  };
}

/** A message has no title in most services, nor has prose: the first words stand for one. */
function headline(rule: CardRule, read: Read): string | undefined {
  if (rule.kind !== 'message' && !rule.prose) return undefined;
  const words = first(read.all('text'), (value) =>
    typeof value === 'string'
      ? line(
          value.split('\n').find((one) => one.trim() !== ''),
          120,
        )
      : undefined,
  );
  return words ?? rule.named;
}
