import { act, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { TooltipProvider } from '@/design-system/primitives';
import type { Agent } from '@/domain';
import { useAgentLiveStore } from '@/shared/agents';
import { initI18n } from '@/shared/i18n';
import en from '../i18n/en.json';
import ptBR from '../i18n/pt-BR.json';
import { CurrentActivity } from './CurrentActivity';

initI18n({ agents: { en, 'pt-BR': ptBR } }, 'en');

const agent = {
  id: 'nova',
  name: 'Nova',
  mood: 'idle',
  mascot: { seed: 's', shape: 'circle', hue: 'coral', accessory: 'none' },
  routines: [],
  workingCount: 0,
} as unknown as Agent;

afterEach(() => useAgentLiveStore.getState().reset());

describe('CurrentActivity working count (adv-m3 #1)', () => {
  it('shows how many runs work now once the live feed says so', () => {
    render(
      <MemoryRouter>
        <TooltipProvider>
          <CurrentActivity agent={agent} onSelectSection={() => undefined} />
        </TooltipProvider>
      </MemoryRouter>,
    );
    expect(screen.queryByText(/tasks? running/)).toBeNull();
    act(() => useAgentLiveStore.getState().setLive(agent.id, { mood: 'working', workingCount: 2 }));
    expect(screen.getByText('2 tasks running')).toBeInTheDocument();
  });
});

describe('CurrentActivity says the same as the header of the page (R5800)', () => {
  const show = (mood: Agent['mood']) =>
    render(
      <MemoryRouter>
        <TooltipProvider>
          <CurrentActivity agent={{ ...agent, mood }} onSelectSection={() => undefined} />
        </TooltipProvider>
      </MemoryRouter>,
    );

  it('names the state of a busy agent that told no activity', () => {
    show('working');
    expect(screen.getByText('Working')).toBeInTheDocument();
    expect(screen.queryByText(/is free/)).toBeNull();
  });

  it('is free only when idle', () => {
    show('idle');
    expect(screen.getByText(/is free/)).toBeInTheDocument();
  });
});
