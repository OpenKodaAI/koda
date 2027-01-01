import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { KodaError } from '@koda/contracts/errors';
import { TooltipProvider } from '@/design-system/primitives';
import { wrapClient } from '@/services/data/test-harness';
import { setupSection } from '../sections/settings-test';
import { TaskSourcesGroup } from './TaskSourcesGroup';

type Setup = Parameters<typeof setupSection>[0];

async function open(options: Setup = {}) {
  const h = await setupSection(options);
  h.show(
    <MemoryRouter>
      <TooltipProvider>
        <TaskSourcesGroup />
      </TooltipProvider>
    </MemoryRouter>,
  );
  return { ...h, user: userEvent.setup() };
}
const inputs = (h: Awaited<ReturnType<typeof open>>, path: string) =>
  h.callsTo(path).map((call) => call.input);
const edit = async (h: Awaited<ReturnType<typeof open>>) => {
  await h.user.click(await screen.findByRole('button', { name: 'Edit Acme web' }));
  return screen.findByRole('dialog', { name: 'Acme web' });
};

describe('Settings → Tasks → Sources (L17 §9)', () => {
  it('shows what comes in, what goes out and what waits', async () => {
    await open();
    const row = (await screen.findByText('Acme web')).closest('[data-source]');
    expect(row).toHaveTextContent('Both ways');
    expect(row).toHaveTextContent('You choose the issues');
    expect(row).toHaveTextContent('2 changes not sent · 1 conflict');
  });

  it('L17 §5.10.5: turning both ways on states the risk first, and turning it off what is lost', async () => {
    const h = await open();
    const dialog = await edit(h);
    const both = within(dialog).getByRole('switch', { name: 'Sync both ways' });
    await h.user.click(both);
    const off = await screen.findByRole('dialog', { name: 'Stop syncing both ways?' });
    expect(off).toHaveTextContent('3 changes that were not sent are dropped.');
    await h.user.click(within(off).getByRole('button', { name: 'Stop' }));
    await waitFor(() => expect(both).not.toBeChecked());
    // The new value comes with an event, which can be there before the answer of the command.
    await waitFor(() => expect(both).toBeEnabled());
    await waitFor(() => expect(off).not.toBeInTheDocument());

    await h.user.click(both);
    const risk = await screen.findByRole('dialog', { name: 'Let Koda change Acme web?' });
    expect(risk).toHaveTextContent('as maya@acme.dev, including changes that agents make');
    expect(h.callsTo('taskSources.setTwoWay')).toHaveLength(1);
    await h.user.click(within(risk).getByRole('button', { name: 'Sync both ways' }));
    await waitFor(() => expect(both).toBeChecked());
    expect(inputs(h, 'taskSources.setTwoWay')).toMatchObject([
      { enabled: false },
      { enabled: true, acknowledge: true },
    ]);
  }, 60_000);

  it('L17 §5.10.5: text of agents goes out unasked only after its statement', async () => {
    const h = await open();
    const dialog = await edit(h);
    const name = 'Send agents’ text without asking';
    const text = within(dialog).getByRole('switch', { name });
    await h.user.click(text);
    const risk = await screen.findByRole('dialog', { name: `${name}?` });
    expect(risk).toHaveTextContent('without your review');
    await h.user.click(within(risk).getByRole('button', { name: 'Cancel' }));
    expect(h.callsTo('taskSources.setTwoWay')).toHaveLength(0);
    expect(text).not.toBeChecked();
  }, 60_000);

  it('takes no text while a save is on its way, and closes after it', async () => {
    const h = await open();
    const dialog = await edit(h);
    const filter = within(dialog).getByRole('textbox', { name: 'Filter' });
    fireEvent.change(filter, { target: { value: 'label:web' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(filter.closest('[inert]')).not.toBeNull();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(inputs(h, 'taskSources.update')).toHaveLength(1);
  }, 60_000);

  it('saves only what changed, and a refusal keeps the draft', async () => {
    const h = await open();
    const dialog = await edit(h);
    const filter = within(dialog).getByRole('textbox', { name: 'Filter' });
    fireEvent.change(filter, { target: { value: 'not a filter' } });
    await h.user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(h.callsTo('taskSources.update')).toHaveLength(1));
    expect(filter).toHaveValue('not a filter');
    fireEvent.change(filter, { target: { value: 'label:bug' } });
    await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Save' })).toBeEnabled());
    await h.user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Acme web' })).toBeNull());
    expect(inputs(h, 'taskSources.update')).toMatchObject([
      { patch: { filter: 'not a filter' } },
      { patch: { filter: 'label:bug' } },
    ]);
    expect((await h.client.taskSources.list({}))[0]?.filter).toBe('label:bug');
  }, 60_000);

  it('finds a team, shows its mapping and links it', async () => {
    const h = await open();
    const [link] = await h.client.taskSources.list({});
    if (!link) throw new Error('expected the demo source');
    await h.client.taskSources.remove({ id: link.id });
    await h.user.click(await screen.findByRole('button', { name: 'Add a source' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add a source' });
    await h.user.click(await within(dialog).findByRole('combobox', { name: 'Team' }));
    expect(await screen.findByRole('option', { name: /Acme web/ })).toHaveTextContent('ACM');
    await h.user.keyboard('{Escape}');
    await h.user.click(within(dialog).getByRole('button', { name: 'Type an id or key instead' }));
    const team = within(dialog).getByRole('textbox', { name: 'Team' });
    await h.user.type(team, 'NOPE{Enter}');
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(/\S/);
    await h.user.clear(team);
    await h.user.type(team, 'ACM{Enter}');
    await within(dialog).findByText('Found Acme web');
    expect(within(dialog).getByRole('combobox', { name: 'Todo' })).toHaveTextContent(/planned/i);
    await h.user.click(within(dialog).getByRole('radio', { name: 'New issues become tasks' }));
    await h.user.click(within(dialog).getByRole('button', { name: 'Add' }));
    await screen.findByRole('button', { name: 'Edit Acme web' });
    expect(await h.client.taskSources.list({})).toMatchObject([
      { importMode: 'auto', twoWay: false, scopeName: 'Acme web' },
    ]);
  }, 60_000);

  it('R4661: a team picked from the list is looked up at once', async () => {
    const h = await open();
    await h.user.click(await screen.findByRole('button', { name: 'Add a source' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add a source' });
    await h.user.click(await within(dialog).findByRole('combobox', { name: 'Team' }));
    await h.user.click(await screen.findByRole('option', { name: /Acme web/ }));
    expect(await within(dialog).findByText('Found Acme web')).toBeVisible();
  }, 60_000);

  it('R4662: an account that cannot be read without a key asks for one', async () => {
    const h = await open({
      client: (core) =>
        wrapClient(core.client, (path, call) =>
          path === 'taskSources.scopes'
            ? () => Promise.reject(new KodaError('integrations.api_credential_required'))
            : call,
        ),
    });
    await h.user.click(await screen.findByRole('button', { name: 'Add a source' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add a source' });
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Koda needs an API key');
    expect(within(dialog).getByRole('link', { name: 'Add a key in Integrations' })).toBeVisible();
    expect(within(dialog).getByRole('textbox', { name: 'Team' })).toBeVisible();
  }, 60_000);

  it('sends a workspace without a tracker to Integrations', async () => {
    await open({ params: 'live=off&seed=empty' });
    expect(await screen.findByText('Connect Linear or Jira in Integrations first.')).toBeVisible();
    expect(screen.getByRole('link', { name: 'Open Integrations' })).toBeVisible();
  });
});
