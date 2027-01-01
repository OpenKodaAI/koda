import { render, screen } from '@testing-library/react';
import { it, expect, vi } from 'vitest';
import { useBlobUrl } from '@/services/use-blob-url';
import { AuthorAvatar } from './AuthorAvatar';

vi.mock('../hooks/use-agents', () => ({
  useAgents: () => ({ byName: new Map(), byId: new Map() }),
}));
vi.mock('../hooks/use-profile-faces', () => ({
  useProfileFaces: () =>
    new Map([['work', { name: 'Alice Cooper', avatarUrl: 'koda-blob://blb_avatar' }]]),
}));
vi.mock('@/services/use-blob-url', () => ({ useBlobUrl: vi.fn() }));

it('L30 AC 27: Git account faces show initials until the local blob resolver grants a URL', () => {
  vi.mocked(useBlobUrl).mockReturnValue({ status: 'loading' });
  const avatar = <AuthorAvatar author={{ kind: 'human', name: 'work' }} />;
  const { rerender } = render(avatar);
  expect(screen.getByText('AC')).toBeTruthy();
  expect(useBlobUrl).toHaveBeenCalledWith('koda-blob://blb_avatar');
  vi.mocked(useBlobUrl).mockReturnValue({ status: 'ready', url: 'blob:resolved' });
  rerender(<AuthorAvatar author={{ kind: 'human', name: 'work' }} />);
  expect(
    screen.getByRole('img', { name: 'Alice Cooper' }).querySelector('img')?.getAttribute('src'),
  ).toBe('blob:resolved');
});
