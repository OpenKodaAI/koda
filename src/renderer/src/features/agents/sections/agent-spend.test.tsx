import { act, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { TooltipProvider } from '@/design-system/primitives';
import { DataLayerProvider, loadAgentView, loadAgentViews } from '@/services';
import { setDataLayerForTests } from '@/services/data/runtime';
import { createHarness, wrapClient } from '@/services/data/test-harness';
import { initI18n } from '@/shared/i18n';
import en from '../i18n/en.json';
import ptBR from '../i18n/pt-BR.json';
import { TeamPanel } from '../list/TeamPanel';
import { DraftProvider } from '../store/draft-context';
import { createDraftStore } from '../store/draft-store';
import { OverviewSection } from './OverviewSection';

initI18n({ agents: { en, 'pt-BR': ptBR } }, 'en');

type Answer = Record<string, unknown>;

/** Both agent screens on the mock Core, with some facts of an answer changed. */
async function mount(screenOf: 'agent' | 'team', path: string, over: (answer: Answer) => Answer) {
  const harness = createHarness({
    target: 'web',
    client: (core) =>
      wrapClient(core.client, (called, call) =>
        called === path
          ? async (input, options) => over((await call(input, options)) as Answer)
          : call,
      ),
  });
  setDataLayerForTests(harness.layer);
  // The editor reads the whole agent, not its row in the list.
  const [row] = await loadAgentViews();
  const agent = await loadAgentView(row!.id);
  render(
    <TooltipProvider>
      <DataLayerProvider layer={harness.layer}>
        <MemoryRouter>
          {screenOf === 'team' ? (
            <TeamPanel />
          ) : (
            <DraftProvider store={createDraftStore(agent!)}>
              <OverviewSection onSelectSection={() => undefined} />
            </DraftProvider>
          )}
        </MemoryRouter>
      </DataLayerProvider>
    </TooltipProvider>,
  );
  await act(() => new Promise((resolve) => setTimeout(resolve, 200)));
}

/** The whole tile of a label. The name of a tile may sit beside its icon, one level deeper. */
const cost = (label: string) => {
  const text = screen.getByText(label);
  return (text.closest('[data-stat-label]') ?? text).closest('div')?.textContent;
};

afterEach(() => setDataLayerForTests(undefined));

describe('spend on the agent screens (usage.agentStats, L21 §5.3, §9)', () => {
  const stats = (over: Answer) => () => ({
    tokensThisWeek: 812,
    billedThisWeekUsd: 0,
    equivalentThisWeekUsd: 0,
    costPartial: false,
    tokensByDay: [0, 0, 0, 0, 0, 0, 812],
    ...over,
  });

  it('shows the API price of subscription work apart from the bill', async () => {
    await mount('agent', 'usage.agentStats', stats({ equivalentThisWeekUsd: 12.5 }));
    expect(cost(en.overview.cost)).toBe('Cost this week$0.00$12.50 at API prices (estimate)');
    expect(screen.getByText('812')).toBeInTheDocument();
    expect(screen.getByLabelText(en.overview.tokensTrend)).toBeInTheDocument();
  });

  it('L10 §5.6.3: shows what the agent wrote and finished as the Core counts it', async () => {
    const figures = { messages: 0, tasksDone: 9_041 };
    await mount('agent', 'agents.get', (agent) => ({ ...agent, stats: figures }));
    expect(cost(en.overview.messages)).toBe(`${en.overview.messages}0`);
    expect(cost(en.overview.tasksDone)).toBe(`${en.overview.tasksDone}9041`);
  });

  it('marks a sum that misses prices, and an unknown amount is not zero', async () => {
    await mount('agent', 'usage.agentStats', stats({ billedThisWeekUsd: 3, costPartial: true }));
    expect(cost(en.overview.cost)).toBe('Cost this week≥ $3.00');
  });

  it('has a dash for an unknown amount', async () => {
    await mount(
      'agent',
      'usage.agentStats',
      stats({ billedThisWeekUsd: null, equivalentThisWeekUsd: null, costPartial: true }),
    );
    expect(cost(en.overview.cost)).toBe(`Cost this week—${en.cost.equivalentUnknown}`);
  });

  it('sums the team in the Core, with the same marks', async () => {
    await mount('team', 'reports.usage', (report) => ({
      ...report,
      totals: {
        ...(report.totals as Answer),
        tokens: 900,
        billedUsd: 2,
        equivalentUsd: 8,
        unpricedRequests: 1,
      },
    }));
    expect(cost(en.team.tokens)).toContain('900');
    expect(cost(en.team.cost)).toBe('Cost this week≥ $2.00≥ $8.00 at API prices (estimate)');
  });
});
