import type { ServiceItem } from '@/domain';
import type { useBlocksT } from '../../use-blocks-t';

type T = ReturnType<typeof useBlocksT>['t'];

/** What a person often asks an agent about an item of a kind: keys under `service.ask.<kind>`. */
const suggestions: Record<ServiceItem['kind'], readonly string[]> = {
  message: ['reply', 'sum'],
  event: ['prepare', 'move'],
  file: ['sum', 'ask'],
  issue: ['work', 'split'],
  page: ['sum', 'update'],
  design: ['build', 'review'],
  deployment: ['investigate', 'changes'],
  alert: ['investigate', 'fix'],
  payment: ['remind', 'explain'],
  contact: ['write', 'history'],
  product: ['describe', 'ask'],
  video: ['ideas', 'sum'],
  media: ['vary', 'ask'],
  rows: ['chart', 'explain'],
  resource: ['ask'],
};

/** What makes no sense for this one: to answer what one sent, to ask for what was paid. */
function fits({ kind, people = [], state }: ServiceItem, name: string): boolean {
  if (kind === 'message') return people.length === 0 || people.some(({ role }) => role === 'from');
  if (kind === 'payment' && name === 'remind') return state?.tone !== 'success';
  if (kind === 'deployment' && name === 'investigate') return state?.tone !== 'success';
  return true;
}

export interface Suggestion {
  key: string;
  label: string;
  /** What goes into the composer. */
  text: string;
}

const TITLE_MAX = 160;

/** The name of an item in a sentence, with the id by which the agent finds it. */
function named(item: ServiceItem, t: T): string {
  const line = item.title.replace(/\s+/g, ' ').trim();
  const title = line.length > TITLE_MAX ? `${line.slice(0, TITLE_MAX - 1)}…` : line;
  return item.ref
    ? t('service.ask.named', { title, ref: item.ref })
    : t('service.ask.title', { title });
}

export function suggestionsFor(item: ServiceItem, service: string, t: T): Suggestion[] {
  const names = suggestions[item.kind].filter((name) => fits(item, name));
  return names.map((name) => {
    const key = `service.ask.${item.kind}.${name}`;
    return {
      key,
      label: t(`${key}.label`),
      text: `@${service} ${t(`${key}.text`, { item: named(item, t) })}`,
    };
  });
}
