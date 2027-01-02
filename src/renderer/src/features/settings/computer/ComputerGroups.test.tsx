import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { KodaError } from '@koda/contracts/errors';
import { expect, it, vi } from 'vitest';
import { TooltipProvider } from '@/design-system/primitives';
import { startComputer } from '@/services/data/test-harness';
import { i18n } from '@/shared/i18n';
import { ShortcutsSection } from '../sections/ShortcutsSection';
import { setupSection, unfold } from '../sections/settings-test';
import { ComputerGroups } from './ComputerGroups';
import { UINPUT_RULE } from './UinputRow';

type Setup = Awaited<ReturnType<typeof setupSection>>;
const platformOf = (h: Setup) => h.core.state.computer.platform;
const rowOf = (h: { container: HTMLElement }, id: string) =>
  within(h.container.querySelector<HTMLElement>(`[data-setting="${id}"]`) ?? h.container);
const saved = (h: Setup) =>
  h.callsTo('settings.set').map(({ input }) => {
    const { key, value } = input as { key: string; value: unknown };
    return [key, value];
  });

it('L23 §9: control of this computer is experimental and off, and only the person turns it on', async () => {
  const h = await setupSection();
  h.show(<ComputerGroups />);
  const control = await screen.findByRole('switch', { name: 'Let agents control this computer' });
  expect(control).not.toBeChecked();
  expect(screen.getByText('Experimental')).toBeVisible();
  fireEvent.click(control);
  await waitFor(() => expect(control).toBeChecked());
  expect(saved(h)).toEqual([['computer.desktop.enabled', true]]);
});

it('L23 §9: each permission shows its state and opens the place of the system for it', async () => {
  const h = await setupSection();
  const view = h.show(<ComputerGroups />);
  await screen.findByText('Not asked yet');
  expect(rowOf(view, 'permissionScreen').getByText('Allowed')).toBeVisible();
  expect(rowOf(view, 'permissionScreen').queryByRole('button')).toBeNull();
  const access = rowOf(view, 'permissionAccessibility');
  act(() => platformOf(h).permit('accessibility', 'stale'));
  await access.findByText('Not working');
  expect(access.getByText(/Remove Koda from the list/)).toBeVisible();
  act(() => platformOf(h).permit('accessibility', 'restricted'));
  await access.findByText('Blocked on this computer');
  expect(access.queryByRole('button')).toBeNull();
  act(() => platformOf(h).permit('accessibility', 'denied'));
  fireEvent.click(
    await access.findByRole('button', { name: 'Open system settings: Accessibility permission' }),
  );
  await access.findByText('Allowed');
  expect(h.callsTo('computer.permissions.request').map(({ input }) => input)).toMatchObject([
    { kind: 'accessibility' },
  ]);
});

it('L23 §5.4: the virtual input shows its rule, asks the system first and stores nothing on "no"', async () => {
  const h = await setupSection();
  platformOf(h).support = 'wayland-no-portal';
  const write = vi.fn(() => Promise.resolve());
  vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText: write } });
  h.show(<ComputerGroups />);
  const control = await screen.findByRole('switch', { name: 'Use a virtual mouse and keyboard' });
  expect(screen.getByText(UINPUT_RULE)).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Copy rule' }));
  expect(write).toHaveBeenCalledWith(UINPUT_RULE);

  let no: () => void = () => {};
  const set = vi
    .spyOn(h.core.client.settings, 'set')
    .mockImplementationOnce(
      () =>
        new Promise((_, reject) => (no = () => reject(new KodaError('rpc.cancelled')))) as never,
    );
  fireEvent.click(control);
  await waitFor(() => expect(set).toHaveBeenCalled());
  expect(control).not.toBeChecked();
  expect(control).toBeDisabled();
  act(() => no());
  await waitFor(() => expect(control).toBeEnabled());
  expect(control).not.toBeChecked();
  expect(h.toasts).toEqual([]);

  fireEvent.click(control);
  await waitFor(() => expect(control).toBeChecked());
});

