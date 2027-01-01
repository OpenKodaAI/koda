import { fireEvent, screen, waitFor } from '@testing-library/react';
import { it, expect } from 'vitest';
import { formatBytes } from '@/shared/lib/format';
import { wrapClient } from '@/services/data/test-harness';
import { PrivacySection } from './PrivacySection';
import { setupSection, unfold } from './settings-test';
it('counts workspace bytes again only after a terminal recount and reports the actual freed bytes', async () => {
  const h = await setupSection({
    client: (core) =>
      wrapClient(core.client, (path, call) =>
        path === 'storage.clearCache'
          ? async () => ({ value: { freedBytes: 8192 }, changeSeq: 0 })
          : call,
      ),
  });
  h.show(<PrivacySection />);
  await unfold('Maintenance');
  fireEvent.click(await screen.findByRole('button', { name: 'Recount storage' }));
  await waitFor(() => expect(h.callsTo('jobs.watch')).toHaveLength(1));
  await waitFor(() => expect(h.callsTo('app.storageStats').length).toBeGreaterThan(1));
  fireEvent.click(screen.getByRole('button', { name: 'Clear cache' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Clear agent caches' }));
  await screen.findByText('Freed ' + formatBytes(8192));
});
it('offers a retry after a failed recount without reporting success', async () => {
  const h = await setupSection({
    client: (core) =>
      wrapClient(core.client, (path, call) =>
        path === 'jobs.watch'
          ? async () =>
              (async function* () {
                yield { type: 'snapshot', value: { status: 'failed' } };
              })()
          : call,
      ),
  });
  h.show(<PrivacySection />);
  await unfold('Maintenance');
  fireEvent.click(await screen.findByRole('button', { name: 'Recount storage' }));
  await screen.findByText(/Couldn’t recount storage/);
  expect(h.callsTo('storage.recount')).toHaveLength(1);
});
