import { SERVICE_ITEMS_MAX } from '@koda/contracts/service-cards';
import { linkRecords, readAnswer, records } from './answer';
import { readItem } from './item';
import type { Card, CardInput, CardRule, Item } from './ports';
import { rowsItem } from './rows';
import { serviceCards } from './services';

function prepared(rule: CardRule, input: CardInput, pages: readonly string[]): unknown[] {
  const { data, prose } = readAnswer(input.value);
  if (data !== undefined) {
    // An answer without data, such as `{}`, leaves what was asked for.
    return records(data, rule.list);
  }
  const links = linkRecords(prose, pages);
  if (links.length > 0) return links;
  if (rule.prose) return [{ text: prose }];
  return (rule.outcome ?? 'found') === 'found' ? [] : [{}];
}

function items(rule: CardRule, input: CardInput, pages: readonly string[]): Item[] {
  const { data } = readAnswer(input.value);
  const list = prepared(rule, input, pages);
  if (rule.rows) {
    const item = rowsItem(rule, data, list, input.args);
    return item ? [item] : [];
  }
  const seen = new Set<string>();
  return list.flatMap((record) => {
    const item = readItem(rule, record, input.args, list.length === 1);
    if (!item) return [];
    if (item.ref !== undefined && seen.has(item.ref)) return [];
    if (item.ref !== undefined) seen.add(item.ref);
    return [item];
  });
}

/** The card of a finished call, or null when its tool finds or does nothing that a card can show. */
export function buildCard(input: CardInput): Card | null {
  const service = serviceCards(input.integrationId);
  const rule =
    service && Object.hasOwn(service.tools, input.tool) ? service.tools[input.tool] : undefined;
  if (!service || !rule) return null;
  const found = items(rule, input, service.pages ?? []);
  if (found.length === 0) return null;
  const shown = found.slice(0, SERVICE_ITEMS_MAX);
  return {
    type: 'service',
    integrationId: input.integrationId,
    ...(input.accountId ? { accountId: input.accountId } : {}),
    toolCallId: input.toolCallId,
    outcome: rule.outcome ?? 'found',
    items: shown,
    ...(found.length > shown.length ? { more: found.length - shown.length } : {}),
  };
}
