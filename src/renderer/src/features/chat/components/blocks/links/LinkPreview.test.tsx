import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@/design-system/primitives';
import type { MessageBlock } from '@/domain';
import { DataLayerProvider } from '@/services';
import { setDataLayerForTests } from '@/services/data/runtime';
import { createHarness, wrapClient, type Harness } from '@/services/data/test-harness';
import { initI18n } from '@/shared/i18n';
import { ChatContext, type ChatContextValue } from '../../chat-context';
import { AgentBlocks } from '../../transcript/AgentBlocks';
import { BlockRenderer } from '../BlockRenderer';
import { ImageTaintContext } from '../media/RemoteImage';

initI18n({}, 'en');

const chat: ChatContextValue = {
  conversation: {
    id: 'cnv_a',
    kind: 'dm',
    title: 'Test',
    agentIds: ['agt_a'],
    preview: '',
    unread: 0,
    updatedAt: '2026-12-07T10:00:00Z',
  },
  agents: [],
  references: [],
  members: [],
  commands: [],
  providers: [],
  files: [],
  agentById: () => undefined,
  agentHref: () => undefined,
};
const messageId = 'msg_01JM0CK0000000000000000001';
const url = 'https://example.com/post';
const bare = { url, site: 'example.com', title: url };
const remoteImage = { url: 'https://img.example.com/a.png', host: 'img.example.com' };
const result = {
  value: { ...bare, title: 'A preview', description: 'An excerpt', remoteImage },
  changeSeq: 0,
};
const request = vi.fn<(input: unknown) => Promise<unknown>>();
let harness: Harness;

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  request.mockReset().mockResolvedValue(result);
  harness = createHarness({
    target: 'web',
    params: 'live=off',
    client: ({ client }) =>
      wrapClient(client, (path, call) => (path === 'links.preview' ? request : call)),
  });
  setDataLayerForTests(harness.layer);
});
afterEach(() => {
  setDataLayerForTests(undefined);
  vi.useRealTimers();
});

const settle = () => act(() => vi.advanceTimersByTimeAsync(500));
const show = (block: MessageBlock, owner?: string) => (
  <TooltipProvider>
    <DataLayerProvider layer={harness.layer}>
      <ImageTaintContext value="tainted">
        {owner ? (
          <ChatContext value={chat}>
            <AgentBlocks
              streaming={false}
              message={{
                id: owner,
                author: { kind: 'agent', agentId: 'agt_a' },
                conversationId: chat.conversation.id,
                createdAt: chat.conversation.updatedAt,
                blocks: [block],
              }}
            />
          </ChatContext>
        ) : (
          <BlockRenderer block={block} context={{ conversationId: chat.conversation.id }} />
        )}
      </ImageTaintContext>
    </DataLayerProvider>
  </TooltipProvider>
);

