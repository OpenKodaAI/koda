import { render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import { TooltipProvider } from '@/design-system/primitives';
import { initI18n } from '@/shared/i18n';
import en from '../i18n/en.json';
import ptBR from '../i18n/pt-BR.json';
import { StorageUsage } from './StorageUsage';

const storage = {
  usedBytes: 1_048_576,
  limitBytes: null,
  breakdown: { conversations: 0, memory: 0, artifacts: 1_048_576, knowledge: 0, cache: 0 },
  lastCleanedAt: null,
} as never;

it.each([
  ['en', /Counted 2 hr/],
  ['pt-BR', /Contado há 2 h/],
] as const)('L10 §6: says in %s how old the numbers are', (locale, words) => {
  initI18n({ agents: { en, 'pt-BR': ptBR } }, locale);
  const show = (countedAt: string | null) => (
    <TooltipProvider>
      <StorageUsage
        storage={storage}
        agentName="Nova"
        countedAt={countedAt}
        onRecount={() => undefined}
        onClearCache={() => undefined}
        onManageArtifacts={() => undefined}
      />
    </TooltipProvider>
  );
  const { rerender } = render(show(new Date(Date.now() - 7_200_000).toISOString()));
  expect(screen.getByText(words)).toBeVisible();
  rerender(show(null));
  expect(screen.queryByText(words)).toBeNull();
});
