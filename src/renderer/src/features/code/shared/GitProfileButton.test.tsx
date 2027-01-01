import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { expect, it, onTestFinished } from 'vitest';
import { initI18n } from '@/shared/i18n';
import { DataLayerProvider } from '@/services';
import { codePeer, exampleRepo } from '@/services/data/code-test-peer';
import { fixtureId } from '@/services/data/test-harness';
import { CommitIdentity } from '../changes/CommitIdentity';
import en from '../i18n/en.json';
import ptBR from '../i18n/pt-BR.json';
import { GitProfileButton } from './GitProfileButton';

initI18n({ code: { en, 'pt-BR': ptBR } }, 'en');

const id = fixtureId('gpr', 'work');
const work = {
  id,
  provider: 'github' as const,
  label: 'Work',
  authorName: 'Maya Costa',
  authorEmail: 'maya@acme.invalid',
  signing: { kind: 'none' as const },
  accountState: 'missing' as const,
  isDefault: true,
};

it.each([
  ['github', 'Work Default, change Git profile', /^Committing as Maya Costa/],
  [
    'gitlab',
    'No Git profile, change Git profile',
    /^Committing with this repository's own Git identity/,
  ],
] as const)(
  'L20 §5.6 / R4052: a project on %s shows the identity its commits will use',
  async (host, button, commit) => {
    const peer = codePeer({
      listGitProfiles: async () => ({ profiles: [work], usage: { [id]: 0 } }),
    });
    onTestFinished(() => {
      peer.layer.dispose();
      peer.core.dispose();
    });
    const repo = { ...exampleRepo, host };
    render(
      <MemoryRouter>
        <DataLayerProvider layer={peer.layer}>
          <GitProfileButton repo={repo} />
          <CommitIdentity repo={repo} />
        </DataLayerProvider>
      </MemoryRouter>,
    );
    expect(await screen.findByRole('button', { name: button })).toBeVisible();
    expect(await screen.findByRole('button', { name: commit })).toBeVisible();
  },
);
