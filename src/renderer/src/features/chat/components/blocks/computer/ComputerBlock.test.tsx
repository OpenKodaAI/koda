import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Toaster, TooltipProvider } from '@/design-system/primitives';
import { computerFeature } from '@/features/computer';
import { hostsFeature } from '@/features/hosts';
import { DataLayerProvider } from '@/services';
import { setDataLayerForTests } from '@/services/data/runtime';
import { createHarness, startComputer, type Harness } from '@/services/data/test-harness';
import { initI18n } from '@/shared/i18n';
import { usePreferences } from '@/shared/preferences';
import { ComputerBlock, type ComputerBlockData } from './ComputerBlock';

initI18n({ computer: computerFeature.locales, hosts: hostsFeature.locales }, 'en');

let harness: Harness;
let leave: (() => void) | undefined;
const settle = (ms = 1_000) => act(() => vi.advanceTimersByTimeAsync(ms));

class Observer {
  constructor(callback: IntersectionObserverCallback) {
    leave = () => callback([{ isIntersecting: false } as IntersectionObserverEntry], this as never);
  }
  observe() {}
  disconnect() {
    leave = undefined;
  }
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.stubGlobal('IntersectionObserver', Observer);
  harness = createHarness();
  setDataLayerForTests(harness.layer);
});
afterEach(() => {
  setDataLayerForTests(undefined);
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

type Started = ReturnType<typeof startComputer>;
function blockOf({ session: { view } }: Started): ComputerBlockData {
  return {
    type: 'computer',
    computerSessionId: view.id,
    kind: view.kind,
    state: view.state,
    agentId: view.agentId,
    ...(view.takeover ? { takeover: view.takeover } : {}),
  };
}
async function show(started: Started) {
  const view = render(
    <TooltipProvider>
      <DataLayerProvider layer={harness.layer}>
        <ComputerBlock block={blockOf(started)} />
        <Toaster />
      </DataLayerProvider>
    </TooltipProvider>,
  );
  await settle();
  return view;
}
const button = (name: string) => screen.getByRole('button', { name });
const streams = () => harness.callsTo('computer.live').length;

describe('the card of a computer session (L23 §9)', () => {
  it('L23 §9: plays nothing by itself, and shows the picture with its time and in words', async () => {
    const started = startComputer(harness, 'browser');
    started.session.view.url = 'https://example.com/a';
    await show(started);
    expect(streams()).toBe(0);
    fireEvent.click(button('Watch'));
    await settle();
    expect(screen.getByRole('img', { name: /has open/ })).toHaveAttribute(
      'src',
      expect.stringMatching(/^data:image\/jpeg;base64,/),
    );
    expect(screen.getByText(/^Picture of \d/)).toBeVisible();
    expect(screen.getByText('https://example.com/a')).toBeVisible();
    expect(screen.getByText(/^Looks/)).toBeVisible();
    expect(screen.getByText('screenshot')).toBeVisible();
  });

  it('L23 §5.11: a session on a host has its last picture and nothing to watch', async () => {
    const started = startComputer(harness, 'desktop');
    const { hosts } = harness.core.state;
    const host = [...hosts.rows.values()].find(({ name }) => name === 'mac-mini');
    started.session.view.hostId = host?.id ?? 'hst_none';
    await show(started);
    expect(
      screen.getByRole('group', { name: `${started.agent.name} · screen of mac-mini` }),
    ).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Watch' })).toBeNull();
    expect(button('Stop')).toBeEnabled();
  });

  it('L23 §9: an address that the Core does not tell is not known', async () => {
    await show(startComputer(harness, 'browser'));
    fireEvent.click(button('Watch'));
    await settle();
    expect(screen.getByText('Address not known')).toBeVisible();
  });

  it('L23 §9: stops when it leaves the screen, and starts only when the person asks', async () => {
    const started = startComputer(harness, 'desktop');
    await show(started);
    fireEvent.click(button('Watch'));
    await settle();
    act(() => leave?.());
    await settle();
    expect(screen.queryByRole('img')).toBeNull();
    expect(button('Watch')).toHaveAttribute('aria-expanded', 'false');
    expect(streams()).toBe(1);
  });

  it('L23 §5.10: the last action is also one that the person denied', async () => {
    const started = startComputer(harness, 'browser');
    started.computer.act(started.session, { class: 'pointer', action: 'click', result: 'denied' });
    await show(started);
    fireEvent.click(button('Watch'));
    await settle();
    expect(screen.getByText('click').parentElement).toHaveTextContent(/not allowed/);
  });

  it('L23 §9: with less motion the next picture comes when the person asks', async () => {
    usePreferences.setState({ reduceMotion: true });
    const started = startComputer(harness, 'browser');
    await show(started);
    fireEvent.click(button('Watch'));
    await settle();
    expect(screen.queryByRole('button', { name: 'Show the newest picture' })).toBeNull();
    started.computer.act(started.session, { class: 'pointer', action: 'click', result: 'ok' });
    await settle();
    fireEvent.click(button('Show the newest picture'));
    expect(screen.queryByRole('button', { name: 'Show the newest picture' })).toBeNull();
    usePreferences.setState({ reduceMotion: false });
  });

  it('L23 §9: Stop is there in every live state, does not ask, and says what happened', async () => {
    const started = startComputer(harness, 'desktop');
    const { computer, session } = started;
    await show(started);
    for (const state of ['awaiting_approval', 'paused', 'active'] as const) {
      act(() => computer.set(session, state));
      await settle();
      expect(button('Stop')).toBeEnabled();
    }
    fireEvent.click(button('Stop'));
    await settle();
    expect(session.view.state).toBe('ended');
    expect(screen.getAllByText('Session stopped')[0]).toBeVisible();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('L23 §9: a paused session says why and goes on with Resume', async () => {
    const started = startComputer(harness, 'desktop');
    started.computer.pause(started.session, 'user_input');
    await show(started);
    expect(screen.getByText(/You moved the mouse/)).toBeVisible();
    fireEvent.click(button('Resume'));
    await settle();
    expect(started.session.view.state).toBe('active');
  });
});

describe('the take-over view (L23 §5.8)', () => {
  const SECRET = 'correct horse battery';
  function take() {
    const started = startComputer(harness, 'browser');
    const { computer, session } = started;
    session.view.url = 'https://example.com/<b>login</b>';
    computer.takeOver(session, { reasonKey: 'computer.takeover.sign_in', reason: 'Use <b>me</b>' });
    return started;
  }

  it('L23 §5.8: shows why, as plain text, and opens the page only on request', async () => {
    const started = take();
    await show(started);
    expect(
      screen.getByRole('heading', { name: `${started.agent.name} needs you to sign in` }),
    ).toBeVisible();
    expect(screen.getByText('“Use <b>me</b>”')).toBeVisible();
    expect(screen.getByText('https://example.com/<b>login</b>')).toBeVisible();
    expect(harness.callsTo('computer.takeover.view')).toEqual([]);
    expect(screen.queryByRole('button', { name: 'Watch' })).toBeNull();
    fireEvent.click(button('Open the page'));
    await settle();
    expect(screen.getByText('Koda records nothing that you type or see here.')).toBeVisible();
  });

  it('L23 AC 37: what the person types and sees reaches the page and nothing else', async () => {
    const log = (['log', 'info', 'warn', 'error', 'debug'] as const).map((name) =>
      vi.spyOn(console, name),
    );
    const started = take();
    const { container } = await show(started);
    fireEvent.click(button('Open the page'));
    await settle();
    const page = screen.getByRole('textbox', { name: /^Page\./ });
    page.focus();
    for (const key of SECRET) fireEvent.keyDown(page, { key, code: 'KeyX' });
    fireEvent.paste(page, { clipboardData: { getData: () => SECRET } });
    await settle(3_000);
    const sent = harness
      .callsTo('computer.takeover.input')
      .map(({ input }) => (input as { event: { text?: string } }).event.text ?? '')
      .join('');
    expect(sent).toBe(SECRET + SECRET);
    expect(page).toHaveValue('');
    const picture = within(container).getByRole('presentation').getAttribute('src') ?? '';
    const cached = JSON.stringify([...harness.layer.cache.all()].map((entry) => entry.data));
    for (const place of [cached, JSON.stringify(localStorage), JSON.stringify(sessionStorage)]) {
      expect(place).not.toContain(SECRET);
      expect(place).not.toContain(picture.slice(23, 120));
    }
    expect(JSON.stringify(log.flatMap((spy) => spy.mock.calls))).not.toContain(SECRET);
    expect(container.innerHTML).not.toContain(SECRET);
  });

  it('L23 §5.8: Escape goes to the page, and Shift+Escape gives the keyboard back', async () => {
    await show(take());
    fireEvent.click(button('Open the page'));
    await settle();
    const page = screen.getByRole('textbox', { name: /^Page\./ });
    expect(page).toHaveAccessibleDescription(/Shift and Escape/);
    const shortcut = vi.fn();
    window.addEventListener('keydown', shortcut);
    act(() => page.focus());
    fireEvent.keyDown(page, { key: 'Escape', code: 'Escape' });
    await settle();
    expect(page).toHaveFocus();
    expect(harness.callsTo('computer.takeover.input')).toHaveLength(1);
    fireEvent.keyDown(page, { key: 'Escape', code: 'Escape', shiftKey: true });
    expect(button('I’m done')).toHaveFocus();
    expect(shortcut).not.toHaveBeenCalled();
    window.removeEventListener('keydown', shortcut);
  });

  it('L23 §5.8: a second window sees the time of the last picture and no page', async () => {
    const started = take();
    started.session.viewers.push({ clientId: 'another', wake: () => {} });
    await show(started);
    fireEvent.click(button('Open the page'));
    await settle();
    expect(screen.getByText(/open in another window.*Last picture: \d/)).toBeVisible();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByRole('presentation')).toBeNull();
  });

  const answers = () =>
    harness
      .callsTo('computer.takeover.input')
      .map(({ input }) => (input as { event: { kind: string } }).event);

  it('R5225: a dialog of the page shows over it with its text, and takes the answer and the keyboard', async () => {
    const started = take();
    await show(started);
    fireEvent.click(button('Open the page'));
    await settle();
    act(() => screen.getByRole('textbox', { name: /^Page\./ }).focus());
    act(() =>
      started.computer.ask(started.session, { kind: 'confirm', text: 'Delete <b>it</b>?' }),
    );
    await settle();
    const box = screen.getByRole('alertdialog', { name: 'The page asks' });
    expect(box).toHaveAccessibleDescription('Delete <b>it</b>?');
    // A key that was meant for the page presses no button.
    expect(box).toHaveFocus();
    fireEvent.click(button('OK'));
    await settle();
    expect(answers()).toMatchObject([{ kind: 'dialog', accept: true }]);
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(screen.getByRole('textbox', { name: /^Page\./ })).toHaveFocus();
  });

  it('R5225: a prompt starts with the text of the page, and Escape says no', async () => {
    const started = take();
    await show(started);
    fireEvent.click(button('Open the page'));
    await settle();
    const prompt = { kind: 'prompt', text: 'Name?', defaultText: 'Ada' } as const;
    act(() => started.computer.ask(started.session, prompt));
    await settle();
    const field = screen.getByRole('textbox', { name: 'Your answer' });
    expect(field).toHaveValue('Ada');
    expect(field).toHaveFocus();
    fireEvent.change(field, { target: { value: 'Grace' } });
    fireEvent.submit(field);
    await settle();
    act(() => started.computer.ask(started.session, prompt));
    await settle();
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Your answer' }), { key: 'Escape' });
    await settle();
    expect(answers()).toMatchObject([{ accept: true, text: 'Grace' }, { accept: false }]);
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('R5225: a file that the page asked for goes through the agent, and the view says it', async () => {
    const started = take();
    await show(started);
    fireEvent.click(button('Open the page'));
    await settle();
    expect(screen.queryByText(/Files can be given only through the agent/)).toBeNull();
    act(() => started.computer.refuseFile(started.session));
    await settle();
    expect(screen.getByText(/Files can be given only through the agent/)).toBeVisible();
  });

  it('L23 §5.8: "I’m done" is outside the page and gives it back to the agent', async () => {
    const started = take();
    await show(started);
    fireEvent.click(button('I’m done'));
    await settle();
    expect(started.session.view.state).toBe('active');
    expect(screen.queryByRole('button', { name: 'I’m done' })).toBeNull();
  });

  it('L23 §5.11: names the host of the page, whose word the address is, and says when it is away', async () => {
    const started = take();
    const { hosts } = harness.core.state;
    const host = [...hosts.rows.values()].find(({ name }) => name === 'mac-mini');
    if (!host) throw new Error('the seed has a host');
    started.session.view.hostId = host.id;
    await show(started);
    expect(
      screen.getByRole('group', { name: `${started.agent.name} · browser on mac-mini` }),
    ).toBeVisible();
    expect(screen.getByText('The page is on mac-mini, which gives this address:')).toBeVisible();
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
    host.link.state = 'backoff';
    act(() => void hosts.changed(host.id));
    await settle();
    expect(screen.getByRole('status')).toHaveTextContent(/^No connection to mac-mini now/);
    // The person can still say that it is done: Koda sends it when the host is back.
    expect(button('I’m done')).toBeEnabled();
  });
});
