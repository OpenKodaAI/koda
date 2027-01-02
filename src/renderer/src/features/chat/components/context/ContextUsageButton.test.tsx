import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { Conversation } from '@/domain';
import { TooltipProvider } from '@/design-system/primitives';
import { setDataLayerForTests } from '@/services/data/runtime';
import type { OutputOf } from '@/services';
import { KodaError } from '@koda/contracts/errors';
import { createHarness, fixtureId, wrapClient, type Harness } from '@/services/data/test-harness';
import { initI18n } from '@/shared/i18n';
import en from '../../i18n/en.json';
import ptBR from '../../i18n/pt-BR.json';
import { seedChat, selectNativeChat } from '../../store/chat-fixtures';
import { resetChatStore, useChatStore } from '../../store/chat-store';
import { ChatContext, type ChatContextValue } from '../chat-context';
import { SystemMessage } from '../transcript/SystemMessage';
import { ContextUsageButton } from './ContextUsageButton';

initI18n({ chat: { en, 'pt-BR': ptBR } }, 'en');

const conversation: Conversation = {
  id: fixtureId('cnv', 'dm-nova'),
  kind: 'channel',
  title: 'launch',
  agentIds: [],
  preview: '',
  updatedAt: '2026-12-10T10:00:00Z',
  unread: 0,
};

const context = (value: Partial<ChatContextValue> = {}): ChatContextValue => ({
  conversation,
  agents: [],
  references: [],
  members: [],
  agentById: () => undefined,
  commands: [],
  providers: [],
  files: [],
  agentHref: () => undefined,
  ...value,
});

const renderButton = (value?: Partial<ChatContextValue>) =>
  render(
    <TooltipProvider>
      <ChatContext value={context(value)}>
        <ContextUsageButton />
      </ChatContext>
    </TooltipProvider>,
  );

const reported: OutputOf<'context.usage'> = {
  usedTokens: 624000,
  limitTokens: 1_000_000,
  source: 'provider',
  canCompact: true,
  pendingCompaction: false,
  bufferTokens: 45000,
  autoCompactAt: 'auto',
  categories: [
    { id: 'messages', tokens: 400000 },
    { id: 'system', tokens: 224000 },
  ],
};
let h: Harness;

async function start(value?: Partial<typeof reported>, error?: KodaError) {
  h = createHarness({
    target: 'web',
    client: (core) =>
      wrapClient(core.client, (path, call) => {
        if (path !== 'context.usage' || !value) return call;
        return async () => {
          if (error) throw error;
          return { ...reported, ...value };
        };
      }),
  });
  setDataLayerForTests(h.layer);
  seedChat(conversation.id);
  if (!value) await selectNativeChat(h, conversation.id);
  renderButton();
}
const trigger = () => screen.findByRole('button', { name: /of context used/ });

