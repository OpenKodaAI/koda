import { fireEvent, screen, waitFor } from '@testing-library/react';
import { it, expect } from 'vitest';
import { wrapClient } from '@/services/data/test-harness';
import { GeneralSection } from './GeneralSection';
import { setupSection } from './settings-test';

it('L26 AC 22 holds earlier write paths and full access for a decision on each value', async () => {
  const h = await setupSection();
  await h.client.settings.importLegacy({
    settings: {
      permissionMode: 'full-access',
      worktreePath: '/old/worktrees',
      launchAtLogin: true,
    },
  });
  h.show(<GeneralSection />);
  expect(await screen.findByText('/old/worktrees')).toBeInTheDocument();
  expect(h.callsTo('settings.set')).toHaveLength(0);
  fireEvent.click(screen.getByRole('button', { name: 'Dismiss Create worktrees in' }));
  await waitFor(() => expect(screen.queryByText('/old/worktrees')).not.toBeInTheDocument());
  expect(h.callsTo('settings.dismissLegacyReview')[0]?.input).toMatchObject({
    keys: ['git.worktreePath'],
  });
  fireEvent.click(screen.getByRole('button', { name: 'Apply Default permission mode' }));
  await waitFor(() =>
    expect(screen.queryByText('Settings from an earlier version')).not.toBeInTheDocument(),
  );
  expect(h.callsTo('settings.set')[0]?.input).toMatchObject({
    key: 'permissionMode',
    value: 'full-access',
  });
});
it('keeps a rejected path visible for dismissal', async () => {
  const h = await setupSection({
    client: (core) =>
      wrapClient(core.client, (path, call) =>
        path === 'settings.set'
          ? async () => {
              throw new Error('refused');
            }
          : call,
      ),
  });
  await h.client.settings.importLegacy({ settings: { workspaceFolder: '/old/output' } });
  h.show(<GeneralSection />);
  fireEvent.click(await screen.findByRole('button', { name: 'Apply Workspace folder' }));
  await screen.findByRole('alert');
  expect(screen.getByText('/old/output')).toBeInTheDocument();
  expect(h.callsTo('settings.dismissLegacyReview')).toHaveLength(0);
});
