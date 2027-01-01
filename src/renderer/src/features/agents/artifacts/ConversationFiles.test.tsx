import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { expect, it } from 'vitest';
import { TooltipProvider } from '@/design-system/primitives';
import { initI18n } from '@/shared/i18n';
import { RightPanelProvider, useLayout } from '@/shared/layout';
import { PanelToggle } from '@/app/shell/PanelToggle';
import sidebar from '../../sidebar/i18n/en.json';
import sidebarPt from '../../sidebar/i18n/pt-BR.json';
import en from '../i18n/en.json';
import ptBR from '../i18n/pt-BR.json';
import { ConversationFiles } from './ConversationFiles';
import { useArtifactViewer } from './viewer/viewer-store';

initI18n({ agents: { en, 'pt-BR': ptBR }, sidebar: { en: sidebar, 'pt-BR': sidebarPt } }, 'en');

const show = (conversationId: string) =>
  render(
    <MemoryRouter>
      <TooltipProvider>
        <RightPanelProvider>
          <PanelToggle />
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

it('the button of the closed panel says how many there are', async () => {
  useLayout.setState({ rightPanelOpen: false });
  show('dm-rune');
  const toggle = screen.getByRole('button', { name: 'Toggle side panel' });
  await waitFor(() => expect(toggle).toHaveAccessibleDescription('3 files made here'));
  expect(screen.getByText('3', { selector: '[aria-hidden]' })).toBeInTheDocument();
});

it('says nothing where nothing was made', async () => {
  show('dm-nova');
  await waitFor(() => expect(screen.queryByRole('list')).toBeNull());
  expect(screen.queryByText('Made here')).toBeNull();
});
