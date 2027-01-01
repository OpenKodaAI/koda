import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { expect, it } from 'vitest';
import { initI18n } from '@/shared/i18n';
import { exampleRepo } from '@/services/data/code-test-peer';
import type { CurrentWorktree } from '../lib/summary';
import en from '../i18n/en.json';
import ptBR from '../i18n/pt-BR.json';
import { GitSection, type GitSectionProps } from './GitSection';

initI18n({ home: { en, 'pt-BR': ptBR } }, 'en');
const current = { repo: exampleRepo, worktree: exampleRepo.worktrees[0] } as CurrentWorktree;
const file = { path: 'a.ts', status: 'modified' as const, added: 2, removed: 1, staged: false };
function show(sourceControl: GitSectionProps['sourceControl']) {
  return render(
    <MemoryRouter>
      <GitSection
        current={current}
        sourceControl={sourceControl}
        pulls={[]}
        pipelines={[]}
        repoLabel={() => ''}
        maxPulls={1}
        maxPipelines={1}
        now={new Date(0)}
      />
    </MemoryRouter>,
  );
}

it('R4097: a truncated change list shows a lower bound and never a clean checkout', () => {
  const page = show({ branch: 'main', changes: [file], truncated: true });
  expect(screen.getByText('1+ files')).toBeVisible();
  expect(screen.queryByText('+2')).toBeNull();
  page.unmount();
  const empty = show({ branch: 'main', changes: [], truncated: true });
  expect(screen.getByText('0+ files')).toBeVisible();
  expect(screen.queryByText('Working tree clean')).toBeNull();
  empty.unmount();
  show({ branch: 'main', changes: [], truncated: false });
  expect(screen.getByText('Working tree clean')).toBeVisible();
});
