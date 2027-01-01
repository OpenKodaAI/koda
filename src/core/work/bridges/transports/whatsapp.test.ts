import { expect, it } from 'vitest';
import { fillTemplate } from './whatsapp-template';
import { readDelivery } from './whatsapp-webhook';

const chosen = { name: 'answer', language: 'en' };
const answer = (components: object[], extra: object = {}) => ({
  data: [{ ...chosen, status: 'APPROVED', components, ...extra }],
});
const body = (text: string) => ({ type: 'BODY', text });
const sentText = (filled: ReturnType<typeof fillTemplate>) =>
  (
    filled?.template['components'] as { parameters: { text: string; parameter_name?: string }[] }[]
  )[0]?.parameters[0];

it('L18 AC 61: a template carries the reply in its one variable, on one line', () => {
  const one = answer([body('News: {{1}} Bye.'), { type: 'FOOTER', text: 'Koda' }]);
  const filled = fillTemplate(one, chosen, 'Two\n\tboats     leave');
  expect(filled?.whole).toBe(true);
  expect(sentText(filled)).toEqual({ type: 'text', text: 'Two boats leave' });
  const long = fillTemplate(one, chosen, 'x'.repeat(2_000));
  expect(long?.whole).toBe(false);
  // The words around the variable count too.
  expect(sentText(long)?.text).toHaveLength(1_024 - 'News:  Bye.'.length);
  const named = answer([body('{{ words }}')], { parameter_format: 'NAMED' });
  expect(sentText(fillTemplate(named, chosen, 'Yes'))?.parameter_name).toBe('words');
  const fixed = fillTemplate(answer([body('You have an answer.')]), chosen, 'Yes');
  expect(fixed).toEqual({
    template: { name: 'answer', language: { code: 'en' } },
    whole: false,
  });
});

it.each([
  ['another language', { data: [{ ...answer([body('Hi')]).data[0], language: 'pt_BR' }] }],
  ['not approved', answer([body('Hi')], { status: 'PENDING' })],
  ['two variables', answer([body('{{1}} and {{2}}')])],
  ['a picture', answer([{ type: 'HEADER', format: 'IMAGE' }, body('{{1}}')])],
  [
    'a variable in the title',
    answer([{ type: 'HEADER', format: 'TEXT', text: '{{1}}' }, body('Hi')]),
  ],
  [
    'a link to fill',
    answer([
      { type: 'BUTTONS', buttons: [{ type: 'URL', url: 'https://example.org/{{1}}' }] },
      body('{{1}}'),
    ]),
  ],
  ['no list', { error: 'gone' }],
])('L18 AC 61: a template with %s is not sent', (_name, list) => {
  expect(fillTemplate(list, chosen, 'Yes')).toBeNull();
});

const delivery = (value: object, field = 'messages') => ({
  object: 'whatsapp_business_account',
  entry: [{ id: 'biz', changes: [{ field, value }] }],
});
const metadata = { phone_number_id: '10' };
const hello = { from: '7', id: 'wamid.1', timestamp: '1700000000', text: { body: 'Hello' } };

it('L16 AC 32: a WhatsApp delivery is read for its own number only', () => {
  const contacts = [{ wa_id: '7', profile: { name: 'Ana' } }];
  const read = readDelivery(delivery({ metadata, contacts, messages: [hello, { odd: 1 }] }), '10');
  expect(read.messages).toEqual([
    {
      chatId: '7',
      messageId: 'wamid.1',
      senderId: '7',
      senderName: 'Ana',
      group: false,
      text: 'Hello',
      files: [],
      sentAt: 1_700_000_000_000,
    },
  ]);
  for (const other of [
    delivery({ metadata: { phone_number_id: '11' }, messages: [hello] }),
    delivery({ metadata, messages: [hello] }, 'account_update'),
    { ...delivery({ metadata, messages: [hello] }), object: 'page' },
    'text',
    null,
  ])
    expect(readDelivery(other, '10').messages).toEqual([]);
  // "Read" and "delivered" are no messages.
  expect(readDelivery(delivery({ metadata, statuses: [{ id: 'x' }] }), '10').messages).toEqual([]);
});

it('L18 AC 60: voice notes and files of WhatsApp keep their names, and a group its own chat', () => {
  const audio = { id: 'm1', mime_type: 'audio/ogg; codecs=opus', voice: true };
  const document = { id: 'm2', filename: 'plan.pdf', caption: 'The plan' };
  const { text: _text, ...bare } = hello;
  const { messages } = readDelivery(
    delivery({
      metadata,
      messages: [
        { ...bare, audio },
        { ...bare, group_id: 'g', document },
      ],
    }),
    '10',
  );
  expect(
    messages.map(({ text, files, chatId, group }) => ({ text, files, chatId, group })),
  ).toEqual([
    {
      text: '',
      files: [{ ref: 'm1', name: 'voice.ogg', size: null, voice: true }],
      chatId: '7',
      group: false,
    },
    {
      text: 'The plan',
      files: [{ ref: 'm2', name: 'plan.pdf', size: null, voice: false }],
      chatId: 'g',
      group: true,
    },
  ]);
});