it('L03 AC 14: requests one page on click and leaves the image of a tainted message behind a separate click', async () => {
  await harness.client.media.addHost({ host: remoteImage.host });
  const { container } = render(show({ type: 'link', ...bare }, messageId));
  await settle();
  expect(request).not.toHaveBeenCalled();
  expect(container.querySelector('img')).toBeNull();
  const action = screen.getByRole('button', { name: 'Show preview' });
  expect(action.closest('a')).toBeNull();
  fireEvent.click(action);
  await settle();
  expect(request).toHaveBeenCalledOnce();
  expect(request.mock.calls[0]?.[0]).toMatchObject({ url, messageId });
  expect(screen.getByRole('link', { name: result.value.title })).toHaveAttribute('href', url);
  expect(screen.getByText(result.value.description)).toBeInTheDocument();
  expect(screen.getByText('Load image from img.example.com')).toBeInTheDocument();
  expect(container.querySelector('img')).toBeNull();
  expect(harness.callsTo('media.allowOnce')).toHaveLength(0);
  expect(harness.callsTo('media.addHost')).toHaveLength(1);
  fireEvent.click(screen.getByRole('button', { name: 'Load once' }));
  await settle();
  expect(harness.callsTo('media.allowOnce')[0]?.input).toMatchObject({ url: remoteImage.url });
  expect(container.querySelector('img')?.src).toMatch(/^koda-img:\/\/proxy\//);
});

it('L03 AC 14: keeps compact row actions outside the link and never grants an image host with a page request', async () => {
  const { container } = render(show({ type: 'links', links: [bare] }));
  fireEvent.click(screen.getByRole('button', { name: 'Show preview' }));
  await settle();
  expect(request.mock.calls[0]?.[0]).not.toHaveProperty('messageId');
  const thumb = screen.getByRole('button', { name: 'Load image from img.example.com' });
  expect(thumb.closest('a')).toBeNull();
  fireEvent.click(thumb);
  expect(screen.getByRole('button', { name: 'Load once' })).toBeVisible();
  expect(container.querySelector('img')).toBeNull();
  expect(harness.callsTo('media.allowOnce')).toHaveLength(0);
  expect(harness.callsTo('media.addHost')).toHaveLength(0);
});

it('offers a retry after failure and never fetches a preview already supplied by the Core', async () => {
  request.mockRejectedValueOnce(new Error('unavailable'));
  const { rerender } = render(show({ type: 'link', ...bare }));
  fireEvent.click(screen.getByRole('button', { name: 'Show preview' }));
  await settle();
  expect(screen.getByRole('status')).toHaveTextContent('Could not load the preview');
  fireEvent.click(screen.getByRole('button', { name: 'Show preview' }));
  await settle();
  expect(screen.getByText(result.value.description)).toBeVisible();
  rerender(show({ type: 'link', ...result.value }, messageId));
  await settle();
  expect(screen.queryByRole('button', { name: 'Show preview' })).toBeNull();
  expect(request).toHaveBeenCalledTimes(2);
});

it('does not apply a late preview to a different message with the same URL', async () => {
  request.mockImplementationOnce(
    () => new Promise((resolve) => setTimeout(() => resolve(result), 800)),
  );
  const { rerender } = render(show({ type: 'link', ...bare }, messageId));
  fireEvent.click(screen.getByRole('button', { name: 'Show preview' }));
  await settle();
  expect(screen.getByRole('button', { name: 'Show preview' })).toBeDisabled();
  rerender(show({ type: 'link', ...bare }, 'msg_01JM0CK0000000000000000002'));
  await settle();
  expect(screen.queryByText(result.value.description)).toBeNull();
  expect(screen.getByRole('button', { name: 'Show preview' })).toBeEnabled();
  expect(request).toHaveBeenCalledOnce();
});

it('never requests a preview for a local file or a link containing credentials', async () => {
  const links = ['file:///tmp/a', 'https://user@example.com/x'].map((url) => ({ ...bare, url }));
  render(show({ type: 'links', links }));
  await settle();
  expect(screen.queryByRole('button', { name: 'Show preview' })).toBeNull();
  expect(request).not.toHaveBeenCalled();
});

it('L03 §5.8: typed chat cards and list rows navigate internally and never request previews', async () => {
  const id = '01JF0000000000000000000000';
  const saved = { url: 'koda://chat/cnv_' + id, title: 'Saved chat', site: 'Koda' };
  const denied = { ...saved, url: 'koda://run/delete', title: 'No command' };
  const view = render(show({ type: 'link', ...saved }));
  const check = () => {
    const link = screen.getByRole('link', { name: /Saved chat/ });
    expect(link).toHaveAttribute('href', '#/chat/cnv_' + id);
    expect(link).not.toHaveAttribute('target');
    expect(screen.queryByRole('button', { name: 'Show preview' })).toBeNull();
  };
  check();
  view.rerender(show({ type: 'links', links: [saved, denied] }));
  check();
  expect(screen.queryByRole('link', { name: /No command/ })).toBeNull();
  await settle();
  expect(request).not.toHaveBeenCalled();
});
