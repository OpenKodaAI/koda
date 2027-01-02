import type { Message, MessageBlock } from '@/domain';
import { cardCover, videoPoster } from './chat-media';
import { ago, DAY, fromNow, HOUR } from './time';

/**
 * Cards of services in the `dm-rune` showcase (L08 §9.4): what Rune found in the mail, on the board,
 * in the calendar and in the files about the launch. Their actions work in the web preview.
 */

const conversationId = 'dm-rune';
const rune = { kind: 'agent', agentId: 'rune' } as const;
const maya = { kind: 'user' } as const;

const mails: MessageBlock = {
  type: 'service',
  integrationId: 'gmail',
  accountId: 'gm-billing',
  toolCallId: 'svc-mail',
  outcome: 'found',
  items: [
    {
      kind: 'message',
      ref: '18f3a1c2',
      title: 'VAT number missing on our invoice',
      text: 'Hi, we upgraded to Business yesterday and the invoice does not show our VAT number. Could you send a corrected one before Friday?',
      url: 'https://mail.google.com/mail/u/0/#inbox/18f3a1c2',
      people: [{ name: 'Ines Moreau', role: 'from' }],
      at: ago(26),
      unread: true,
      attachments: 1,
      actions: ['reply', 'archive', 'delete'],
    },
    {
      kind: 'message',
      ref: '18f39e70',
      title: 'Re: annual plan for 40 seats',
      text: 'The new pricing page answers most of it. One question: is the discount per seat or on the total?',
      url: 'https://mail.google.com/mail/u/0/#inbox/18f39e70',
      people: [{ name: 'Daniel Okafor', role: 'from' }],
      at: ago(3 * HOUR),
      unread: true,
      actions: ['reply', 'archive', 'delete'],
    },
    {
      kind: 'message',
      ref: '18f38b04',
      title: 'Loved the one-tap checkout',
      text: 'Took me ten seconds. Just wanted to say that.',
      url: 'https://mail.google.com/mail/u/0/#inbox/18f38b04',
      people: [{ name: 'Priya Nair', role: 'from' }],
      at: ago(DAY + 2 * HOUR),
      actions: ['reply', 'archive', 'delete'],
      done: { action: 'reply', at: ago(DAY) },
    },
  ],
};

const issue: MessageBlock = {
  type: 'service',
  integrationId: 'linear',
  toolCallId: 'svc-issue',
  outcome: 'created',
  items: [
    {
      kind: 'issue',
      ref: 'f2b1c9',
      key: 'WEB-318',
      title: 'Show the VAT number on invoices for Business plans',
      text: 'Customers who add a VAT number after they upgrade get an invoice without it. Read it when the invoice is made, and offer to send the corrected one again.',
      url: 'https://linear.app/acme/issue/WEB-318',
      state: { label: 'Todo', tone: 'neutral' },
      priority: 'High',
      people: [{ name: 'Maya Costa', role: 'assignee' }],
      labels: ['billing', 'launch'],
      dueAt: fromNow(3 * DAY),
      place: 'Web',
      actions: ['complete', 'comment', 'cancel'],
    },
  ],
};

const mockup: MessageBlock = {
  type: 'service',
  integrationId: 'figma',
  toolCallId: 'svc-design',
  outcome: 'found',
  items: [
    {
      kind: 'design',
      ref: '412:88',
      title: 'Invoice, with VAT number',
      image: cardCover({ hue: 265, pattern: 'stack', kicker: 'Acme', title: 'Invoice' }),
      url: 'https://www.figma.com/design/acme/Billing?node-id=412-88',
      place: 'Billing',
      people: [{ name: 'Juno Park', role: 'author' }],
      at: ago(5 * HOUR),
    },
  ],
};

const videos: MessageBlock = {
  type: 'service',
  integrationId: 'youtube',
  toolCallId: 'svc-video',
  outcome: 'found',
  items: [
    {
      kind: 'video',
      ref: 'aX41kQ',
      title: 'Checkout v2 in 90 seconds',
      image: videoPoster({ hue: 265, pattern: 'stack', kicker: 'Tour', title: 'Checkout v2' }),
      url: 'https://www.youtube.com/watch?v=aX41kQ',
      place: 'Acme',
      durationSeconds: 92,
      views: 18_420,
      likes: 1_204,
      at: ago(2 * DAY),
    },
    {
      kind: 'video',
      ref: 'pL09zz',
      title: 'How we price Acme, and why we changed it',
      image: videoPoster({ hue: 160, pattern: 'bars', kicker: 'Talk', title: 'How we price' }),
      url: 'https://www.youtube.com/watch?v=pL09zz',
      place: 'Acme',
      durationSeconds: 754,
      views: 3_150,
      likes: 288,
      at: ago(6 * DAY),
    },
  ],
};

export const serviceShowcaseMessages: Message[] = [
  {
    id: 'rune-s1',
    conversationId,
    author: maya,
    createdAt: ago(20),
    blocks: [{ type: 'text', markdown: 'Did customers write to billing about the launch?' }],
  },
  {
    id: 'rune-s2',
    conversationId,
    author: rune,
    createdAt: ago(18),
    blocks: [
      {
        type: 'text',
        markdown: 'Three mails. One is a real problem: a Business invoice without the VAT number.',
      },
      mails,
      { type: 'text', markdown: 'I opened an issue for it. Juno already has the layout.' },
      issue,
      mockup,
      { type: 'text', markdown: 'The videos do well, too.' },
      videos,
    ],
  },
];
