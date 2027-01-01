import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { expect, it, vi } from 'vitest';
import { runCommand } from '@/services';
import { ProfilesGroup } from '../profiles/ProfilesGroup';
import { setupSection } from './settings-test';

it('R5448: a save of a Git identity keeps the address that another window wrote', async () => {
  Element.prototype.scrollIntoView ??= vi.fn();
  const h = await setupSection();
  h.show(
    <MemoryRouter>
      <ProfilesGroup />
    </MemoryRouter>,
  );
  const list = async () => await h.core.client.code.listGitProfiles({});
  await waitFor(() => expect(document.querySelector('[data-profile]')).not.toBeNull());
  const row = document.querySelector<HTMLElement>('[data-profile]');
  const id = row?.dataset['profile'];
  fireEvent.click(within(row as HTMLElement).getAllByRole('button')[0] as HTMLElement);
  const dialog = within(await screen.findByRole('dialog', { name: 'Edit profile' }));
  await runCommand('code.updateGitProfile', {
    id: id as never,
    patch: { authorEmail: 'elsewhere@example.com' },
  });
  fireEvent.change(dialog.getByRole('textbox', { name: 'Author name' }), {
    target: { value: 'Somebody Else' },
  });
  fireEvent.click(dialog.getByRole('button', { name: 'Save profile' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect((await list()).profiles.find((profile) => profile.id === id)).toMatchObject({
    authorName: 'Somebody Else',
    authorEmail: 'elsewhere@example.com',
  });
});
