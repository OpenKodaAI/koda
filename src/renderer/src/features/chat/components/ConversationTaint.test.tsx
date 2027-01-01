import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@/design-system/primitives';
import { DataLayerProvider } from '@/services';
import { setDataLayerForTests } from '@/services/data/runtime';
import { createHarness, wrapClient, type Harness } from '@/services/data/test-harness';
import { initI18n } from '@/shared/i18n';
import { RemoteImage } from './blocks/media/RemoteImage';
import { useChatStore } from '../store/chat-store';
import { ConversationTaint, imageTaint } from './ConversationTaint';

initI18n({}, 'en');

const RUN = 'run_01JM0CK0000000000000000001';
const first = { url: 'https://img.example.com/a.png', host: 'img.example.com' };
const second = { url: 'https://img.example.com/b.png', host: 'img.example.com' };
let harness: Harness;

function start(sessionTaint: 'clean' | 'exposed' | 'tainted' | undefined) {
  harness = createHarness({
    target: 'web',
    params: 'live=off',
    client: (core) =>
      wrapClient(core.client, (path, call) =>
        path === 'runs.get'
          ? () => Promise.resolve(sessionTaint === undefined ? {} : { sessionTaint })
          : call,
      ),
  });
  setDataLayerForTests(harness.layer);
  useChatStore.setState({
    chats: {
      cnv_a: { transcript: { runs: { [RUN]: { state: 'completed' } } } } as never,
    },
  });
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => {
  setDataLayerForTests(undefined);
  useChatStore.setState({ chats: {} });
  vi.useRealTimers();
});

const settle = () => act(() => vi.advanceTimersByTimeAsync(500));
const show = (node: React.ReactNode) =>
  render(
    <TooltipProvider>
      <DataLayerProvider layer={harness.layer}>{node}</DataLayerProvider>
    </TooltipProvider>,
  );

async function allowHostThenShowSecond() {
  const one = show(<RemoteImage remote={first} alt="A" />);
  fireEvent.click(screen.getByRole('button', { name: 'Always load from img.example.com' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Always load' }));
  await settle();
  one.unmount();
  const two = show(
    <ConversationTaint conversationId="cnv_a">
      <RemoteImage remote={second} alt="B" />
    </ConversationTaint>,
  );
  await settle();
  return two;
}

describe('imageTaint', () => {
  it('only "clean" is clean; absent is unknown, never clean', () => {
    expect(imageTaint('clean')).toBe('clean');
    expect(imageTaint('exposed')).toBe('tainted');
    expect(imageTaint('tainted')).toBe('tainted');
    expect(imageTaint(undefined)).toBe('unknown');
  });
});

describe('"Always load from this host" has a visible effect (adv-m3 round 2 N6)', () => {
  it('another image of that host loads without a click in a clean run', async () => {
    start('clean');
    const { container } = await allowHostThenShowSecond();
    expect(container.querySelector('img')).not.toBeNull();
  });

  it('but still asks in a tainted run', async () => {
    start('tainted');
    expect((await allowHostThenShowSecond()).container.querySelector('img')).toBeNull();
  });

  it('and when the Core does not say (an older Core)', async () => {
    start(undefined);
    expect((await allowHostThenShowSecond()).container.querySelector('img')).toBeNull();
  });
});