it('L23 §5.4: says when Koda does not know yet whether the desktop asks, and asks it again', async () => {
  const h = await setupSection();
  platformOf(h).support = 'wayland-portal';
  act(() => platformOf(h).permit('accessibility', 'not-determined'));
  const view = h.show(<ComputerGroups />);
  expect(await screen.findByText(/Koda does not know yet/)).toBeVisible();
  expect(screen.queryByText(/Your desktop asks for permission/)).toBeNull();
  expect(screen.queryByRole('switch', { name: 'Use a virtual mouse and keyboard' })).toBeNull();
  // Wayland has no page for it in the settings of the system.
  const [check, ...others] = rowOf(view, 'permissionAccessibility').getAllByRole('button');
  expect(others).toEqual([]);
  if (check) fireEvent.click(check);
  await waitFor(() => expect(h.callsTo('computer.permissions.check')).toHaveLength(1));
  act(() => platformOf(h).permit('accessibility', 'unsupported'));
  expect(await screen.findByText(/Your desktop asks for permission/)).toBeVisible();
});

it('L23 §5.4: another desktop does not offer the virtual input, and one without a screen says so', async () => {
  const h = await setupSection();
  platformOf(h).support = 'unavailable';
  act(() => platformOf(h).permit('screen', 'unsupported'));
  const view = h.show(<ComputerGroups />);
  expect(await screen.findByText(/It needs a desktop session/)).toBeVisible();
  expect(rowOf(view, 'permissionScreen').getByText('Not available')).toBeVisible();
  expect(screen.queryByRole('switch', { name: 'Use a virtual mouse and keyboard' })).toBeNull();
});

it('L23 §5.1: a browser that is not there is installed from here', async () => {
  const h = await setupSection({ params: 'live=off&seed=empty' });
  h.show(<ComputerGroups />);
  expect(await screen.findByText(/Not installed yet/)).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Install' }));
  expect(await screen.findByRole('progressbar', { name: 'Installing…' })).toBeVisible();
  expect(await screen.findByText('Ready', {}, { timeout: 30_000 })).toBeVisible();
});

it('L23 AC 40: the row says who uses a profile, and it cannot be cleared or deleted then', async () => {
  const h = await setupSection();
  const { value: profile } = await h.core.client.browser.profiles.create({ name: 'Work' });
  const agent = [...h.core.state.agents.values()].find(({ state }) => state !== 'archived');
  if (!agent) throw new Error('the seed has an agent');
  agent.permissions = { ...agent.permissions, browserProfile: profile.id };
  const run = { agentId: agent.id };
  const started = startComputer(h, 'browser');
  Object.assign(started.session.view, { profileId: profile.id, ...run });
  h.show(<ComputerGroups />);
  const row = within(await screen.findByRole('listitem', { name: 'Work' }));
  expect(
    await row.findByText(`${agent.name} uses it now. End its session to clear or delete it.`),
  ).toBeVisible();
  expect(row.getByRole('button', { name: 'Delete Work' })).toBeDisabled();
  expect(row.getByRole('button', { name: 'Clear data of Work' })).toBeDisabled();

  act(() => void started.computer.stop(started.session.view.id));
  await waitFor(() => expect(row.getByRole('button', { name: 'Delete Work' })).toBeEnabled());
  fireEvent.click(row.getByRole('button', { name: 'Delete Work' }));
  expect(h.callsTo('browser.profiles.delete')).toEqual([]);
  fireEvent.click(await screen.findByRole('button', { name: 'Delete' }));
  await waitFor(() => expect(screen.queryByRole('listitem', { name: 'Work' })).toBeNull());
});

it('L23 AC 40: a size that Koda does not know is not a zero, and the shared one says what it shares', async () => {
  const h = await setupSection();
  h.show(<ComputerGroups />);
  const shared = within(await screen.findByRole('listitem', { name: 'Shared profile' }));
  expect(shared.getByText(/Not used yet/)).toBeVisible();
  expect(shared.getByText('Every agent set to it uses the same sign-ins.')).toBeVisible();
  expect(shared.queryByRole('button', { name: /^Delete/ })).toBeNull();
  const real = await h.core.client.browser.profiles.list({});
  const list = vi.spyOn(h.core.client.browser.profiles, 'list');
  list.mockResolvedValue(real.map((row) => ({ ...row, lastUsedAt: h.core.state.kernel.iso() })));
  act(() => void h.core.state.kernel.change('computer', null));
  expect(await shared.findByText(/Size unknown/)).toBeVisible();
  list.mockResolvedValue(real.map((row) => ({ ...row, missing: true })));
  act(() => void h.core.state.kernel.change('computer', null));
  expect(await shared.findByText(/Folder missing, size unknown/)).toBeVisible();
});

