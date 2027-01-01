import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import type { Artifact } from '@/domain';
import { TooltipProvider } from '@/design-system/primitives';
import { initI18n } from '@/shared/i18n';
import { fixtureId } from '@/services/data/test-harness';
import { sampleAgents } from '@/services/views/agent-test-fixtures';
import en from '../i18n/en.json';
import ptBR from '../i18n/pt-BR.json';
import { ArtifactRow } from './ArtifactRow';
import { ViewerActions } from './viewer/ViewerActions';

initI18n({ agents: { en, 'pt-BR': ptBR } }, 'en');

const mine: Artifact = sampleAgents.flatMap((agent) => agent.artifacts)[0]!;
const remote: Artifact = { ...mine, onHost: true, hostId: fixtureId('hst', 'mac-mini') };
const actions = () => ({
  onDownload: vi.fn(),
  onReveal: vi.fn(),
  onRename: vi.fn(),
  onDelete: vi.fn(),
});
const show = (node: React.ReactNode) =>
  render(
    <MemoryRouter>
      <TooltipProvider>{node}</TooltipProvider>
    </MemoryRouter>,
  );

describe('L14 §5.6: a file that a host keeps', () => {
  it('says where it is, and cannot be chosen for a deletion', async () => {
    const row = (artifact: Artifact) => (
      <ArtifactRow artifact={artifact} selected={false} onSelectedChange={() => undefined} />
    );
    const { unmount } = show(row(remote));
    expect(await screen.findByText(/on mac-mini/)).toBeInTheDocument();
    expect(screen.getByRole('checkbox')).toBeDisabled();
    unmount();
    show(row(mine));
    expect(screen.queryByText(/on mac-mini/)).toBeNull();
    expect(screen.getByRole('checkbox')).toBeEnabled();
  });

  it('can be saved here, and nothing else happens to the file', () => {
    const given = actions();
    const { unmount } = show(<ViewerActions artifact={remote} {...given} />);
    fireEvent.click(screen.getByRole('button', { name: 'Download' }));
    expect(given.onDownload).toHaveBeenCalledWith(remote);
    for (const name of ['Rename', 'Delete', /Reveal|Show in/])
      expect(screen.queryByRole('button', { name })).toBeNull();
    unmount();
    show(<ViewerActions artifact={mine} {...given} />);
    expect(screen.getByRole('button', { name: 'Rename' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Delete' })).toBeEnabled();
  });
});
