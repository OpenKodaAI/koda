import { fireEvent, screen, waitFor } from '@testing-library/react';
import { expect, it } from 'vitest';
import { setupSection } from '../sections/settings-test';
import { TrustedFoldersGroup } from './TrustedFoldersGroup';

it('L03 §5.13 (R5557): lists the trusted folders and stops trusting one', async () => {
  const h = await setupSection();
  await h.client.folders.trust({ path: '/srv/checkout' });
  await h.client.folders.trust({ path: '/srv/shop' });
  h.show(<TrustedFoldersGroup />);
  expect(await screen.findByText('/srv/checkout')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Stop trusting /srv/checkout' }));
  await waitFor(() => expect(screen.queryByText('/srv/checkout')).toBeNull());
  expect(screen.getByText('/srv/shop')).toBeVisible();
  expect((await h.client.folders.list({})).items.map(({ path }) => path)).toEqual(['/srv/shop']);
  fireEvent.click(screen.getByRole('button', { name: 'Stop trusting /srv/shop' }));
  expect(
    await screen.findByText('No folder outside the workspace folder is trusted.'),
  ).toBeVisible();
});