it('L23 §9: a profile is added and renamed, and a taken name stays in the field', async () => {
  const h = await setupSection();
  h.show(<ComputerGroups />);
  const name = async (text: string, button: string) => {
    const field = await screen.findByRole('textbox', { name: 'Name' });
    fireEvent.change(field, { target: { value: text } });
    const dialog = within(screen.getByRole('dialog'));
    fireEvent.click(dialog.getByRole('button', { name: button }));
  };
  fireEvent.click(await screen.findByRole('button', { name: 'Add profile' }));
  await name(' Work ', 'Add profile');
  await screen.findByRole('listitem', { name: 'Work' });
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  fireEvent.click(screen.getByRole('button', { name: 'Add profile' }));
  await name('work', 'Add profile');
  await waitFor(() => expect(h.toasts).toEqual([{ key: 'browser.profile_name_taken' }]));
  expect(screen.getByRole('textbox', { name: 'Name' })).toHaveValue('work');
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  fireEvent.click(screen.getByRole('button', { name: 'Rename Work' }));
  await name('Clients', 'Rename');
  expect(await screen.findByRole('listitem', { name: 'Clients' })).toBeVisible();
});

it('L26 §5.3: the row of the pictures says that 0 keeps them, in both languages', async () => {
  const h = await setupSection();
  h.show(<ComputerGroups />);
  await unfold('Browser limits');
  const words = {
    en: /0 keeps them with the conversation/,
    'pt-BR': /0 guarda enquanto a conversa existir/,
  };
  expect(await screen.findByText(words.en)).toBeVisible();
  try {
    await act(() => i18n.changeLanguage('pt-BR'));
    expect(await screen.findByText(words['pt-BR'])).toBeVisible();
  } finally {
    await act(() => i18n.changeLanguage('en'));
  }
});

it('L26 §7: a paired device sees the settings and changes nothing', async () => {
  const h = await setupSection({ target: 'pwa' });
  h.show(<ComputerGroups />);
  expect(await screen.findByRole('note')).toHaveTextContent('on the computer that runs Koda');
  expect(screen.getByRole('switch', { name: 'Let agents control this computer' })).toBeDisabled();
});

it('L23 §9: Shortcuts has the row that stops computer use from everywhere', async () => {
  const h = await setupSection();
  h.show(
    <TooltipProvider>
      <ShortcutsSection />
    </TooltipProvider>,
  );
  expect(await screen.findByText('Stop computer use')).toBeVisible();
});

it('L03 AC 33: a sign-in goes to hosts only when the person allows it, and the risk is beside it', async () => {
  const h = await setupSection();
  h.show(<ComputerGroups />);
  const row = within(await screen.findByRole('listitem', { name: 'Invoices' }));
  expect(row.getByText('https://example.com')).toBeVisible();
  expect(screen.getByText(/A host that is compromised can keep this password/)).toBeVisible();
  const allow = row.getByRole('switch', { name: 'Allow Invoices on hosts' });
  expect(allow).not.toBeChecked();

  // The system asks first. "No" stores nothing and says nothing.
  let no: () => void = () => {};
  const refuse = () =>
    new Promise((_, reject) => (no = () => reject(new KodaError('rpc.cancelled'))));
  const set = vi.spyOn(h.core.client.secrets, 'setAllowOnHosts');
  set.mockImplementationOnce(refuse as never);
  fireEvent.click(allow);
  await waitFor(() => expect(allow).toBeDisabled());
  expect(allow).not.toBeChecked();
  act(() => no());
  await waitFor(() => expect(allow).toBeEnabled());
  expect(allow).not.toBeChecked();
  expect(h.toasts).toEqual([]);

  fireEvent.click(allow);
  await waitFor(() => expect(allow).toBeChecked());
  expect(set.mock.calls.at(-1)?.[0]).toMatchObject({ allow: true });
  fireEvent.click(allow);
  await waitFor(() => expect(allow).not.toBeChecked());
});

it('L23 §5.9: without a saved sign-in the settings say how one comes', async () => {
  const h = await setupSection({ params: 'live=off&seed=empty' });
  h.show(<ComputerGroups />);
  expect(await screen.findByText(/^No saved sign-in yet/)).toBeVisible();
});
