import { expect, it } from 'vitest';
import { changedFields, changedList } from './edits';

it('R5448: only the fields that changed are sent', () => {
  const opened = { effect: 'allow', matcher: { kind: 'host', host: 'a' }, agentId: null };
  expect(changedFields(opened, { ...opened, matcher: { kind: 'host', host: 'a' } })).toEqual({});
  expect(changedFields<object>(opened, { ...opened, agentId: 'agt_1' })).toEqual({
    agentId: 'agt_1',
  });
});

it('R5448: a list does not bring back what another window took out, and keeps what it added', () => {
  // Here: `chat` added and `code` taken out. Elsewhere: `approve` taken out and `manage` added.
  const opened = ['read', 'approve', 'code'];
  const now = ['read', 'approve', 'code', 'chat'].filter((item) => item !== 'code');
  expect(changedList(opened, now, ['read', 'code', 'manage'])).toEqual(['read', 'manage', 'chat']);
  expect(changedList(opened, now, ['chat'])).toEqual(['chat']);
});
