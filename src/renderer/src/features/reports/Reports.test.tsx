import { act, fireEvent, screen, within } from '@testing-library/react';
import { KodaError } from '@koda/contracts/errors';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { useToasts } from '@/design-system/primitives';
import type { ProviderLimits, UsageReport } from '@/services';
import { setDataLayerForTests } from '@/services/data/runtime';
import { fixtureId } from '@/services/data/test-harness';
import { initI18n } from '@/shared/i18n';
import en from './i18n/en.json';
import ptBR from './i18n/pt-BR.json';
import { useReportsStore } from './lib/reports-store';
import { advance, mountReports, withTotals } from './reports-test-kit';

initI18n({ reports: { en, 'pt-BR': ptBR } }, 'en');
const initial = useReportsStore.getState();

const tab = async (name: string) => {
  fireEvent.mouseDown(screen.getByRole('tab', { name }));
  fireEvent.click(screen.getByRole('tab', { name }));
  await advance(800);
};
const budget =
  (over: Partial<UsageReport['budget']>) =>
  (report: UsageReport): UsageReport => ({ ...report, budget: { ...report.budget, ...over } });

// One fake clock for the file: Motion keeps a pending frame, which a swapped clock would lose.
beforeAll(() => vi.useFakeTimers({ shouldAdvanceTime: true }));
afterAll(() => vi.useRealTimers());
afterEach(() => {
  setDataLayerForTests(undefined);
  useReportsStore.setState(initial, true);
  useToasts.getState().dismiss();
});

describe('money that is not known (L21 §5.3, §9)', () => {
  it('shows an unknown amount as unknown, never as zero', async () => {
    await mountReports({
      'reports.usage': withTotals({ billedUsd: null, equivalentUsd: 0, unpricedRequests: 12 }),
    });
    expect(screen.getAllByText('12 calls without a price').length).toBeGreaterThan(0);
    const headline = screen.getAllByText('Billed').map((label) => label.nextSibling?.textContent);
    expect(headline).toContain('Unknown');
  });

  it('marks a partial amount and keeps the API price apart from the bill', async () => {
    await mountReports({
      'reports.usage': withTotals({ billedUsd: 10, equivalentUsd: 90, unpricedRequests: 1 }),
    });
    await advance(1_500);
    expect(screen.getAllByText(/≥ \$10\.00/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/^≥ \$90\.00 at API prices/).length).toBeGreaterThan(0);
    expect(screen.queryByText(/\$100\.00/)).toBeNull();
  });
});

describe('a period without work, and an answer that does not come', () => {
  it('says that there is no usage', async () => {
    await mountReports({}, 'live=off&seed=empty');
    expect(screen.getByText('No usage in this period')).toBeInTheDocument();
    expect(screen.queryByText(/\$/)).toBeNull();
  });

  it('shows the error of a slow report and reads it again', async () => {
    let fail = true;
    await mountReports({
      'reports.usage': (report: UsageReport) => {
        if (fail) throw new KodaError('usage.report_timeout');
        return report;
      },
    });
    await advance(60_000);
    expect(screen.getByRole('alert')).toHaveTextContent('The report took too long');
    fail = false;
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await advance(1_000);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByText('Usage over time')).toBeInTheDocument();
  });
});

