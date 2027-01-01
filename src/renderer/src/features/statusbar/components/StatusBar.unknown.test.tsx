import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StatusSnapshotEntity } from '@/services';
import { setDataLayerForTests } from '@/services/data/runtime';
import { fixtureId } from '@/services/data/test-harness';
import { initI18n } from '@/shared/i18n';
import { createDates } from '@/shared/lib/dates';

const { moment } = createDates({ locale: 'en' });
import * as live from '@/shared/live';
import en from '../i18n/en.json';
import ptBR from '../i18n/pt-BR.json';
import { advance, mountFixedBar, openSystem } from './status-test-kit';

vi.mock('@/shared/live', { spy: true });
initI18n({ statusbar: { en, 'pt-BR': ptBR } }, 'en');

const MB = 1_024 ** 2;
const at = (ms = 0) => new Date(live.clockNow() + ms).toISOString();
const limits = (
  over: Partial<StatusSnapshotEntity['usage'][number]>,
): StatusSnapshotEntity['usage'][number] => ({
  providerId: 'prv_01J00000000000000000000001',
  brand: 'anthropic',
  name: 'Claude Code',
  state: 'reported',
  windows: [{ id: '5h', label: '5-hour', used: 0.42, resetsAt: at(7_200_000), observedAt: at() }],
  ...over,
});
const day = (over: Partial<StatusSnapshotEntity['today']>): StatusSnapshotEntity['today'] => ({
  inputTokens: 900,
  outputTokens: 100,
  cachedTokens: 0,
  requests: 3,
  cliTurns: 0,
  unpricedRequests: 0,
  estimatedRequests: 0,
  topModels: [],
  ...over,
});
const open = async (name: RegExp) => {
  fireEvent.click(await screen.findByRole('button', { name }));
  await advance(300);
};

beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }));
afterEach(() => {
  setDataLayerForTests(undefined);
  vi.mocked(live.clockNow).mockReset();
  vi.useRealTimers();
});

describe('what the bar does not know (L22 §5.1, §6)', () => {
  it('L22 AC 33: shows an old sample as unknown with its time', async () => {
    const sampledAt = at();
    const sample = {
      memoryBytes: 500 * MB,
      cpuPercent: 4,
      processes: [{ category: 'core' as const, bytes: 500 * MB, count: 1, cpuPercent: 4 }],
      sampledAt,
    };
    vi.mocked(live.clockNow).mockImplementation(() => Date.parse(sampledAt) + 45_000);
    const { patch } = await mountFixedBar(sample);
    await openSystem();
    const item = () => screen.getByRole('button', { name: /^Memory/ });
    expect(item()).toHaveTextContent('500 MB');
    vi.mocked(live.clockNow).mockImplementation(() => Date.parse(sampledAt) + 46_000);
    await patch({ needsYou: 1 });
    await advance(1_000);
    expect(item()).toHaveTextContent('—');
    expect(item()).not.toHaveTextContent('500 MB');
    const note = `Not measured since ${moment(sampledAt, new Date(Date.parse(sampledAt) + 46_000))}`;
    expect(item()).toHaveAccessibleDescription(note);
    fireEvent.click(item());
    await advance(300);
    // The hidden description of the row, then the line of its details.
    expect(within(screen.getByRole('dialog')).getAllByText(note).at(-1)).toBeVisible();
  });

  it('shows a dash for memory and ports that this system cannot measure', async () => {
    await mountFixedBar({
      memoryBytes: null,
      cpuPercent: null,
      processes: null,
      sampledAt: null,
      ports: null,
    });
    await openSystem();
    for (const name of [/^Memory/, /ports$/]) {
      const item = screen.getByRole('button', { name });
      expect(item).toHaveTextContent('—');
      expect(item).toHaveAccessibleDescription('Not available on this system');
    }
  });

  it('leaves out what does not exist here: no host, no port, nothing to synchronize', async () => {
    await mountFixedBar({
      hostsOnline: null,
      hostsTotal: null,
      ports: [],
      sync: 'none',
      syncDetail: { lastSuccessAt: null, failing: 0, jobs: [] },
    });
    await openSystem();
    expect(screen.queryByRole('button', { name: /hosts/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /ports$/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Sync/ })).toBeNull();
  });

  it('shows unknown money as a dash and a partial sum with its mark', async () => {
    const { patch } = await mountFixedBar({
      todayTokens: 1_000,
      todayCostUsd: null,
      todayEquivalentUsd: 0,
      today: day({ unpricedRequests: 3 }),
    });
    const today = () => screen.getByRole('button', { name: /Today/ });
    expect(today()).toHaveTextContent('—');
    expect(today()).not.toHaveTextContent('$');
    await patch({ todayCostUsd: 1.5, today: day({ unpricedRequests: 1 }) });
    await advance(1_000);
    expect(today()).toHaveTextContent('≥$1.50');
    expect(within(today()).getByText(/At least/)).toHaveClass('sr-only');
  });

  it('keeps subscription work at API prices on its own line, and names hosts that are away', async () => {
    await mountFixedBar({
      todayCostUsd: 0,
      todayEquivalentUsd: 3.2,
      today: day({ cliTurns: 2 }),
      autonomousHosts: [
        {
          hostId: 'hst_1',
          name: 'build-box',
          state: 'running-on-its-own',
          installed: 2,
          lastSyncAt: at(-3_600_000),
          leaseEndsAt: null,
        },
      ],
    });
    expect(screen.getByRole('button', { name: /Today/ })).toHaveTextContent('$0.00');
    await open(/Today/);
    expect(screen.getByText('$3.20 at API prices (estimate)')).toBeInTheDocument();
    expect(screen.getByText('2 CLI turns')).toBeInTheDocument();
    expect(screen.getByText(/Does not include work on build-box/)).toBeInTheDocument();
  });
});

