import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { it, expect } from 'vitest';
import { DataLayerProvider } from '@/services';
import { codePeer, exampleRepo } from '@/services/data/code-test-peer';
import { IssueDrawer } from './IssueDrawer';

it('L20 §9: a deep link reads its own issue and a route change cannot reuse its link or comment count', async () => {
  const calls: number[] = [];
  const peer = codePeer({
    assignIssue: async () => {
      throw new Error('Unexpected issue assignment');
    },
    getIssue: async ({ number }) => {
      calls.push(number);
      return {
        repoId: exampleRepo.id,
        number,
        title: 'Issue ' + number,
        body: 'Body ' + number,
        author: 'Author',
        labels: [],
        createdAt: '2026-01-01T00:00:00Z',
        source: 'gitlab',
        state: 'open',
        comments: [],
        ...(number === 23 ? {} : { assignmentAvailable: number === 42 }),
        ...(number === 23 ? { url: 'https://git.example.org/issue/23', commentCount: 3 } : {}),
      };
    },
  });
  const tree = (number: number) => (
    <MemoryRouter>
      <DataLayerProvider layer={peer.layer}>
        <IssueDrawer repo={exampleRepo} number={number} onClose={() => undefined} />
      </DataLayerProvider>
    </MemoryRouter>
  );
  try {
    const view = render(tree(23));
    expect(await screen.findByRole('link', { name: 'issues.openInBrowser' })).toHaveAttribute(
      'href',
      'https://git.example.org/issue/23',
    );
    expect(screen.getByText('issues.partial')).toBeTruthy();
    expect(screen.getByText('issues.unavailable')).toBeVisible();
    expect(screen.getByRole('button', { name: 'issues.assign' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'trees.new' })).toBeEnabled();
    view.rerender(tree(42));
    await waitFor(() => expect(screen.getByText('Body 42')).toBeTruthy());
    expect(screen.queryByRole('link', { name: 'issues.openInBrowser' })).toBeNull();
    expect(screen.queryByText('issues.partial')).toBeNull();
    expect(screen.queryByText('issues.unavailable')).toBeNull();
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'issues.assign' })).toBeEnabled(),
    );
    expect(screen.getByRole('button', { name: 'trees.new' })).toBeEnabled();
    view.rerender(tree(43));
    await screen.findByText('Body 43');
    expect(screen.getByRole('button', { name: 'issues.assign' })).toBeDisabled();
    expect(screen.getByText('issues.unavailable')).toBeVisible();
    expect(screen.getByRole('button', { name: 'trees.new' })).toBeEnabled();
    expect(calls).toEqual([23, 42, 43]);
  } finally {
    peer.layer.dispose();
    peer.core.dispose();
  }
});