describe('the monthly budget (guardrails.setBudget)', () => {
  it('says that there is not enough data for a projection', async () => {
    await mountReports({
      'reports.usage': budget({
        monthlyLimitUsd: 100,
        basis: 'billable',
        projected: { billedUsd: null, equivalentUsd: null },
      }),
    });
    expect(screen.getByText('Not enough data')).toBeInTheDocument();
  });

  it('offers only to set one when there is none', async () => {
    await mountReports({ 'reports.usage': budget({ monthlyLimitUsd: null }) });
    expect(screen.getByText('No monthly budget is set.')).toBeInTheDocument();
    expect(screen.queryByText('Projected this month')).toBeNull();
  });

  it('saves the limit in the Core and says why it refuses one', async () => {
    const harness = await mountReports();
    fireEvent.click(screen.getAllByRole('button', { name: /budget/i })[0]!);
    await advance(300);
    const dialog = screen.getByRole('dialog');
    const input = within(dialog).getByRole('textbox');
    fireEvent.change(input, { target: { value: '2000000' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await advance(300);
    expect(within(dialog).getByRole('alert')).toHaveTextContent('outside the allowed range');
    fireEvent.change(input, { target: { value: '800' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await advance(1_500);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect((await harness.client.reports.usage({ range: '30d' })).budget.monthlyLimitUsd).toBe(800);
    expect(screen.getAllByText(/of \$800/).length).toBeGreaterThan(0);
  });

  it('compares the whole workspace with the limit while a filter is on', async () => {
    const projectId = fixtureId('rep', 'acme-web');
    const inputs: unknown[] = [];
    await mountReports({
      'reports.usage': (report: UsageReport, input: unknown) => {
        inputs.push(input);
        return report;
      },
    });
    act(() => useReportsStore.getState().setFilter('projectId', projectId));
    await advance(1_000);
    expect(inputs).toContainEqual({ range: '30d', projectId });
    expect(inputs.filter((input) => !('projectId' in (input as object))).length).toBeGreaterThan(0);
  });
});

describe('sessions (reports.sessions, reports.sessionSteps)', () => {
  it('reads page by page and filters in the Core', async () => {
    const inputs: Record<string, unknown>[] = [];
    await mountReports({
      'reports.sessions': (page: unknown, input: Record<string, unknown>) => {
        inputs.push(input);
        return page;
      },
    });
    await tab('Sessions');
    await screen.findByRole('table');
    const rows = () => screen.getAllByRole('row').length;
    const before = rows();
    fireEvent.click(screen.getByRole('button', { name: 'Show more' }));
    await advance(500);
    expect(rows()).toBeGreaterThan(before);
    expect(inputs.some((input) => input.cursor)).toBe(true);
    fireEvent.click(screen.getByRole('radio', { name: 'Stopped' }));
    await advance(800);
    expect(inputs.at(-1)).toMatchObject({ status: 'stopped' });
  });

  it('shows the steps the Core kept and the work outside them on its own line', async () => {
    const harness = await mountReports();
    await tab('Sessions');
    const page = await harness.client.reports.sessions({ range: '30d' });
    const first = page.items[0]!;
    await screen.findByRole('table');
    fireEvent.click(within(screen.getByRole('table')).getAllByText(first.title)[0]!);
    await advance(600);
    const answer = await harness.client.reports.sessionSteps({ sessionId: first.id });
    const drawer = screen.getByRole('dialog');
    expect(within(drawer).getByText(`Steps · ${answer.steps.length}`)).toBeInTheDocument();
    expect(within(drawer).queryAllByText('Outside the steps')).toHaveLength(
      answer.overhead.requests > 0 ? 1 : 0,
    );
  });
});

describe('limits (reports.limits, usage.setAlertRule)', () => {
  it('says which window nobody reports and draws no meter for it', async () => {
    await mountReports({
      'reports.limits': (rows: ProviderLimits[]) =>
        rows.map((row) => ({
          ...row,
          history: {},
          windows: row.windows.map((window) => ({ ...window, used: null, resetsInSeconds: null })),
        })),
    });
    await tab('Limits');
    expect(screen.getAllByText('Usage not reported').length).toBeGreaterThan(0);
    expect(screen.queryByRole('meter')).toBeNull();
    expect(screen.queryByText(/0% used/)).toBeNull();
  });

  it('keeps the alert rule in the Core and gives the old one back when it is refused', async () => {
    let refuse = false;
    const harness = await mountReports({}, 'live=off', (path) =>
      refuse && path === 'usage.setAlertRule' ? new KodaError('usage.not_found') : undefined,
    );
    await tab('Limits');
    const toggle = () => screen.getAllByRole('switch')[0]!;
    const was = toggle().getAttribute('aria-checked');
    fireEvent.click(toggle());
    await advance(500);
    expect(toggle()).not.toHaveAttribute('aria-checked', was);
    const rules = async () =>
      (await harness.client.reports.limits({})).map((row) => row.rule.enabled);
    const kept = await rules();
    refuse = true;
    fireEvent.click(toggle());
    await advance(500);
    expect(screen.getByRole('alert')).toHaveTextContent('no longer exists');
    expect(await rules()).toEqual(kept);
  });
});

describe('the export (reports.export)', () => {
  it('saves the file of the Core and tells when it is not whole', async () => {
    const saved = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const url = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:koda');
    await mountReports({
      'reports.export': (answer: { value: object }) => ({
        ...answer,
        value: { ...answer.value, truncated: true },
      }),
    });
    const trigger = screen.getByRole('button', { name: /export/i });
    fireEvent.keyDown(trigger, { key: 'Enter' });
    await advance(300);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Export as CSV' }));
    await vi.waitFor(() => expect(url).toHaveBeenCalledOnce());
    expect(saved).toHaveBeenCalledOnce();
    const toast = useToasts.getState().toasts.at(-1);
    expect(toast?.title).toContain('koda-usage-30d.csv');
    expect(toast?.description).toContain('already deleted');
  });
});
