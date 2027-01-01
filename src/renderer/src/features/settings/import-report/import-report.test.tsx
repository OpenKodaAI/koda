import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router';
import { beforeEach, describe, expect, it } from 'vitest';
import { MOCK_PASSPHRASE } from '@/services/data/test-harness';
import { setupSection } from '../sections/settings-test';
import { groupsOf } from './groups';
import { forgetShownReport, ImportReportNotice } from './ImportReportNotice';
import { ImportReportRow } from './ImportReportRow';

const Where = () => <output data-testid="where">{useLocation().pathname}</output>;
const TITLE = 'Imported. Check what was turned off';

async function open(params: string) {
  const h = await setupSection({ params });
  const view = h.show(
    <MemoryRouter>
      <ImportReportNotice />
      <Where />
    </MemoryRouter>,
  );
  return { ...h, view };
}

beforeEach(() => forgetShownReport());

describe('what an import turned off (L02 §5.10, §9, R5557)', () => {
  it('shows it once, by name, with the way to each', async () => {
    const h = await open('live=off&imported=1');
    const dialog = await screen.findByRole('dialog', { name: TITLE });
    const hosts = (
      await h.client.hosts.list({ includeArchived: true, includeHidden: true })
    ).filter(({ id }) => id !== 'hst_local');
    expect(await within(dialog).findByText(hosts[0]!.name)).toBeVisible();
    expect(within(dialog).getByText('/Users/ana/Projects/checkout')).toBeVisible();
    expect(within(dialog).getByText(/^Permissions of an agent: /)).toBeVisible();
    expect(within(dialog).getByText('1 device has to be paired again.')).toBeVisible();
    expect(dialog.textContent).not.toMatch(/\b(aut|hst|agt|prv)_/);

    const automations = within(dialog)
      .getByText(/Automation or routine paused/)
      .closest('li')!;
    fireEvent.click(within(automations).getByRole('link', { name: 'Open' }));
    expect(screen.getByTestId('where')).toHaveTextContent('/automations');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    h.view.unmount();
    h.show(
      <MemoryRouter>
        <ImportReportNotice />
      </MemoryRouter>,
    );
    await h.client.storage.lastImportReport({});
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('names the settings that an import did not take, each with its page', async () => {
    await open('live=off&imported=1');
    const dialog = await screen.findByRole('dialog', { name: TITLE });
    const row = (name: string) => within(dialog).getByText(name).closest('li')!;
    expect(row('Send crash reports')).toHaveTextContent(/^Setting not taken from the archive/);
    fireEvent.click(within(row('Send crash reports')).getByRole('link', { name: 'Open' }));
    expect(screen.getByTestId('where')).toHaveTextContent('/settings/privacy');
  });

  it('says that the folder of this computer is used', async () => {
    await open('live=off&imported=1');
    const dialog = await screen.findByRole('dialog', { name: TITLE });
    const row = within(dialog).getByText('Workspace folder').closest('li')!;
    expect(row).toHaveTextContent('Koda uses what was set here, or the default');
  });

  it('waits until the vault is open', async () => {
    const h = await open('live=off&imported=1&vault=locked');
    await h.client.storage.lastImportReport({});
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByRole('dialog')).toBeNull();
    await h.client.vault.unlock({ passphrase: MOCK_PASSPHRASE });
    expect(await screen.findByRole('dialog', { name: TITLE })).toBeVisible();
  });

  it('stays in Settings, and is not there without an import', async () => {
    const without = await setupSection();
    const { unmount } = without.show(<ImportReportRow />);
    await without.client.storage.lastImportReport({});
    expect(screen.queryByText('Last import or restore')).toBeNull();
    unmount();
    const h = await setupSection({ params: 'live=off&imported=1' });
    h.show(
      <MemoryRouter>
        <ImportReportRow />
      </MemoryRouter>,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'View' }));
    expect(await screen.findByRole('dialog', { name: TITLE })).toBeVisible();
  });

  it('puts rows of one message and place together, and says which permission went back', () => {
    const row = (kind: string, id: string, label: string) => ({
      ...{ kind, id, labelKey: `storage.import.${label}` },
    });
    const groups = groupsOf({
      ...{ source: 'import', importedAt: '2026-12-30T10:00:00.000Z', endpoints: [] },
      devicesRevoked: 0,
      disabled: [
        row('agents', 'agt_1', 'covered_reset'),
        row('budgets', 'bud_1', 'covered_reset'),
        row('agents', 'agt_2', 'covered_reset'),
        row('job', 'job_1', 'job_removed'),
        row('settings', 'remote.enabled', 'setting_reset'),
        row('settings', 'remote.port', 'setting_reset'),
        row('settings', 'updates.channel', 'setting_reset'),
      ],
    });
    expect(groups.map(({ table, to, items }) => [table, to, items.length])).toEqual([
      ['agents', '/agents', 2],
      ['budgets', '/settings/safety', 1],
      [undefined, undefined, 1],
      [undefined, '/settings/remote', 2],
      [undefined, '/settings/about', 1],
    ]);
  });
});
