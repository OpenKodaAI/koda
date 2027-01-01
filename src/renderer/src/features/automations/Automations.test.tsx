import { fireEvent, screen, within } from '@testing-library/react';
import { KodaError } from '@koda/contracts/errors';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { useToasts } from '@/design-system/primitives';
import type { CoreAutomation, CoreAutomationDetail, CoreAutomationRun } from '@/services';
import { setDataLayerForTests } from '@/services/data/runtime';
import { fixtureId } from '@/services/data/test-harness';
import { initI18n } from '@/shared/i18n';
import { advance, mountScreen, type MountOptions } from '@/testing/mount-screen';
import { AutomationDetailPage } from './components/AutomationDetailPage';
import { AutomationsPage } from './components/AutomationsPage';
import en from './i18n/en.json';
import ptBR from './i18n/pt-BR.json';
import { useAutomationsView } from './store/view-store';

initI18n({ automations: { en, 'pt-BR': ptBR } }, 'en');
const initial = useAutomationsView.getState();

const list = (options?: MountOptions) => mountScreen(<AutomationsPage />, options);
const aut = (n: number) => fixtureId('aut', `auto-${n}`);
const detail = (id: string, options: MountOptions = {}) =>
  mountScreen(<AutomationDetailPage />, {
    at: `/automations/${id}`,
    route: '/automations/:automationId',
    ...options,
  });
const toasts = () => useToasts.getState().toasts.map((toast) => toast.title);
const page =
  (change: (row: CoreAutomation, index: number) => CoreAutomation) =>
  (answer: { items: CoreAutomation[] }) => ({ ...answer, items: answer.items.map(change) });

beforeAll(() => vi.useFakeTimers({ shouldAdvanceTime: true }));
afterAll(() => vi.useRealTimers());
afterEach(() => {
  setDataLayerForTests(undefined);
  useAutomationsView.setState(initial, true);
  useToasts.getState().dismiss();
});

