import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { PermissionMode } from '@/domain';
import type { OutputOf } from '@/services';
import { setDataLayerForTests } from '@/services/data/runtime';
import {
  createHarness,
  fixtureId,
  installCrypto,
  wrapClient,
  type Harness,
} from '@/services/data/test-harness';
import { initI18n } from '@/shared/i18n';
import en from '../../i18n/en.json';
import ptBR from '../../i18n/pt-BR.json';
import { resetChatStore } from '../../store/chat-store';
import { renderChatPage } from '../chat-page-fixture';

/** The permission menu of a chat (docs/spec/04-chat.md, L09 §5.1). */

type Enforcement = OutputOf<'guardrails.enforcement'>;
type Mode = NonNullable<Enforcement['mode']>;

initI18n({ chat: { en, 'pt-BR': ptBR } }, 'en');
installCrypto();
let harness: Harness;
beforeEach(resetChatStore);
afterEach(() => setDataLayerForTests(undefined));

/** A chat with an agent whose own mode is `own`; `lower` is what the Core says about the chat. */
async function open(own: PermissionMode, lower?: (chosen: PermissionMode) => Partial<Mode>) {
  harness = createHarness({
    target: 'web',
    params: 'live=off',
    client: ({ client }) =>
      wrapClient(client, (path, call) =>
        path === 'guardrails.enforcement' && lower
          ? async (input, options) => {
              const view = (await call(input, options)) as Enforcement;
              const { mode } = view;
              return mode ? { ...view, mode: { ...mode, ...lower(mode.chosen) } } : view;
            }
          : call,
      ),
  });
  setDataLayerForTests(harness.layer);
  const { client } = harness.core;
  const id = fixtureId('agt', 'nova') as `agt_${string}`;
  const { rev } = await client.agents.get({ id });
  await client.agents.update({
    ...{ id, rev, idempotencyKey: crypto.randomUUID() },
    patch: { permissions: { mode: own } },
  });
  const { value } = await client.conversations.create({
    ...{ kind: 'session', title: 'Plans', agentIds: [id], idempotencyKey: crypto.randomUUID() },
  });
  renderChatPage(harness.layer, `/chat/${value.id}`);
}
/** The page, its agents and the answer about the mode load one after the other. */
const menu = (name: string) => screen.findByRole('button', { name }, { timeout: 15_000 });

it.each([
  ['ask', 'Ask first'],
  ['auto-edit', 'Auto-edit'],
  // Claude Code runs this one, and nobody has accepted what it does not enforce.
  ['full-access', 'Full access, works as Auto-edit now'],
] as const)('R5846: a chat without a choice shows the mode of its agent: %s', async (own, name) => {
  await open(own);
  expect(await menu(`Permissions: ${name}`)).toBeVisible();
});

it('R5846: follows the mode of its agent while the chat is open, until one is chosen here', async () => {
  const user = userEvent.setup();
  await open('ask');
  await menu('Permissions: Ask first');
  const { client } = harness.core;
  const id = fixtureId('agt', 'nova') as `agt_${string}`;
  const agentMode = async (mode: PermissionMode) => {
    const { rev } = await client.agents.get({ id });
    const patch = { permissions: { mode } };
    await client.agents.update({ id, rev, patch, idempotencyKey: crypto.randomUUID() });
  };
  await agentMode('auto-edit');
  await user.click(await menu('Permissions: Auto-edit'));
  await user.click(screen.getByRole('menuitemradio', { name: /^Plan only/ }));
  expect(await menu('Permissions: Plan only')).toBeVisible();
  await agentMode('full-access');
  await waitFor(() => expect(harness.callsTo('agents.list').length).toBeGreaterThan(1));
  expect(await menu('Permissions: Plan only')).toBeVisible();
});

it('R5846: says in one line that the agent has a lower mode, and takes the choice again', async () => {
  const user = userEvent.setup();
  let chosenHere = false;
  await open('auto-edit', () => (chosenHere ? {} : { effective: 'ask', caps: ['agent_verified'] }));
  await user.click(await menu('Permissions: Auto-edit, works as Ask first now'));
  expect(
    await screen.findByText('Works as Ask first: the agent itself has a lower mode.'),
  ).toBeVisible();
  chosenHere = true;
  await user.click(screen.getByRole('menuitem', { name: 'Use Auto-edit in this chat' }));
  await waitFor(() =>
    expect(harness.callsTo('conversations.update').map((call) => call.input)).toEqual([
      expect.objectContaining({ permissionMode: 'auto-edit' }),
    ]),
  );
  // What the Core says after the choice is read at once.
  expect(await menu('Permissions: Auto-edit')).toBeVisible();
});

it.each([
  ['review_pending', 'Works as Ask first until you review what was changed outside Koda.'],
  ['vault_locked', 'Works as Ask first while the vault is locked.'],
] as const)('R5846: names what holds the mode back: %s', async (cap, line) => {
  const user = userEvent.setup();
  await open('auto-edit', () => ({ effective: 'ask', caps: ['agent_verified', cap] }));
  await user.click(await menu('Permissions: Auto-edit, works as Ask first now'));
  expect(await screen.findByText(line)).toBeVisible();
  expect(screen.getByRole('menuitem', { name: 'Open Settings' })).toBeVisible();
  expect(screen.queryByRole('menuitem', { name: /in this chat/ })).toBeNull();
});
