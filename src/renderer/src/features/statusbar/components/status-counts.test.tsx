import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { TooltipProvider } from '@/design-system/primitives';
import { initI18n } from '@/shared/i18n';
import en from '../i18n/en.json';
import ptBR from '../i18n/pt-BR.json';
import { AgentsItem } from './AgentsItem';

initI18n({ statusbar: { en, 'pt-BR': ptBR } }, 'en');

const shell = (node: React.ReactNode) =>
  render(
    <TooltipProvider>
      <MemoryRouter>{node}</MemoryRouter>
    </TooltipProvider>,
  );

describe('the running count is the snapshot’s (adv-m3 #7)', () => {
  it('shows the count of the snapshot while no row is known, and a dash while unknown', () => {
    const { rerender } = shell(<AgentsItem running={[]} count={4} />);
    expect(screen.getByRole('button', { name: /4 running/ })).toBeInTheDocument();
    rerender(
      <TooltipProvider>
        <MemoryRouter>
          <AgentsItem running={[]} count={null} />
        </MemoryRouter>
      </TooltipProvider>,
    );
    expect(screen.getByRole('button', { name: /— running/ })).toBeInTheDocument();
  });

  it('lists an agent the list does not know as an unnamed row that can still be stopped', () => {
    shell(
      <AgentsItem
        count={1}
        running={[
          {
            agentId: 'agt_x',
            mood: 'working',
            activity: 'Reading files',
            startedAt: Date.now() - 60_000,
            runId: 'run_1',
          },
        ]}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /1 running/ }));
    expect(screen.getByText('An agent')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Stop' })).toBeInTheDocument();
  });
});