describe('the list', () => {
  it('shows what the Core counts and plans, and no figure of its own', async () => {
    const harness = await list({
      answers: {
        'automations.overview': () => ({ active: 3, runsThisWeek: 41, missedWhileOff: false }),
        'automations.upcoming': () => [],
      },
    });
    expect(screen.getAllByRole('switch')).toHaveLength(8);
    await advance(1_500);
    expect(screen.getByText('41')).toBeInTheDocument();
    expect(screen.getByText('Success rate').nextSibling).toHaveTextContent('—');
    expect(screen.getByText(/Nothing scheduled/)).toBeInTheDocument();
    expect(harness.callsTo('automations.previewSchedule')).toHaveLength(0);
  });

  it('L18 §5.4: says when a scheduled time passed while Koda was off, and where to change that', async () => {
    await list({
      answers: {
        'automations.overview': () => ({ active: 1, runsThisWeek: 0, missedWhileOff: true }),
      },
    });
    expect(screen.getByText(/A scheduled time passed while Koda was not running/)).toBeVisible();
    expect(screen.getByRole('link', { name: 'Keep Koda running' })).toHaveAttribute(
      'href',
      '/settings/automations',
    );
  });

  it('gives the reason of a pause and does not start text that nobody here has read', async () => {
    await list({
      answers: {
        'automations.list': page((row, index) =>
          index < 2
            ? { ...row, enabled: false, pausedReason: index ? 'import' : 'needs-confirmation' }
            : row,
        ),
      },
    });
    expect(screen.getByText('To review')).toBeInTheDocument();
    expect(screen.getByText('Imported')).toBeInTheDocument();
    const [first, second] = screen.getAllByRole('switch');
    expect(first).toBeDisabled();
    expect(second).toBeDisabled();
  });

  it('puts the switch back when the Core refuses', async () => {
    await list({
      refusal: (path) =>
        path === 'automations.setEnabled' ? new KodaError('agent.archived') : undefined,
    });
    const toggle = screen.getAllByRole('switch').find((one) => one.ariaChecked === 'true')!;
    fireEvent.click(toggle);
    await advance(800);
    expect(toggle).toBeChecked();
  });

  it('says so when the list does not come, and loads it on Retry', async () => {
    let broken = true;
    await list({
      refusal: (path) =>
        broken && path === 'automations.list' ? new KodaError('core.internal') : undefined,
    });
    await advance(20_000);
    expect(screen.getByRole('alert')).toHaveTextContent('Automations could not be loaded');
    broken = false;
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await advance(1_000);
    expect(screen.getAllByRole('switch')).toHaveLength(8);
  });

  it('says that it is coming when the Core does not serve it', async () => {
    await list({ missing: ['automations.list'] });
    expect(screen.getByText(/coming soon/i)).toBeInTheDocument();
  });

  it('offers the templates in an empty workspace, and says that an agent is missing', async () => {
    await list({ params: 'live=off&seed=empty' });
    expect(screen.getByText('Nothing is automated yet')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Weekly report' }));
    await advance(800);
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText('Choose the agent that runs it')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Create automation' })).toBeDisabled();
  });

  it('creates one from a template and opens it; a refusal keeps the draft', async () => {
    let refused = true;
    const harness = await list({
      route: '/',
      refusal: (path) =>
        refused && path === 'automations.create' ? new KodaError('vault.locked') : undefined,
    });
    fireEvent.click(screen.getByRole('button', { name: 'New automation' }));
    await advance(400);
    fireEvent.click(screen.getByRole('button', { name: /^Weekly report/ }));
    await advance(400);
    const create = () => screen.getByRole('button', { name: 'Create automation' });
    fireEvent.click(create());
    await advance(800);
    refused = false;
    fireEvent.click(create());
    await advance(800);
    expect(harness.callsTo('automations.create')[0]?.input).toMatchObject({
      name: 'Weekly report',
      trigger: { kind: 'schedule', cron: '0 8 * * 1' },
    });
    expect(screen.getByText('elsewhere')).toBeInTheDocument();
  });
});

describe('one automation', () => {
  it('names what is missing at an address that has none', async () => {
    await detail('nothing-here');
    expect(screen.getByText('Automation not found')).toBeInTheDocument();
  });

  it('saves only the changed field, and keeps the draft when the Core refuses', async () => {
    let refused = true;
    const harness = await detail(aut(1), {
      refusal: (path) =>
        refused && path === 'automations.update'
          ? new KodaError('automation.limit_reached')
          : undefined,
    });
    const name = screen.getByLabelText('Name');
    fireEvent.change(name, { target: { value: 'Renamed' } });
    fireEvent.click(screen.getByRole('button', { name: /Save changes/ }));
    await advance(800);
    expect(name).toHaveValue('Renamed');
    refused = false;
    fireEvent.click(screen.getByRole('button', { name: /Save changes/ }));
    await advance(1_200);
    expect(harness.callsTo('automations.update').at(-1)?.input).toMatchObject({
      id: aut(1),
      patch: { name: 'Renamed' },
    });
    expect(screen.getByRole('heading', { name: 'Renamed' })).toBeInTheDocument();
    expect(toasts()).toContain('Changes saved');
    await advance(1_000);
    expect(screen.queryByRole('button', { name: /Save changes/ })).toBeNull();
  });

  it('keeps billed money and the API price apart, and an unknown cost unknown', async () => {
    const run = (over: Partial<CoreAutomationRun>): CoreAutomationRun => ({
      id: 'arn_x',
      automationId: aut(1) as 'aut_x',
      cause: 'catch-up',
      status: 'success',
      startedAt: '2026-12-10T12:00:00.000Z',
      endedAt: '2026-12-10T12:00:12.000Z',
      durationSeconds: 12,
      summary: '<b>done</b>',
      tokens: 100,
      billedUsd: null,
      equivalentUsd: 0.42,
      origin: 'local',
      ...over,
    });
    await detail(aut(1), {
      answers: {
        'automations.runs': () => ({
          items: [
            run({ conversationId: 'cnv_1', sessionId: 'ses_1' }),
            run({ id: 'arn_y', status: 'skipped', skipReason: 'missed', missedCount: 4 }),
            run({ id: 'arn_z', status: 'queued' }),
          ],
          nextCursor: null,
        }),
      },
    });
    expect(screen.getByText('4 runs missed while Koda was off')).toBeInTheDocument();
    expect(screen.getByText('Waiting to run')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Stop run' })).toBeInTheDocument();
    fireEvent.click(screen.getByText('<b>done</b>'));
    await advance(400);
    expect(screen.getByText('Cost unknown')).toBeInTheDocument();
    expect(screen.getByText(/≈ \$0\.42 at API prices/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Open conversation/ })).toHaveAttribute(
      'href',
      '/chat/cnv_1?session=ses_1',
    );
  });

  it('starts the next run without the notes of the last one', async () => {
    const harness = await detail(aut(1));
    fireEvent.click(screen.getByRole('button', { name: 'Start fresh' }));
    await advance(400);
    expect(harness.callsTo('automations.update')[0]?.input).toMatchObject({
      patch: { resetHandoff: true },
    });
    expect(toasts()).toContain('The next run starts without earlier notes');
  });

  it('shows the whole text of an agent before the person makes it their own', async () => {
    const text = 'Read every page.\nThen write to the team.';
    const harness = await detail(aut(1), {
      answers: {
        'automations.get': (answer: CoreAutomationDetail) => ({
          ...answer,
          author: 'agent',
          prompt: text,
          enabled: false,
          pausedReason: 'needs-confirmation',
          trigger: {
            kind: 'webhook',
            label: '',
            scheme: 'koda',
            filter: 'action:opened',
            payloadIsRequest: false,
            overlap: 'queue',
          },
        }),
      },
    });
    expect(screen.getByText('Waiting for your review')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Review and confirm' }));
    await advance(400);
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveTextContent('Read every page. Then write to the team.');
    expect(dialog).toHaveTextContent('action:opened');
    expect(dialog).toHaveTextContent(/Anyone who can reach this event source/);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm as mine' }));
    await advance(400);
    expect(harness.callsTo('automations.update')[0]?.input).toMatchObject({
      patch: { confirmAuthor: true },
    });
  });
});

it('opens the automation of a demo link, which names it by its slug', async () => {
  await detail('auto-1');
  expect(screen.queryByText('Automation not found')).toBeNull();
  expect(screen.getByRole('heading', { level: 1 })).not.toHaveTextContent('Automations');
});
