import {
  act,
  render,
  renderHook,
  screen,
  fireEvent,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { toast, useToasts } from '@/design-system/primitives';
import { DataLayerProvider, storageJobSucceeded } from '@/services';
import { setDataLayerForTests } from '@/services/data/runtime';
import { createHarness, type Harness } from '@/services/data/test-harness';
import { initI18n } from '@/shared/i18n';
import { formatBytes } from '@/shared/lib/format';
import en from '../i18n/en.json';
import pt from '../i18n/pt-BR.json';
import { useStorageJob } from './BackupSettings';
import { PrivacySection } from './PrivacySection';

initI18n({ settings: { en, 'pt-BR': pt } }, 'en');
let harness: Harness;
const flush = () => act(() => vi.advanceTimersByTimeAsync(250));
beforeEach(async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  harness = createHarness({ target: 'web', params: 'live=off' });
  setDataLayerForTests(harness.layer);
  render(
    <DataLayerProvider layer={harness.layer}>
      <PrivacySection />
    </DataLayerProvider>,
  );
  await flush();
});
afterEach(() => {
  toast.dismiss();
  setDataLayerForTests(undefined);
  vi.useRealTimers();
});

describe('Privacy and data (L26 §5.6)', () => {
  it('uses the actual directory and byte total reported by the connected Core', async () => {
    const stats = await harness.client.app.storageStats({});
    expect(screen.getByText(stats.dataDir)).toBeInTheDocument();
    expect(screen.getByText(formatBytes(stats.totalBytes))).toBeInTheDocument();
    expect(screen.queryByText('486 MB')).not.toBeInTheDocument();
  });
  it('L02 §7: says next to the data folder what is encrypted and what the person can do', () => {
    expect(screen.getByText(/encrypts only keys and secrets\. .*disk encryption/)).toBeVisible();
  });
  it('shows a default prefix and can revoke it from every window', async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Images that load without asking' }));
    const button = screen.getByRole('button', { name: /remove avatars.githubusercontent.com/i });
    expect(screen.getByText('avatars.githubusercontent.com/u/')).toBeInTheDocument();
    fireEvent.click(button);
    await flush();
    expect(harness.callsTo('media.removeHost')[0]?.input).toMatchObject({
      host: 'avatars.githubusercontent.com',
    });
    expect(screen.queryByText('avatars.githubusercontent.com/u/')).not.toBeInTheDocument();
  });
  it('exports only through the Core save picker', async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Export' }));
    await flush();
    expect(harness.callsTo('storage.export')[0]?.input).toMatchObject({
      destination: { pick: true },
      includeWorkspaceFiles: false,
    });
  });
  it('L02 §5.10: says how many files an export had to leave out', async () => {
    // The mock has no save dialog, so its job is that of a backup.
    const { storageJobs } = harness.core.state;
    const { value } = await harness.client.storage.backup({});
    storageJobs.set(value.jobId, {
      status: 'done',
      progress: { done: 2, total: 9, phase: 'left_out' },
    });
    const { result } = renderHook(() => useStorageJob('Your data is ready'));
    await act(() => result.current.follow(value.jobId));
    expect(useToasts.getState().toasts.at(-1)).toMatchObject({
      tone: 'warning',
      title: 'Your data is ready',
      description: '2 files are not in it, because they are damaged or could not be read.',
    });
  });
  it('only reports a successful backup after following the job and lists the new backup', async () => {
    expect(screen.getByText('No backups yet')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Back up now' }));
    await flush();
    expect(harness.callsTo('storage.backup')).toHaveLength(1);
    expect(harness.callsTo('jobs.watch')).toHaveLength(1);
    expect(useToasts.getState().toasts.at(-1)).toMatchObject({
      tone: 'success',
      title: 'Backup saved',
    });
    expect(screen.getByRole('button', { name: 'Restore' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Delete backup' })).toBeInTheDocument();
  });

  it.each(['failed', 'cancelled', 'dead'] as const)(
    'does not report a %s job as complete',
    async (status) => {
      const id = 'job_01JM0CK0000000000000000001';
      harness.core.state.storageJobs.set(id, { status, progress: null });
      await expect(storageJobSucceeded(id)).resolves.toBe(false);
    },
  );

  it('L26 AC 14: deleting everything requires the typed confirmation, with workspace files excluded by default', async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Delete all data' }));
    const dialog = within(await screen.findByRole('dialog'));
    const submit = dialog.getByRole('button', { name: 'Delete all data' });
    expect(submit).toBeDisabled();
    expect(dialog.getByRole('checkbox')).not.toBeChecked();
    expect(harness.callsTo('storage.wipe')).toHaveLength(0);
    fireEvent.change(dialog.getByRole('textbox'), { target: { value: 'DELETE' } });
    // The hosts of the person are asked first.
    await waitFor(() => expect(submit).toBeEnabled());
    fireEvent.click(submit);
    await flush();
    expect(harness.callsTo('storage.wipe')[0]?.input).toMatchObject({
      confirm: 'delete-all',
      alsoWorkspaceFiles: false,
    });
  });
});
