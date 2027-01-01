import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { runCommand } from '@/services';
import { wrapClient } from '@/services/data/test-harness';
import { usePreferences } from '@/shared/preferences';
import { AutomationsSection } from './AutomationsSection';
import { NotificationsSection } from './NotificationsSection';
import { setupSection, unfold } from './settings-test';

const saved = (h: Awaited<ReturnType<typeof setupSection>>) =>
  h.callsTo('settings.set').map(({ input }) => {
    const { key, value } = input as { key: string; value: unknown };
    return [key, value];
  });

/** One menu in the title of the group shows a sample of each kind (R5812). */
async function preview(kind: string) {
  fireEvent.keyDown(await screen.findByRole('button', { name: 'Preview' }), { key: 'Enter' });
  fireEvent.click(await screen.findByRole('menuitem', { name: kind }));
}

it('shows the limits of the registry and refuses a number out of range before it is sent', async () => {
  const h = await setupSection();
  h.show(<AutomationsSection />);
  await unfold('Automation limits');
  const field = await screen.findByRole('textbox', { name: 'Runs per hour' });
  expect(field).toHaveValue('100');
  fireEvent.change(field, { target: { value: '5' } });
  fireEvent.blur(field);
  expect(screen.getByRole('alert')).toHaveTextContent('from 10 to 300');
  expect(saved(h)).toEqual([]);
  fireEvent.change(field, { target: { value: '40' } });
  fireEvent.blur(field);
  await waitFor(() => expect(saved(h)).toEqual([['automations.maxRunsPerHour', 40]]));
});

it('R5660: says that the system refused the wake timer, while the setting is on', async () => {
  const h = await setupSection({
    client: (core) =>
      wrapClient(core.client, (path, call) =>
        path === 'automations.overview'
          ? async (input, options) => ({
              ...((await call(input, options)) as object),
              wakeFailed: true,
            })
          : call,
      ),
  });
  h.show(<AutomationsSection />);
  await unfold('Automation limits');
  const toggle = await screen.findByRole('switch', { name: /^Wake/ });
  expect(screen.queryByText(/did not let Koda set the timer/)).toBeNull();
  fireEvent.click(toggle);
  expect(await screen.findByText(/did not let Koda set the timer/)).toBeVisible();
});

it('takes a public https address only, and an empty one takes it away', async () => {
  const h = await setupSection();
  h.show(<AutomationsSection />);
  await unfold('Webhooks');
  const field = await screen.findByRole('textbox', { name: 'Webhook address' });
  expect(screen.getByText(/only programs on this computer/)).toBeVisible();
  for (const wrong of ['http://hooks.example.com', 'https://hooks.example.com/path', 'hooks']) {
    fireEvent.change(field, { target: { value: wrong } });
    fireEvent.click(screen.getByRole('button', { name: 'Save address' }));
    expect(screen.getByRole('alert')).toHaveTextContent('starts with https://');
  }
  fireEvent.change(field, { target: { value: 'https://hooks.example.com/' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save address' }));
  await screen.findByText(/does not check that the tunnel is up/);
  fireEvent.change(field, { target: { value: '' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save address' }));
  await waitFor(() =>
    expect(saved(h)).toEqual([
      ['automations.webhookBaseUrl', 'https://hooks.example.com'],
      ['automations.webhookBaseUrl', null],
    ]),
  );
});

it('keeps the relay off until remote access goes over one, and notes what wake to run cannot do', async () => {
  const h = await setupSection();
  h.show(<AutomationsSection />);
  await unfold('Automation limits');
  await unfold('Webhooks');
  const relay = await screen.findByRole('switch', { name: 'Receive webhooks through the relay' });
  expect(relay).toBeDisabled();
  expect(screen.getByText(/Turn on remote access over a relay/)).toBeVisible();
  expect(screen.getByText(/can read the content/)).toBeVisible();
  expect(screen.getByText(/does not work on macOS and Linux yet/)).toBeVisible();
  fireEvent.click(screen.getByRole('switch', { name: 'Wake this computer to run' }));
  await waitFor(() => expect(saved(h)).toEqual([['automations.wakeToRun', true]]));
});

it('receives webhooks through the relay of remote access, and names who still needs a tunnel', async () => {
  const h = await setupSection();
  await runCommand('remote.configure', { reach: 'relay', relayUrl: 'https://relay.example.com' });
  await runCommand('remote.enable', {});
  h.show(<AutomationsSection />);
  await unfold('Webhooks');
  const relay = await screen.findByRole('switch', { name: 'Receive webhooks through the relay' });
  await waitFor(() => expect(relay).toBeEnabled());
  expect(screen.queryByText(/Turn on remote access over a relay/)).toBeNull();
  expect(screen.getByText(/can read the content/)).toBeVisible();
  expect(screen.getByText(/Slack and WhatsApp do not send through the relay/)).toBeVisible();
  fireEvent.click(relay);
  await waitFor(() => expect(saved(h)).toEqual([['automations.relayWebhooks', true]]));
});

it('previews through the Core and says when no system can show it', async () => {
  const h = await setupSection();
  h.show(<NotificationsSection />);
  await preview('Needs you');
  expect(await screen.findByText(/need the Koda app on your computer/)).toHaveAttribute(
    'role',
    'status',
  );
  expect(h.callsTo('notifications.test').map(({ input }) => input)).toEqual([
    expect.objectContaining({ kind: 'needsYou' }),
  ]);
});

it('L25 §6: says that the system blocks notifications, and nothing about a missing app', async () => {
  const h = await setupSection({
    client: (core) =>
      wrapClient(core.client, (path, call) =>
        path === 'notifications.status' ? () => Promise.resolve({ blocked: true }) : call,
      ),
  });
  h.show(<NotificationsSection />);
  expect(await screen.findByText(/does not let Koda show notifications/)).toBeVisible();
  await preview('Needs you');
  await waitFor(() => expect(h.callsTo('notifications.test')).toHaveLength(1));
  expect(screen.queryByText(/need the Koda app/)).toBeNull();
});

it.each(['en', 'pt-BR'] as const)(
  'stores "never" as null for paired devices in %s',
  async (locale) => {
    Element.prototype.scrollIntoView ??= vi.fn();
    const h = await setupSection({}, locale);
    usePreferences.setState({ locale });
    h.show(<NotificationsSection />);
    const en = locale === 'en';
    await unfold(en ? 'When you are away' : 'Quando você estiver longe');
    const box = await screen.findByRole('combobox', {
      name: en ? 'Tell my devices after' : 'Avisar meus dispositivos após',
    });
    expect(box).toHaveTextContent(en ? '3 minutes' : '3 minutos');
    fireEvent.keyDown(box, { key: 'Enter' });
    const list = await screen.findByRole('listbox');
    fireEvent.click(within(list).getByRole('option', { name: en ? 'Never' : 'Nunca' }));
    await waitFor(() => expect(saved(h)).toEqual([['notifications.escalateAfterMinutes', null]]));
  },
);
