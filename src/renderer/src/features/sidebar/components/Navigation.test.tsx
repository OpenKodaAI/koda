import { screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { setDataLayerForTests } from '@/services/data/runtime';
import { initI18n } from '@/shared/i18n';
import { advance, mountScreen } from '@/testing/mount-screen';
import en from '../i18n/en.json';
import ptBR from '../i18n/pt-BR.json';
import { Navigation } from './Navigation';

beforeEach(() => {
  initI18n({ sidebar: { en, 'pt-BR': ptBR } }, 'en');
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
});
afterEach(() => {
  setDataLayerForTests(undefined);
  vi.useRealTimers();
});

it('R4733: the navigation says its counts, not only with a dot', async () => {
  const counts = { all: 7, needsYou: 1 };
  await mountScreen(<Navigation />, {
    answers: { 'inbox.counts': (now: object) => ({ ...now, ...counts }) },
  });
  await advance(1_000);
  expect(screen.getByRole('button', { name: 'Inbox · 7 unread' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Home' })).toBeInTheDocument();
});
