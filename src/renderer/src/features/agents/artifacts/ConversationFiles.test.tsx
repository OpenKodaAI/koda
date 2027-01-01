import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { expect, it } from 'vitest';
import { TooltipProvider } from '@/design-system/primitives';
import { initI18n } from '@/shared/i18n';
import { RightPanelProvider } from '@/shared/layout';
import en from '../i18n/en.json';
import ptBR from '../i18n/pt-BR.json';
import { ConversationFiles } from './ConversationFiles';
import { useArtifactViewer } from './viewer/viewer-store';

initI18n({ agents: { en, 'pt-BR': ptBR } }, 'en');

const show = (conversationId: string) =>
  render(
    <MemoryRouter>
      <TooltipProvider>
        <RightPanelProvider>
          <ConversationFiles conversationId={conversationId} />
        </RightPanelProvider>
      </TooltipProvider>
    </MemoryRouter>,
  );

it('shows what the agents made here, newest first, and opens it in the viewer', async () => {
  show('dm-rune');
  const list = await screen.findByRole('list');
  const files = within(list).getAllByRole('button');
  expect(files.map((file) => file.textContent)).toEqual([
    expect.stringContaining('launch-plan.md'),
    expect.stringContaining('announcement.md'),
    expect.stringContaining('plans.csv'),
  ]);
  await userEvent.click(files[1] as HTMLElement);
  const { openId, artifacts } = useArtifactViewer.getState();
  expect(artifacts.find(({ id }) => id === openId)?.title).toBe('announcement.md');
  expect(artifacts).toHaveLength(3);
});

it('says nothing where nothing was made', async () => {
  show('dm-nova');
  await waitFor(() => expect(screen.queryByRole('list')).toBeNull());
  expect(screen.queryByText('Made here')).toBeNull();
});
