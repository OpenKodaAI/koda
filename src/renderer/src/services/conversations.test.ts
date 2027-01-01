import { expect, it } from 'vitest';
import { createInstance } from 'i18next';
import { initReactI18next } from 'react-i18next';
import { toConversationView } from './conversations';
import { fixtureId } from './mock-core/kernel';
import { buildSeed, newConversation } from './mock-core/seed';
import { coreEntityId } from './legacy/fixture-ids';

it('uses the real worktree and model supplied with a session and localizes only untitled sessions', async () => {
  const instance = createInstance();
  await instance.use(initReactI18next).init({
    lng: 'pt-BR',
    resources: {
      'pt-BR': { common: { newSession: 'Nova sessão' } },
      en: { common: { newSession: 'New session' } },
    },
    defaultNS: 'common',
  });
  const session = newConversation(fixtureId('cnv', 'observed'), '2026-12-17T00:00:00.000Z', {
    kind: 'session',
    worktreeId: fixtureId('wtr', 'branch'),
    modelId: 'prv_01JH0000000000000000000000:local',
  });
  expect(toConversationView(session)).toMatchObject({
    title: 'Nova sessão',
    worktreeId: session.worktreeId,
    modelId: session.modelId,
  });
  await instance.changeLanguage('en');
  expect(toConversationView(session).title).toBe('New session');
  expect(toConversationView({ ...session, title: 'Shipping', titleSource: 'user' }).title).toBe(
    'Shipping',
  );
  expect(toConversationView({ ...session, kind: 'dm' }).title).toBe('');
});
it('keeps web fixture aliases on the mock side and maps a later model choice from Core', () => {
  const session = buildSeed('default').conversations.find(
    (item) => item.kind === 'session' && item.worktreeId,
  );
  if (!session) throw new Error('No linked session');
  expect(session.modelId).toMatch(/^prv_/);
  const view = toConversationView(session);
  expect(view.worktreeId).toMatch(/^wt-/);
  expect(coreEntityId('wtr', view.worktreeId ?? '')).toBe(session.worktreeId);
  const next = { ...session, modelId: 'prv_01JH0000000000000000000000:other' as const };
  expect(toConversationView(next).modelId).toBe(next.modelId);
});
