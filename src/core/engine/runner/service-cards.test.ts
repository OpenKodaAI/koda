import type { ServiceBlockEntity } from '@koda/contracts/entities/service-card';
import { expect, it } from 'vitest';
import { mergeCards } from './service-cards';

const card = (items: ServiceBlockEntity['items'], patch: object = {}): ServiceBlockEntity => ({
  type: 'service',
  integrationId: 'github',
  toolCallId: 'stp_1',
  outcome: 'found',
  items,
  ...patch,
});
const issue = (ref: string, title = ref, patch: object = {}) => ({
  kind: 'issue' as const,
  ref,
  title,
  ...patch,
});

it('L08 AC 47: a later answer adds its items and corrects the ones that were there', () => {
  const before = card([issue('1', 'Login', { text: 'It fails' }), issue('2')]);
  const merged = mergeCards(
    before,
    card([issue('3'), issue('1', 'Login fails')], { toolCallId: 'stp_2' }),
  );
  expect(merged.toolCallId).toBe('stp_2');
  expect(merged.items).toEqual([
    issue('1', 'Login fails', { text: 'It fails' }),
    issue('2'),
    issue('3'),
  ]);
  expect(merged).not.toHaveProperty('more');
});

it('L08 AC 47: a full card counts what it has no room for', () => {
  const many = (from: number, count: number) =>
    Array.from({ length: count }, (_, n) => issue(String(from + n)));
  const merged = mergeCards(card(many(0, 15), { more: 2 }), card(many(15, 10)));
  expect(merged.items).toHaveLength(20);
  expect(merged.more).toBe(7);
});

it('L08 AC 47: items without an id stay apart', () => {
  const nameless = { kind: 'issue' as const, title: 'Same' };
  expect(mergeCards(card([nameless]), card([nameless])).items).toHaveLength(2);
});
