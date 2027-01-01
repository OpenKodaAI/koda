import { screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Conversation } from '@/domain';
import { setDataLayerForTests } from '@/services/data/runtime';
import { initI18n } from '@/shared/i18n';
import { mountScreen } from '@/testing/mount-screen';
import en from '../../i18n/en.json';
import ptBR from '../../i18n/pt-BR.json';
import { ChatContext, type ChatContextValue } from '../chat-context';
import { SessionTitle } from './SessionTitle';

initI18n({ chat: { en, 'pt-BR': ptBR } }, 'en');
beforeEach(() => void vi.useFakeTimers({ shouldAdvanceTime: true }));
afterEach(() => {
  vi.useRealTimers();
  setDataLayerForTests(undefined);
});

it('R5796: one chip opens the changes, and its name holds the branch and the numbers it shows', async () => {
  const worktree = { id: 'wt-1', repoId: 'repo-1', branch: 'fix/promo', added: 92, removed: 11 };
  await mountScreen(
    <ChatContext
      value={
        {
          conversation: { id: 's-eu-promo', title: 'EU promo', kind: 'session' } as Conversation,
          worktree,
        } as ChatContextValue
      }
    >
      <SessionTitle />
    </ChatContext>,
  );
  const chip = screen.getByRole('link', { name: /^Open changes.*fix\/promo.*\+92.*−11$/ });
  expect(chip).toHaveAttribute('href', '/code/repo-1/changes/wt-1');
});
