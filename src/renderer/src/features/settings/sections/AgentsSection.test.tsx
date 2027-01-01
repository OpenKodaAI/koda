import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { TooltipProvider } from '@/design-system/primitives';
import { setupSection, unfold } from './settings-test';
import { AgentsSection } from './AgentsSection';

async function open(prepare?: (h: Awaited<ReturnType<typeof setupSection>>) => void) {
  const h = await setupSection();
  prepare?.(h);
  h.show(
    <TooltipProvider>
      <AgentsSection />
    </TooltipProvider>,
  );
  return { ...h, user: userEvent.setup() };
}

describe('Settings → Agents (L26 §5.1)', () => {
  it('L10 §5.11: picks the lead, and says when the lead is paused', async () => {
    const h = await open(({ core }) => {
      core.state.settings.set('workspace.leadAgentId', core.state.agents[0]?.id);
    });
    const second = h.core.state.agents[1];
    if (second) await h.client.agents.pause({ id: second.id });
    const lead = await screen.findByRole('combobox', { name: 'Workspace lead' });
    await waitFor(() => expect(lead).toHaveTextContent(h.core.state.agents[0]?.name ?? '?'));
    await h.user.click(lead);
    await h.user.click(
      await screen.findByRole('option', { name: new RegExp(second?.name ?? '?') }),
    );
    await waitFor(() => expect(lead).toHaveTextContent(second?.name ?? '?'));
    expect(
      await screen.findByText(`${second?.name} is paused, so work for the lead waits.`),
    ).toBeInTheDocument();
    expect(h.callsTo('settings.set').map((call) => call.input)).toMatchObject([
      { key: 'workspace.leadAgentId', value: second?.id },
    ]);
  });

  it('saves the limits of runs and channels', async () => {
    const h = await open();
    const limit = await screen.findByRole('textbox', { name: 'Runs at the same time' });
    await h.user.clear(limit);
    await h.user.type(limit, '33{Enter}');
    expect(screen.getByRole('alert')).toHaveTextContent('from 1 to 32');
    await h.user.clear(limit);
    await h.user.type(limit, '4{Enter}');
    await unfold('Channel limits');
    const depth = screen.getByRole('textbox', { name: 'Levels of delegation' });
    await h.user.clear(depth);
    await h.user.type(depth, '1{Enter}');
    await h.user.click(screen.getByRole('radio', { name: 'Never' }));
    await waitFor(() =>
      expect(h.callsTo('settings.set').map((call) => call.input)).toMatchObject([
        { key: 'runs.globalLimit', value: 4 },
        { key: 'channels.maxDepth', value: 1 },
        { key: 'runs.autoResume', value: 'off' },
      ]),
    );
  });

  it('L10 §5.4: brings an archived agent back', async () => {
    const h = await open(({ core }) => {
      const last = core.state.agents.at(-1);
      if (last) last.state = 'archived';
    });
    const name = h.core.state.agents.at(-1)?.name ?? '?';
    await unfold('Archived agents');
    await h.user.click(await screen.findByRole('button', { name: `Bring back ${name}` }));
    expect(await screen.findByText('No agent is archived.')).toBeInTheDocument();
    expect(h.core.state.agents.at(-1)?.state).toBe('active');
  });
});
