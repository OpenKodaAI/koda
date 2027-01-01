import { expect, it, vi } from 'vitest';
import { createIntegrationCatalogue, integrationViews, READY_CONNECTORS } from '../catalogue';
import { fixture, github } from './fixture';
import type { NativeContext } from './ports';

const telegram = { ...github, integrationId: 'telegram', methodIndex: 0, token: '123:fake_bot' };
const discord = { ...github, integrationId: 'discord', methodIndex: 0 };
const whatsapp = {
  ...github,
  integrationId: 'whatsapp',
  methodIndex: 0,
  fields: { phoneNumberId: '555', appSecret: 'synthetic-app-secret' },
};
const chats = (open: boolean): NonNullable<NativeContext['chats']> => ({
  list: () => [
    { to: '4915123', name: 'Ann', lastMessageAt: '2026-01-01T00:00:00.000Z', windowOpen: open },
  ],
  businessId: () => '900',
  windowOpen: () => open,
});
const readAttachment = (file: string) =>
  Promise.resolve({ bytes: Buffer.from('bytes of ' + file), name: file, mime: 'text/plain' });
const sentTelegram = (id: number) => Response.json({ ok: true, result: { message_id: id } });

it('L16 AC 1 and R4132: the bridges are offered before the milestone of their rows', async () => {
  const call = { principal: 'local-desktop' as const, clientId: 'desktop' };
  const reasons = async (ready?: ReadonlySet<string>) => {
    const catalogue = createIntegrationCatalogue({ delivery: 'm6', ...(ready ? { ready } : {}) });
    const methods = ['telegram', 'discord', 'whatsapp', 'webhook'].map((id) =>
      catalogue.methods(id, { kind: 'add' }, call),
    );
    return (await Promise.all(methods)).map((all) => all[0]?.available);
  };
  expect(await reasons(READY_CONNECTORS)).toEqual([true, true, true, undefined]);
  expect((await reasons()).slice(0, 3)).toEqual([false, false, false]);
});

it('L16 AC 1: no entry of the catalogue waits for a later update', () => {
  // As `compose/m5-connections.ts` makes it.
  const catalogue = createIntegrationCatalogue({ delivery: 'm6', ready: READY_CONNECTORS });
  const waits = integrationViews(catalogue, new Map()).filter(({ available }) => !available);
  expect(waits.map(({ id }) => id)).toEqual([]);
});

it('L16 AC 32: every tool of a bridge that the catalogue lists has code behind it', () => {
  const { native } = fixture([]);
  const catalogue = createIntegrationCatalogue();
  // Webhooks are a link to a page, and give an agent no tool.
  for (const id of [...READY_CONNECTORS].filter((one) => one !== 'webhook'))
    expect(
      native
        .definitions(id)
        .map(({ name }) => name)
        .sort(),
    ).toEqual(
      catalogue
        .get(id)
        .native?.tools.map(({ name }) => name)
        .sort(),
    );
});

it('L16 AC 27: Discord and WhatsApp accounts are the bot and the number of their token', async () => {
  const { native, requests } = fixture([
    Response.json({ id: '7', username: 'koda-bot', bot: true }),
    Response.json({ id: '555', verified_name: 'Shop', display_phone_number: '+49 15' }),
    Response.json({ id: '556', display_phone_number: '+49 16' }),
    Response.json({ id: '8', username: 'a person' }),
  ]);
  expect(await native.identity(discord)).toMatchObject({ externalId: '7', name: 'koda-bot' });
  expect(requests[0]?.url).toBe('https://discord.com/api/v10/users/@me');
  expect(requests[0]?.headers.get('authorization')).toBe('Bot synthetic-token');
  expect(await native.identity(whatsapp)).toMatchObject({
    externalId: '555',
    name: 'Shop',
    handle: '+49 15',
  });
  expect(requests[1]?.url).toContain('https://graph.facebook.com/v24.0/555?fields=');
  const refused = { code: 'integrations.api_credential_invalid' };
  // The number of another account, a person's own token, and no number at all.
  await expect(native.identity(whatsapp)).rejects.toMatchObject(refused);
  await expect(native.identity(discord)).rejects.toMatchObject(refused);
  await expect(native.identity({ ...whatsapp, fields: {} })).rejects.toMatchObject(refused);
  expect(requests).toHaveLength(4);
});

it('L16 AC 32: Telegram sends text and files, and says when only part of it is certain', async () => {
  const { native, requests } = fixture([
    sentTelegram(1),
    sentTelegram(2),
    sentTelegram(3),
    new Response(null, { status: 400 }),
  ]);
  const args = {
    chat_id: '-100',
    text: 'hello',
    attachments: ['a.txt'],
    link_preview_options: { is_disabled: true },
  };
  const context = { ...telegram, readAttachment };
  expect(await native.execute(context, 'reply', args)).toEqual({
    data: { id: '1', messages: ['1', '2'] },
    vendorItemId: '1',
  });
  expect(await requests[0]?.json()).toEqual({
    chat_id: '-100',
    text: 'hello',
    link_preview_options: { is_disabled: true },
  });
  const form = await requests[1]?.formData();
  expect(form?.get('chat_id')).toBe('-100');
  expect(await (form?.get('document') as File).text()).toBe('bytes of a.txt');
  // The text is in the chat, so the refused file must not make the whole call look undone.
  await expect(native.execute(context, 'send_message', args)).rejects.toMatchObject({
    code: 'run.outcome_unknown',
  });
  // Without the file nothing is sent at all.
  await expect(native.execute(telegram, 'send_message', args)).rejects.toMatchObject({
    code: 'integrations.method_unavailable',
  });
  await expect(
    native.execute(telegram, 'send_message', { chat_id: '../x', text: 'a' }),
  ).rejects.toMatchObject({ code: 'tool.invalid_input' });
  expect(requests).toHaveLength(4);
});