describe('usage chips (L22 §5.5)', () => {
  it('shows "?" and no bar for a CLI that reports no limits', async () => {
    await mountFixedBar({ usage: [limits({ state: 'unknown', windows: [] })] });
    const chip = screen.getByRole('button', { name: /Claude Code usage/ });
    expect(chip).toHaveTextContent('?');
    expect(chip).not.toHaveTextContent('%');
    expect(within(chip).queryByRole('meter')).toBeNull();
    await open(/Claude Code usage/);
    const popover = screen.getByRole('dialog');
    expect(within(popover).getByText(/does not report its usage limits/)).toBeInTheDocument();
    expect(within(popover).getByRole('button', { name: 'Manage providers' })).toBeInTheDocument();
  });

  it('shows the values of a stale chip with the time they were read, and refreshes them', async () => {
    const readAt = at(-3_600_000);
    const window = limits({}).windows[0]!;
    const { harness } = await mountFixedBar({
      usage: [limits({ state: 'stale', windows: [{ ...window, observedAt: readAt }] })],
    });
    expect(screen.getByRole('button', { name: /Claude Code usage/ })).toHaveTextContent('42%');
    await open(/Claude Code usage/);
    expect(screen.getAllByText(`As of ${moment(readAt, new Date(at()))}`).length).toBeGreaterThan(
      0,
    );
    const refresh = vi.spyOn(harness.layer, 'runCommand');
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await advance(300);
    expect(refresh).toHaveBeenCalledWith(
      'providers.refreshUsage',
      { connectionId: 'prv_01J00000000000000000000001' },
      expect.anything(),
    );
  });

  it('R4676: a stale chip and an old sample from another day say which day', async () => {
    const days = at(-3 * 86_400_000);
    const window = limits({}).windows[0]!;
    await mountFixedBar({
      usage: [limits({ state: 'stale', windows: [{ ...window, observedAt: days }] })],
      memoryBytes: 500 * MB,
      sampledAt: days,
    });
    const day = new Date(days).toLocaleDateString('en', { month: 'short', day: 'numeric' });
    const chip = screen.getByRole('button', { name: /Claude Code usage/ });
    expect(chip).toHaveAccessibleDescription(expect.stringContaining(`As of ${day}, `));
    await open(/Claude Code usage/);
    const popover = screen.getByRole('dialog');
    expect(
      within(popover).getByText((text) => text.startsWith(`As of ${day}, `)),
    ).toBeInTheDocument();
    fireEvent.keyDown(popover, { key: 'Escape' });
    await advance(300);
    await openSystem();
    expect(screen.getByRole('button', { name: /^Memory/ })).toHaveAccessibleDescription(
      expect.stringContaining(`Not measured since ${day}, `),
    );
  });
});