describe('ContextUsageButton', () => {
  afterEach(() => {
    setDataLayerForTests(undefined);
    h.layer.dispose();
    h.core.dispose();
  });
  beforeEach(resetChatStore);

  it('L07 §9: opens a provider breakdown and includes the omitted pin count', async () => {
    await start({ dropped: [{ id: 'memory', count: 2, tokens: 70 }] });
    const button = await trigger();
    expect(button).toHaveAccessibleName(/62% of context used · 624K of 1M/);
    fireEvent.click(button);
    expect(screen.getByRole('heading', { name: 'Context' })).toBeInTheDocument();
    expect(screen.getByRole('img', { name: /Messages/ })).toBeInTheDocument();
    expect(screen.getByText('Auto-compact reserve')).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: 'Auto-compact' })).toBeChecked();
    expect(screen.getByRole('button', { name: 'Compact now' })).toBeEnabled();
    expect(screen.getByText('Reported by the provider')).toBeVisible();
    expect(screen.getByText('2 pinned memories left out')).toBeVisible();
  });
  it('L07 §9: reflects runtime totals without fabricating categories or controls', async () => {
    await start({ source: 'runtime', managedBy: 'CLI', categories: [], canCompact: false });
    const button = await trigger();
    expect(button).toHaveAccessibleName(/62% of context used/);
    fireEvent.click(button);
    expect(screen.getByText('Managed by CLI')).toBeVisible();
    expect(screen.queryByRole('switch')).toBeNull();
    expect(screen.queryByRole('img')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Compact now' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Clear conversation' })).toBeEnabled();
  });
  it('L07 §9: never substitutes a baseline when a runtime cannot report usage', async () => {
    await start({
      source: 'unknown',
      usedTokens: null,
      managedBy: 'CLI',
      canCompact: false,
      categories: [],
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Context usage unavailable' }));
    // An unknown share is said in words where the ring is explained, never as a number.
    expect(screen.getByText('Context usage unavailable')).toBeVisible();
    expect(screen.getByText('Managed by CLI')).toBeVisible();
    expect(screen.queryByText(/of context used/)).toBeNull();
  });
  it('L07 AC 20: runtime compaction can be available without counters, categories or an auto threshold', async () => {
    await start({
      source: 'unknown',
      usedTokens: null,
      managedBy: 'codex',
      canCompact: true,
      categories: [],
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Context usage unavailable' }));
    expect(screen.queryByRole('switch')).toBeNull();
    expect(screen.queryByText(/of context used/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Compact now' })).toBeEnabled();
  });
  it('L07 §9: labels estimates and pending work, respects the Core capability and hides the threshold when off', async () => {
    await start({
      source: 'estimate',
      pendingCompaction: true,
      canCompact: false,
      autoCompactAt: 'off',
    });
    fireEvent.click(await trigger());
    expect(screen.getByText('Estimated usage')).toBeVisible();
    expect(
      screen.getByText('Older messages will be summarised before the next reply.'),
    ).toBeVisible();
    expect(screen.getByRole('button', { name: 'Compact now' })).toBeDisabled();
    expect(screen.queryByRole('combobox', { name: 'Compact at' })).toBeNull();
  });
  it('L07 §9: changing the threshold writes through to the Core, also on web', async () => {
    await start();
    fireEvent.click(await trigger());
    fireEvent.click(screen.getByRole('switch', { name: 'Auto-compact' }));
    await waitFor(() =>
      expect(h.callsTo('conversations.update').at(-1)?.input).toMatchObject({
        id: conversation.id,
        autoCompact: 'off',
      }),
    );
    await waitFor(async () =>
      expect(
        (await h.client.context.usage({ conversationId: fixtureId('cnv', 'dm-nova') }))
          .autoCompactAt,
      ).toBe('off'),
    );
    await waitFor(() => expect(screen.queryByRole('combobox', { name: 'Compact at' })).toBeNull());
  });
  it('L07 §9: compact requests real work without a local token adjustment', async () => {
    await start();
    fireEvent.click(await trigger());
    fireEvent.click(screen.getByRole('button', { name: 'Compact now' }));
    await waitFor(() =>
      expect(h.callsTo('context.compact').at(-1)?.input).toMatchObject({
        conversationId: conversation.id,
      }),
    );
  });
  it.each([
    ['context_pruned', 'Older tool results were shortened.', false],
    ['context_truncated', 'Older messages were omitted from the context.', false],
    ['context_compacted', 'Conversation compacted', true],
  ] as const)('L07 §9: %s discloses only the available action', async (key, title, link) => {
    await start({});
    render(
      <ChatContext value={context()}>
        <SystemMessage
          message={{
            id: 'message',
            conversationId: conversation.id,
            author: { kind: 'system' },
            createdAt: conversation.updatedAt,
            blocks: [],
            notice: {
              kind: 'run',
              key: 'run.notice.' + key,
              compactionId: fixtureId('cmp', 'sample'),
            },
          }}
        />
      </ChatContext>,
    );
    expect(screen.getByText(title)).toBeVisible();
    expect(!!screen.queryByRole('button', { name: 'View summary' })).toBe(link);
    expect(h.callsTo('context.summary')).toHaveLength(0);
  });
  it('L07 §9: read errors offer a retry and keep invented counts out of the control', async () => {
    await start({}, new KodaError('conversation.not_found'));
    const retry = await screen.findByRole('button', { name: 'Retry context usage' });
    expect(screen.queryByRole('button', { name: /of context used/ })).toBeNull();
    expect(useChatStore.getState().chats[conversation.id]?.draft).toBe('');
    fireEvent.click(retry);
  });
});