it('L16 AC 32: Discord notifies nobody and is asked once', async () => {
  const { native, requests } = fixture([
    Response.json({ id: '11' }),
    Response.json({ id: '12' }),
    new Response(null, { status: 204 }),
    Response.json([{ id: '1', name: 'Team', permissions: '8' }]),
    Response.json([{ id: '2', name: 'general', type: 0 }]),
    new Response(null, { status: 502 }),
  ]);
  const args = { channel_id: '42', content: '@everyone look', flags: 4 };
  expect(await native.execute(discord, 'send_message', args)).toMatchObject({ vendorItemId: '11' });
  expect(await requests[0]?.json()).toEqual({
    content: '@everyone look',
    flags: 4,
    allowed_mentions: { parse: [] },
  });
  await native.execute({ ...discord, readAttachment }, 'reply', {
    ...args,
    attachments: ['a.txt'],
  });
  const form = await requests[1]?.formData();
  expect(JSON.parse(String(form?.get('payload_json')))).toMatchObject({
    allowed_mentions: { parse: [] },
  });
  expect(form?.get('files[0]')).toBeInstanceOf(File);
  await native.execute(discord, 'add_reaction', {
    channel_id: '42',
    message_id: '11',
    emoji: 'a/b',
  });
  expect(requests[2]?.url).toBe(
    'https://discord.com/api/v10/channels/42/messages/11/reactions/a%2Fb/@me',
  );
  expect((await native.execute(discord, 'list_guilds', {})).data).toEqual([
    { id: '1', name: 'Team' },
  ]);
  expect((await native.execute(discord, 'list_channels', { guild_id: '1' })).data).toEqual([
    { id: '2', name: 'general', type: 0 },
  ]);
  await expect(native.execute(discord, 'send_message', args)).rejects.toMatchObject({
    code: 'run.outcome_unknown',
  });
  expect(requests).toHaveLength(6);
});

it('L16 AC 32: a WhatsApp text outside the window needs a template and costs no call', async () => {
  const sent = () => Response.json({ messages: [{ id: 'wamid.1' }] });
  const { native, requests } = fixture([
    sent(),
    Response.json({ error: { code: 131_047, message: 'synthetic' } }, { status: 400 }),
    sent(),
  ]);
  const text = { to: '4915123', text: 'hi' };
  const needs = { code: 'integrations.whatsapp_template_required' };
  await expect(
    native.execute({ ...whatsapp, chats: chats(false) }, 'send_text', text),
  ).rejects.toMatchObject(needs);
  expect(requests).toHaveLength(0);
  const open = { ...whatsapp, chats: chats(true) };
  expect(await native.execute(open, 'send_text', text)).toMatchObject({ vendorItemId: 'wamid.1' });
  expect(requests[0]?.url).toBe('https://graph.facebook.com/v24.0/555/messages');
  expect(await requests[0]?.json()).toMatchObject({
    to: '4915123',
    type: 'text',
    text: { body: 'hi', preview_url: false },
  });
  // The vendor's clock decides in the end.
  await expect(native.execute(open, 'send_text', text)).rejects.toMatchObject(needs);
  await native.execute({ ...whatsapp, chats: chats(false) }, 'send_template', {
    to: '4915123',
    name: 'follow_up',
    language: 'en_US',
    parameters: ['42'],
  });
  expect(await requests[2]?.json()).toMatchObject({
    type: 'template',
    template: {
      name: 'follow_up',
      language: { code: 'en_US' },
      components: [{ type: 'body', parameters: [{ type: 'text', text: '42' }] }],
    },
  });
});

it('L16 AC 32: WhatsApp conversations come from the bridge and templates from the account', async () => {
  const { native, requests } = fixture([
    Response.json({
      data: [
        { name: 'a', language: 'en', status: 'APPROVED', category: 'UTILITY', secret: 'extra' },
      ],
    }),
  ]);
  const context = { ...whatsapp, chats: chats(true) };
  expect((await native.execute(context, 'list_conversations', {})).data).toEqual(
    chats(true).list(),
  );
  expect(requests).toHaveLength(0);
  expect((await native.execute(context, 'list_templates', {})).data).toEqual([
    { name: 'a', language: 'en', status: 'APPROVED', category: 'UTILITY' },
  ]);
  expect(requests[0]?.url).toContain('/v24.0/900/message_templates?');
  // Before the first delivery the business account is unknown.
  await expect(
    native.execute(
      { ...context, chats: { ...chats(true), businessId: vi.fn(() => null) } },
      'list_templates',
      {},
    ),
  ).rejects.toMatchObject({ code: 'integrations.method_unavailable' });
});
