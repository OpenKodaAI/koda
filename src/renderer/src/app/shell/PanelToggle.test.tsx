import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { expect, it } from 'vitest';
import { TooltipProvider } from '@/design-system/primitives';
import { initI18n } from '@/shared/i18n';
import { RightPanelProvider, useLayout } from '@/shared/layout';
import { PanelToggle } from './PanelToggle';
import sidebar from '@/features/sidebar/i18n/en.json';
import sidebarPt from '@/features/sidebar/i18n/pt-BR.json';
import en from '@/features/agents/i18n/en.json';
import ptBR from '@/features/agents/i18n/pt-BR.json';
import { ConversationFiles } from '@/features/agents';

initI18n({ agents: { en, 'pt-BR': ptBR }, sidebar: { en: sidebar, 'pt-BR': sidebarPt } }, 'en');

it('the button of the closed panel says how many there are', async () => {
  useLayout.setState({ rightPanelOpen: false });
  render(
    <MemoryRouter>
      <TooltipProvider>
        <RightPanelProvider>
          <PanelToggle />
          <ConversationFiles conversationId="dm-rune" />
        </RightPanelProvider>
      </TooltipProvider>
    </MemoryRouter>,
  );
  const toggle = screen.getByRole('button', { name: 'Toggle side panel' });
  await waitFor(() => expect(toggle).toHaveAccessibleDescription('3 files made here'));
  expect(screen.getByText('3', { selector: '[aria-hidden]' })).toBeInTheDocument();
});
