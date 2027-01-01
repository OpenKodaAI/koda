import { act, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { Agent } from '@/domain';
import { useAgentLiveStore } from '@/shared/agents';
import { initI18n } from '@/shared/i18n';
import en from '../i18n/en.json';
import ptBR from '../i18n/pt-BR.json';
import { AgentStatusLine } from './AgentStatusLine';

initI18n({ agents: { en, 'pt-BR': ptBR } }, 'en');

const agent = { id: 'nova', name: 'Nova', mood: 'idle', workingCount: 0 } as unknown as Agent;

afterEach(() => useAgentLiveStore.getState().reset());

describe('AgentStatusLine', () => {
  it('shows how many runs work now once the live feed says so (adv-m3 #1)', () => {
    render(<AgentStatusLine agent={agent} />);
    expect(screen.queryByText(/tasks? running/)).toBeNull();
    act(() => useAgentLiveStore.getState().setLive(agent.id, { mood: 'working', workingCount: 2 }));
    expect(screen.getByText('2 tasks running')).toBeInTheDocument();
  });

  it('names the state of a busy agent that told no activity (R5800)', () => {
    render(<AgentStatusLine agent={{ ...agent, mood: 'working' }} />);
    expect(screen.getByText('Working')).toBeInTheDocument();
  });

  it('says that a paused agent is paused, whatever it did before', () => {
    render(<AgentStatusLine agent={{ ...agent, mood: 'working', state: 'paused' } as Agent} />);
    expect(screen.getByText('Paused')).toBeInTheDocument();
    expect(screen.queryByText('Working')).toBeNull();
  });
});