describe('synchronization (L22 §5.6)', () => {
  const detail: StatusSnapshotEntity['syncDetail'] = {
    lastSuccessAt: '2026-07-20T09:00:00.000Z',
    failing: 1,
    jobs: [
      { kind: 'forge', state: 'failing', lastSuccessAt: '2026-07-20T09:00:00.000Z' },
      { kind: 'knowledge', state: 'idle', lastSuccessAt: null },
    ],
  };

  it('says how many jobs fail and which, and starts them again', async () => {
    const { harness } = await mountFixedBar({ sync: 'synced', syncDetail: detail });
    await openSystem();
    await open(/^Sync: Up to date, 1 failing$/);
    const popover = screen.getByRole('dialog');
    expect(within(popover).getByText('Pull requests and checks').closest('li')).toHaveTextContent(
      '1 failing',
    );
    expect(within(popover).getByText('Knowledge sources').closest('li')).toHaveTextContent('never');
    const run = vi.spyOn(harness.layer, 'runCommand');
    fireEvent.click(within(popover).getByRole('button', { name: 'Sync now' }));
    await advance(300);
    expect(run).toHaveBeenCalledWith('status.syncNow', {}, expect.anything());
  });

  it('says that this computer is offline', async () => {
    await mountFixedBar({ sync: 'offline', syncDetail: { ...detail, failing: 0 } });
    expect(
      screen.getByRole('button', { name: 'System: something needs a look' }),
    ).toBeInTheDocument();
    await openSystem();
    expect(screen.getByRole('button', { name: 'Sync: Offline' })).toBeInTheDocument();
  });
});

const STUDIO = fixtureId('hst', 'mac-mini');

describe('the popovers of the machine', () => {
  it('asks for a sample every 2 s only while Memory is open, and lists parts and processes', async () => {
    const { harness } = await mountFixedBar({});
    const run = vi.spyOn(harness.layer, 'runCommand');
    const details = () =>
      run.mock.calls
        .filter(([path]) => path === 'status.setVisibility')
        .map(([, input]) => (input as { detail?: unknown }).detail);
    await openSystem();
    await open(/^Memory/);
    expect(details()).toEqual(['memory']);
    const popover = screen.getByRole('dialog');
    expect(within(popover).getByRole('heading', { name: 'Memory' })).toBeInTheDocument();
    expect(
      within(popover).getByRole('row', { name: /Agent runtime 3 processes 9%/ }),
    ).toBeVisible();
    // R4677: a purpose has its text, and an executable keeps its name.
    expect(await within(popover).findByText('Koda Core')).toBeInTheDocument();
    // The rows of the machine hold this list.
    const largest = within(popover)
      .getAllByRole('listitem')
      .filter((row) => row.parentElement?.closest('li'));
    const names = ['Window', 'Koda Core', 'Agent runtime', 'Agent runtime', 'Koda app', 'node'];
    expect(largest.map((row) => row.firstChild?.textContent)).toEqual(names);
    fireEvent.keyDown(popover, { key: 'Escape' });
    await waitFor(() => expect(details()).toEqual(['memory', null]));
  });

  it('opens a listed port and says when it closed meanwhile', async () => {
    const { harness } = await mountFixedBar({
      ports: [
        { port: 3_000, label: 'web', pid: null, hostId: null },
        { port: 3_000, label: 'studio · web', pid: null, hostId: STUDIO },
        { port: 4_999, label: 'gone', pid: null, hostId: null },
      ],
    });
    const run = vi.spyOn(harness.layer, 'runCommand');
    await openSystem();
    await open(/^3 ports/);
    expect(await screen.findByText('mac-mini:3000')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Open port 3000' }));
    await advance(300);
    expect(run).toHaveBeenCalledWith('status.openPort', { port: 3_000 }, expect.anything());
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Open port mac-mini:3000' }));
    await advance(300);
    expect(run).toHaveBeenLastCalledWith(
      'status.openPort',
      { port: 3_000, hostId: STUDIO },
      expect.anything(),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Open port 4999' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('This port is no longer open.');
  });

  it('dims the last values while the Core does not answer', async () => {
    const { harness } = await mountFixedBar({});
    const side = () => screen.getByRole('button', { name: /Today/ }).closest('.transition-opacity');
    expect(side()).not.toHaveClass('opacity-60');
    harness.transport.close();
    await advance(200);
    expect(side()).toHaveClass('opacity-60');
    expect(screen.getByRole('button', { name: /Today/ })).toHaveTextContent('tok');
  });
});

describe('counts are the ones of the snapshot, not of a page (adv-m3 #7, #8)', () => {
  it('says how many more wait than the list has rows', async () => {
    await mountFixedBar({ needsYou: 51 }, 'live=off&seed=empty');
    await open(/^51 need you/);
    expect(await screen.findByText('51 more in the inbox')).toBeInTheDocument();
  });
});
