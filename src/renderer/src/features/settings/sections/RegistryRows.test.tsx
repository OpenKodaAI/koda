import { fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it } from 'vitest';
import { runCommand } from '@/services';
import { HostsSection } from './HostsSection';
import { ProviderRequests } from './ProviderRequests';
import { DataLimits } from './privacy/DataLimits';
import { setupSection, unfold } from './settings-test';

const saved = (h: Awaited<ReturnType<typeof setupSection>>) =>
  h.callsTo('settings.set').map(({ input }) => {
    const { key, value } = input as { key: string; value: unknown };
    return [key, value];
  });

async function change(name: string, value: string) {
  const field = await screen.findByRole('textbox', { name });
  fireEvent.change(field, { target: { value } });
  fireEvent.blur(field);
}

it('L26 §5.1: the time limits of the hosts are saved, and one out of range is not sent', async () => {
  const h = await setupSection();
  h.show(<HostsSection />);
  await unfold('Time limits of hosts');
  expect(await screen.findByRole('textbox', { name: 'Pause runs on a host after' })).toHaveValue(
    '24',
  );
  await change('Pause runs on a host after', '169');
  expect(screen.getByText('Enter a number from 1 to 168.')).toBeVisible();
  expect(saved(h)).toEqual([]);
  await change('Pause runs on a host after', '48');
  await waitFor(() => expect(saved(h)).toEqual([['hosts.maxOfflineHours', 48]]));
});

it('L26 §5.1: the retries can be turned off and the test limit can be raised', async () => {
  const h = await setupSection();
  h.show(<ProviderRequests />);
  await unfold('Requests to providers');
  await change('Retries', '0');
  await waitFor(() => expect(saved(h)).toEqual([['providers.maxRetries', 0]]));
  await change('Connection test limit', '60');
  await waitFor(() => expect(saved(h)).toHaveLength(2));
  expect(saved(h)[1]).toEqual(['providers.testTimeoutSeconds', 60]);
});

it('L26 §5.1: the workspace gets a limit and loses it, and the online list can be off', async () => {
  const h = await setupSection();
  const user = userEvent.setup();
  h.show(<DataLimits />);
  const limit = await screen.findByRole('combobox', { name: 'Workspace storage limit' });
  expect(limit).toHaveTextContent('No limit');
  await user.click(limit);
  await user.click(await screen.findByRole('option', { name: '50 GB' }));
  await waitFor(() => expect(limit).toHaveTextContent('50 GB'));
  await user.click(limit);
  await user.click(await screen.findByRole('option', { name: 'No limit' }));
  await user.click(screen.getByRole('switch', { name: 'Refresh the model list online' }));
  await waitFor(() =>
    expect(saved(h)).toEqual([
      ['storage.workspaceLimitBytes', 50 * 1024 ** 3],
      ['storage.workspaceLimitBytes', null],
      ['catalogue.networkRefresh', false],
    ]),
  );
});

it('L26 §5.1: a limit that is not in the list is shown as it is', async () => {
  const h = await setupSection();
  await runCommand('settings.set', {
    key: 'storage.workspaceLimitBytes',
    value: 3 * 1024 ** 3,
  });
  h.show(<DataLimits />);
  expect(
    await screen.findByRole('combobox', { name: 'Workspace storage limit' }),
  ).toHaveTextContent('3 GB');
});
