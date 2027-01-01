import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { it, expect, vi } from 'vitest';
import type { Conversation } from '@/domain';
import { runtimeScreen } from './runtime-test';
import { ApprovalWarning, SessionWarning, SidebarWarning } from './SessionWarning';

const conversationId = 'cnv_01JABCDEFG0123456789ABCDEF';
const conversation: Conversation & { notEnforced: string[] } = {
  id: conversationId,
  kind: 'session',
  agentIds: [],
  title: 'Example',
  preview: '',
  unread: 0,
  updatedAt: '2026-01-01T00:00:00Z',
  notEnforced: ['scope'],
};
const active = {
  id: 'ses_01JABCDEFG0123456789ABCDEF',
  conversationId,
  status: 'active',
  notEnforced: ['scope', 'egress'],
} as const;
const closed = {
  ...active,
  id: 'ses_01JABCDEFG0123456789ABCDEG',
  status: 'closed',
  notEnforced: [],
} as const;
it('L05 AC 32: header and approval stay marked on the relevant session only, cleared by the Core on revocation', async () => {
  const list = vi
    .fn()
    .mockReturnValueOnce([closed, active])
    .mockReturnValue([closed, { ...active, notEnforced: [] }]);
  const h = runtimeScreen({ 'sessions.list': list });
  h.show(
    <>
      <SessionWarning conversationId={conversationId} sessionId={active.id} header={conversation} />
      <ApprovalWarning approval={{ conversationId, sessionId: active.id }} />
      <ApprovalWarning approval={{ conversationId, sessionId: closed.id }} />
    </>,
  );
  await waitFor(() => expect(screen.getAllByText('Not enforced by Koda')).toHaveLength(2));
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Not enforced by Koda' }));
  expect(await screen.findByText('Network access')).toBeVisible();
  expect(screen.getByText('File and folder boundaries')).toBeVisible();
  await user.keyboard('{Escape}');
  expect(screen.getByRole('button', { name: 'Not enforced by Koda' })).toBeInTheDocument();
  await h.layer.cache.prefetch('sessions.list', { conversationId });
  await waitFor(() => expect(screen.queryByText('Not enforced by Koda')).toBeNull());
});
it('L05 AC 32: the sidebar uses the existing projection with no per-row query', () => {
  const list = vi.fn();
  const h = runtimeScreen({ 'sessions.list': list }, 'pt-BR');
  h.show(
    <>
      <SidebarWarning row={conversation} />
      <SidebarWarning row={{ ...conversation, notEnforced: [] } as Conversation} />
    </>,
  );
  expect(screen.getByRole('img', { name: 'Sem garantia do Koda' })).toBeVisible();
  expect(list).not.toHaveBeenCalled();
});
