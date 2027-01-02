import type { ServiceBlock, ServiceItem } from '@/domain';
import { clockNow } from '@/shared/live';

/**
 * One card of every kind and of many services (L08 §9.4), as the Core builds them. Nothing here is
 * read from a service: the names, texts and numbers are made up.
 */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const ago = (ms: number) => new Date(clockNow() - ms).toISOString();
/** A clock time on a day near today, in UTC. */
const on = (days: number, hour: number, minute = 0) => {
  const day = new Date(clockNow() + days * DAY);
  day.setUTCHours(hour, minute, 0, 0);
  return day.toISOString();
};

/** A flat drawing in two tones, in the place of a picture that a service sends. */
function picture(hue: number, shape: 'page' | 'person' | 'bottle' | 'hills' | 'chair'): string {
  const ink = `oklch(0.94 0.04 ${hue})`;
  const mid = `oklch(0.72 0.13 ${hue})`;
  const shapes = {
    page: `<rect x="90" y="60" width="460" height="300" rx="18" fill="${ink}"/><rect x="120" y="92" width="130" height="18" rx="9" fill="${mid}"/><rect x="120" y="140" width="400" height="64" rx="12" fill="${mid}" opacity=".45"/><rect x="120" y="224" width="190" height="104" rx="12" fill="${mid}" opacity=".3"/><rect x="330" y="224" width="190" height="104" rx="12" fill="${mid}" opacity=".3"/>`,
    person: `<circle cx="320" cy="160" r="74" fill="${ink}"/><path d="M160 400c0-98 72-150 160-150s160 52 160 150z" fill="${ink}"/>`,
    bottle: `<rect x="292" y="58" width="56" height="52" rx="10" fill="${ink}"/><path d="M262 150q0-36 30-44h56q30 8 30 44v186q0 26-26 26h-64q-26 0-26-26z" fill="${ink}"/><rect x="262" y="196" width="116" height="84" fill="${mid}"/>`,
    hills: `<circle cx="470" cy="118" r="46" fill="${ink}"/><path d="M0 400 190 190l120 130 90-90 240 170z" fill="${ink}" opacity=".75"/><path d="M0 400 90 300l130 100z" fill="${mid}"/>`,
    chair: `<path d="M232 70h176q22 0 22 22v130H210V92q0-22 22-22z" fill="${ink}"/><rect x="186" y="232" width="268" height="46" rx="20" fill="${ink}"/><path d="M222 278h22l-20 88h-20zM396 278h22l18 88h-20z" fill="${ink}"/>`,
  };
  const doc = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 400" width="640" height="400"><rect width="640" height="400" fill="oklch(0.48 0.13 ${hue})"/>${shapes[shape]}</svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(doc)}`;
}

let calls = 0;
function card(
  integrationId: string,
  outcome: ServiceBlock['outcome'],
  items: ServiceItem[],
  more?: number,
): ServiceBlock {
  calls += 1;
  return {
    type: 'service',
    integrationId,
    toolCallId: `gallery-${calls}`,
    outcome,
    items,
    ...(more === undefined ? {} : { more }),
  };
}

export const serviceCards: { title: string; blocks: ServiceBlock[] }[] = [
  {
    title: 'Messages',
    blocks: [
      card(
        'gmail',
        'found',
        [
          {
            kind: 'message',
            ref: 'm1',
            title: 'Contract for the spring campaign',
            text: 'I attached the signed version. Can you confirm the start date with the studio?',
            url: 'https://mail.google.com/mail/u/0/#inbox/m1',
            people: [{ name: 'Helena Brandt', role: 'from' }],
            at: ago(12 * MINUTE),
            unread: true,
            attachments: 2,
            actions: ['reply', 'archive', 'delete'],
          },
          {
            kind: 'message',
            ref: 'm2',
            title: 'Your order has shipped',
            text: 'It arrives on Thursday between 9:00 and 12:00.',
            url: 'https://mail.google.com/mail/u/0/#inbox/m2',
            people: [{ name: 'Nordic Paper', role: 'from' }],
            at: ago(2 * HOUR),
            actions: ['reply', 'archive', 'delete'],
          },
          {
            kind: 'message',
            ref: 'm3',
            title: 'Re: seats for the offsite',
            text: 'We are 14 now. Same hotel as last year would be great.',
            people: [{ name: 'Tomás Rivera', role: 'from' }],
            at: ago(5 * HOUR),
            unread: true,
            actions: ['reply', 'archive', 'delete'],
          },
          {
            kind: 'message',
            ref: 'm4',
            title: 'Draft of the press release',
            people: [{ name: 'Aiko Sato', role: 'from' }],
            at: ago(DAY),
            done: { action: 'archive', at: ago(3 * MINUTE) },
            actions: ['reply'],
          },
          {
            kind: 'message',
            ref: 'm5',
            title: 'Minutes of Monday',
            people: [{ name: 'Lena Fischer', role: 'from' }],
            at: ago(2 * DAY),
            actions: ['reply', 'archive'],
          },
        ],
        7,
      ),
      card('slack', 'found', [
        {
          kind: 'message',
          ref: '1712.44',
          title: 'The staging link gives me a 404 since this morning. Is somebody on it?',
          url: 'https://acme.slack.com/archives/C1/p1712',
          place: '#web-launch',
          people: [{ name: 'Priya Nair', role: 'from' }],
          at: ago(8 * MINUTE),
          actions: ['reply'],
        },
      ]),
      card('whatsapp', 'sent', [
        {
          kind: 'message',
          ref: 'w1',
          title: 'Your table is booked for Friday at 20:00. See you there!',
          people: [{ name: 'Marco Bianchi', role: 'to' }],
          at: ago(MINUTE),
          state: { label: 'Delivered', tone: 'success' },
        },
      ]),
    ],
  },
  {
    title: 'Events',
    blocks: [
      card('google-calendar', 'found', [
        {
          kind: 'event',
          ref: 'e1',
          title: 'Launch review',
          at: on(0, 17),
          until: on(0, 17, 45),
          location: 'Room 4',
          joinUrl: 'https://meet.google.com/abc-defg-hij',
          url: 'https://calendar.google.com/event?eid=e1',
          people: [
            { name: 'Helena Brandt', role: 'attendee' },
            { name: 'Tomás Rivera', role: 'attendee' },
            { name: 'Aiko Sato', role: 'attendee' },
            { name: 'Priya Nair', role: 'attendee' },
          ],
          actions: ['accept', 'decline'],
        },
        {
          kind: 'event',
          ref: 'e2',
          title: 'Company day',
          at: on(3, 0),
          allDay: true,
          url: 'https://calendar.google.com/event?eid=e2',
          place: 'Team',
        },
      ]),
      card('google-calendar', 'created', [
        {
          kind: 'event',
          ref: 'e3',
          title: 'Interview with Daniel Okafor',
          text: 'Portfolio first, then the exercise. Aiko asks about research, Priya about motion.',
          at: on(1, 14),
          until: on(1, 15),
          location: 'Online',
          joinUrl: 'https://meet.google.com/xyz-abcd-efg',
          url: 'https://calendar.google.com/event?eid=e3',
          people: [
            { name: 'Daniel Okafor', role: 'attendee' },
            { name: 'Aiko Sato', role: 'attendee' },
            { name: 'Priya Nair', role: 'attendee' },
          ],
          actions: ['cancel'],
        },
      ]),
    ],
  },
  {
    title: 'Files and pages',
    blocks: [
      card('google-drive', 'found', [
        {
          kind: 'file',
          ref: 'f1',
          title: 'Budget 2026.xlsx',
          mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          sizeBytes: 482_113,
          at: ago(4 * HOUR),
          place: 'Finance',
          url: 'https://drive.google.com/file/d/f1',
          people: [{ name: 'Lena Fischer', role: 'owner' }],
          actions: ['share', 'delete'],
        },
        {
          kind: 'file',
          ref: 'f2',
          title: 'Campaign photos',
          folder: true,
          at: ago(3 * DAY),
          url: 'https://drive.google.com/drive/folders/f2',
          actions: ['share'],
        },
        {
          kind: 'file',
          ref: 'f3',
          title: 'hero-final.jpg',
          mime: 'image/jpeg',
          sizeBytes: 3_884_102,
          image: picture(40, 'hills'),
          at: ago(6 * DAY),
          place: 'Campaign photos',
          url: 'https://drive.google.com/file/d/f3',
        },
      ]),
      card('dropbox', 'found', [
        {
          kind: 'file',
          ref: 'd1',
          title: 'team-portrait.png',
          mime: 'image/png',
          sizeBytes: 1_204_331,
          image: picture(300, 'person'),
          at: ago(9 * DAY),
          place: 'Press kit',
          url: 'https://www.dropbox.com/s/d1',
          actions: ['share', 'delete'],
        },
      ]),
      card('notion', 'changed', [
        {
          kind: 'page',
          ref: 'n1',
          title: 'How we ship',
          text: 'Every change has one owner. It goes to staging first, and the owner looks at it there with the eyes of a customer. Then it goes live in the morning, never on a Friday.',
          url: 'https://www.notion.so/n1',
          place: 'Handbook',
          people: [{ name: 'Aiko Sato', role: 'author' }],
          at: ago(20 * MINUTE),
          actions: ['comment', 'archive'],
        },
      ]),
      card('confluence', 'found', [
        {
          kind: 'page',
          ref: 'c1',
          title: 'Runbook: payments are slow',
          text: 'Check the queue first. If it is longer than a thousand, add a worker and wait five minutes before anything else.',
          place: 'Operations',
          at: ago(12 * DAY),
          url: 'https://acme.atlassian.net/wiki/c1',
        },
        {
          kind: 'page',
          ref: 'c2',
          title: 'Runbook: sign-in fails',
          text: 'Most of the time a certificate ended. The list of them is on the next page.',
          place: 'Operations',
          at: ago(40 * DAY),
          url: 'https://acme.atlassian.net/wiki/c2',
        },
      ]),
    ],
  },
  {
    title: 'Issues',
    blocks: [
      card('linear', 'found', [
        {
          kind: 'issue',
          ref: 'i1',
          key: 'ENG-412',
          title: 'Checkout forgets the discount after a reload',
          state: { label: 'In Progress', tone: 'warning' },
          priority: 'Urgent',
          people: [{ name: 'Tomás Rivera', role: 'assignee' }],
          labels: ['checkout', 'bug'],
          dueAt: on(2, 0),
          url: 'https://linear.app/acme/issue/ENG-412',
          actions: ['complete', 'comment', 'cancel'],
        },
        {
          kind: 'issue',
          ref: 'i2',
          key: 'ENG-398',
          title: 'Let people pay with a bank transfer',
          state: { label: 'Backlog', tone: 'neutral' },
          priority: 'Low',
          url: 'https://linear.app/acme/issue/ENG-398',
          actions: ['complete', 'comment', 'cancel'],
        },
        {
          kind: 'issue',
          ref: 'i3',
          key: 'ENG-377',
          title: 'Read the address from the browser',
          state: { label: 'Done', tone: 'success' },
          people: [{ name: 'Priya Nair', role: 'assignee' }],
          url: 'https://linear.app/acme/issue/ENG-377',
        },
      ]),
      card('jira', 'created', [
        {
          kind: 'issue',
          ref: 'j1',
          key: 'SHOP-77',
          title: 'Show the delivery day before the payment',
          text: 'People leave because they do not know when it arrives. The carrier gives us the day for each postcode.\n\nDone when the day is under the address, in the language of the shop.',
          state: { label: 'To Do', tone: 'neutral' },
          priority: 'Medium',
          people: [{ name: 'Helena Brandt', role: 'assignee' }],
          labels: ['delivery', 'conversion'],
          url: 'https://acme.atlassian.net/browse/SHOP-77',
          actions: ['complete', 'comment', 'delete'],
        },
      ]),
      card('trello', 'deleted', [
        {
          kind: 'issue',
          ref: 't1',
          title: 'Order stickers',
          place: 'Office',
          url: 'https://trello.com/c/t1',
        },
      ]),
    ],
  },
  {
    title: 'Designs',
    blocks: [
      card('figma', 'found', [
        {
          kind: 'design',
          ref: '12:4',
          title: 'Pricing, desktop',
          image: picture(265, 'page'),
          url: 'https://www.figma.com/design/f?node-id=12-4',
          place: 'Website',
          people: [{ name: 'Aiko Sato', role: 'author' }],
          at: ago(3 * HOUR),
          actions: ['comment'],
        },
      ]),
      card('figma', 'found', [
        {
          kind: 'design',
          ref: '12:5',
          title: 'Checkout, step 1',
          image: picture(180, 'page'),
          url: 'https://www.figma.com/design/f?node-id=12-5',
          place: 'Website',
        },
        {
          kind: 'design',
          ref: '12:6',
          title: 'Checkout, step 2',
          url: 'https://www.figma.com/design/f?node-id=12-6',
          place: 'Website',
        },
      ]),
    ],
  },
  {
    title: 'Deployments and alerts',
    blocks: [
      card('vercel', 'found', [
        {
          kind: 'deployment',
          ref: 'v1',
          title: 'acme-web',
          state: { label: 'Ready', tone: 'success' },
          place: 'Production',
          branch: 'main',
          commit: '9f3c1ab27d41',
          durationSeconds: 48,
          at: ago(14 * MINUTE),
          url: 'https://vercel.com/acme/web/v1',
          actions: ['redeploy'],
        },
        {
          kind: 'deployment',
          ref: 'v2',
          title: 'acme-web',
          state: { label: 'Error', tone: 'danger' },
          place: 'Preview',
          branch: 'feat/bank-transfer',
          commit: '77ab0c9e1123',
          durationSeconds: 31,
          at: ago(HOUR),
          url: 'https://vercel.com/acme/web/v2',
          actions: ['redeploy'],
        },
        {
          kind: 'deployment',
          ref: 'v3',
          title: 'acme-docs',
          state: { label: 'Building', tone: 'info' },
          place: 'Preview',
          branch: 'docs/new-start',
          at: ago(MINUTE),
          url: 'https://vercel.com/acme/docs/v3',
          actions: ['cancel'],
        },
      ]),
      card('vercel', 'created', [
        {
          kind: 'deployment',
          ref: 'v4',
          title: 'acme-web',
          text: 'Keep the discount after a reload',
          state: { label: 'Ready', tone: 'success' },
          place: 'Preview',
          branch: 'fix/discount',
          commit: '1c0de5a9b8f7',
          durationSeconds: 52,
          people: [{ name: 'Tomás Rivera', role: 'author' }],
          at: ago(4 * MINUTE),
          url: 'https://vercel.com/acme/web/v4',
          actions: ['promote', 'redeploy'],
        },
      ]),
      card('sentry', 'found', [
        {
          kind: 'alert',
          ref: 's1',
          key: 'WEB-9F',
          title: "TypeError: Cannot read properties of undefined (reading 'total')",
          text: 'src/checkout/summary.ts in applyDiscount',
          state: { label: 'Unresolved', tone: 'danger' },
          place: 'acme-web',
          count: 12_480,
          users: 1_932,
          at: ago(2 * MINUTE),
          url: 'https://acme.sentry.io/issues/s1',
          actions: ['resolve', 'archive', 'comment'],
        },
      ]),
      card('pagerduty', 'found', [
        {
          kind: 'alert',
          ref: 'p1',
          title: 'Queue of payments is longer than 1,000',
          state: { label: 'Triggered', tone: 'danger' },
          priority: 'P1',
          people: [{ name: 'Priya Nair', role: 'assignee' }],
          at: ago(6 * MINUTE),
          url: 'https://acme.pagerduty.com/incidents/p1',
          actions: ['acknowledge', 'resolve', 'note'],
        },
        {
          kind: 'alert',
          ref: 'p2',
          title: 'Certificate of api.acme.com ends in 7 days',
          state: { label: 'Acknowledged', tone: 'warning' },
          at: ago(5 * HOUR),
          url: 'https://acme.pagerduty.com/incidents/p2',
          actions: ['resolve', 'note'],
          done: { action: 'acknowledge', at: ago(4 * HOUR) },
        },
      ]),
    ],
  },
  {
    title: 'Payments, contacts and products',
    blocks: [
      card('stripe', 'found', [
        {
          kind: 'payment',
          ref: 'in_1',
          key: 'INV-0042',
          title: 'Business plan, 40 seats',
          amount: { value: 1_960, currency: 'EUR' },
          state: { label: 'Open', tone: 'warning' },
          people: [{ name: 'Moreau & Fils', role: 'customer' }],
          dueAt: on(5, 0),
          url: 'https://dashboard.stripe.com/invoices/in_1',
          actions: ['send', 'cancel'],
        },
        {
          kind: 'payment',
          ref: 'in_2',
          key: 'INV-0041',
          title: 'Team plan, 12 seats',
          amount: { value: 348.5, currency: 'EUR' },
          state: { label: 'Paid', tone: 'success' },
          people: [{ name: 'Okafor Studio', role: 'customer' }],
          at: ago(DAY),
          url: 'https://dashboard.stripe.com/invoices/in_2',
        },
      ]),
      card('stripe', 'created', [
        {
          kind: 'payment',
          ref: 'in_3',
          key: 'INV-0043',
          title: 'Workshop, one day',
          amount: { value: 2_400, currency: 'BRL' },
          state: { label: 'Draft', tone: 'neutral' },
          people: [{ name: 'Nordic Paper', role: 'customer' }],
          email: 'accounts@nordicpaper.example',
          dueAt: on(14, 0),
          url: 'https://dashboard.stripe.com/invoices/in_3',
          actions: ['send', 'delete'],
        },
      ]),
      card('hubspot', 'found', [
        {
          kind: 'contact',
          ref: 'h1',
          title: 'Ines Moreau',
          company: 'Moreau & Fils',
          email: 'ines@moreau.example',
          phone: '+33 1 55 50 10 20',
          state: { label: 'Customer', tone: 'success' },
          people: [{ name: 'Helena Brandt', role: 'owner' }],
          url: 'https://app.hubspot.com/contacts/1/h1',
          actions: ['note'],
        },
      ]),
      card('hubspot', 'found', [
        {
          kind: 'contact',
          ref: 'h2',
          title: 'Daniel Okafor',
          company: 'Okafor Studio',
          email: 'daniel@okafor.example',
          url: 'https://app.hubspot.com/contacts/1/h2',
          actions: ['note'],
        },
        { kind: 'contact', ref: 'h3', title: 'Marco Bianchi', phone: '+39 02 5550 1234' },
      ]),
      card('shopify', 'found', [
        {
          kind: 'product',
          ref: 'sp1',
          title: 'Steel bottle, 750 ml',
          image: picture(200, 'bottle'),
          amount: { value: 29, currency: 'EUR' },
          stock: 142,
          state: { label: 'Active', tone: 'success' },
          url: 'https://admin.shopify.com/store/acme/products/sp1',
        },
        {
          kind: 'product',
          ref: 'sp2',
          title: 'Reading chair',
          image: picture(60, 'chair'),
          amount: { value: 389, currency: 'EUR' },
          stock: 0,
          url: 'https://admin.shopify.com/store/acme/products/sp2',
        },
      ]),
      card('shopify', 'changed', [
        {
          kind: 'product',
          ref: 'sp3',
          title: 'Steel bottle, 500 ml',
          text: 'Keeps water cold for a day and tea hot for half of one. Fits the holder of a bike.',
          image: picture(160, 'bottle'),
          amount: { value: 24, currency: 'EUR' },
          stock: 8,
          url: 'https://admin.shopify.com/store/acme/products/sp3',
        },
      ]),
    ],
  },
  {
    title: 'Videos and media',
    blocks: [
      card('youtube', 'found', [
        {
          kind: 'video',
          ref: 'y1',
          title: 'We rebuilt our checkout in six weeks. Here is what went wrong',
          image: picture(20, 'page'),
          place: 'Acme',
          durationSeconds: 754,
          views: 184_200,
          likes: 9_310,
          at: ago(4 * DAY),
          url: 'https://www.youtube.com/watch?v=y1',
        },
        {
          kind: 'video',
          ref: 'y2',
          title: 'A tour of the studio',
          remoteImage: { url: 'https://i.ytimg.com/vi/y2/hq.jpg', host: 'i.ytimg.com' },
          place: 'Acme',
          durationSeconds: 92,
          views: 3_120,
          url: 'https://www.youtube.com/watch?v=y2',
        },
      ]),
      card('vidiq', 'found', [
        {
          kind: 'video',
          ref: 'q1',
          title: 'How to price a small product',
          image: picture(130, 'person'),
          place: 'Founders at work',
          durationSeconds: 1_284,
          views: 1_240_000,
          likes: 48_100,
          at: ago(70 * DAY),
          url: 'https://www.youtube.com/watch?v=q1',
        },
      ]),
      card('magnific', 'created', [
        {
          kind: 'media',
          ref: 'g1',
          media: 'image',
          title: 'Hills at sunset, 4K',
          image: picture(50, 'hills'),
          at: ago(MINUTE),
          url: 'https://www.magnific.com/creations/g1',
        },
        {
          kind: 'media',
          ref: 'g2',
          media: 'image',
          title: 'Portrait, soft light',
          image: picture(330, 'person'),
          at: ago(2 * MINUTE),
          url: 'https://www.magnific.com/creations/g2',
        },
        {
          kind: 'media',
          ref: 'g3',
          media: 'image',
          title: 'Hills at night',
          progress: 62,
        },
        {
          kind: 'media',
          ref: 'g4',
          media: 'model',
          title: 'Chair',
          image: picture(90, 'chair'),
          at: ago(5 * MINUTE),
          url: 'https://www.magnific.com/creations/g4',
        },
      ]),
      card('higgsfield', 'created', [
        {
          kind: 'media',
          ref: 'x1',
          media: 'video',
          title: 'Slow push towards the bottle on a wet table',
          image: picture(220, 'bottle'),
          durationSeconds: 8,
          at: ago(3 * MINUTE),
          url: 'https://higgsfield.ai/x1',
        },
      ]),
    ],
  },
  {
    title: 'Rows and the rest',
    blocks: [
      card('postgres', 'found', [
        {
          kind: 'rows',
          ref: 'r1',
          title: 'Sign-ups by plan',
          text: 'select plan, count(*) as people, sum(seats) as seats from accounts group by plan',
          place: 'production',
          rows: {
            columns: ['plan', 'people', 'seats', 'first', 'last'],
            rows: [
              ['starter', '1204', '1204', '2026-01-04', '2026-12-30'],
              ['team', '486', '5832', '2026-01-09', '2026-12-31'],
              ['business', '71', '3120', '2026-02-02', '2026-12-28'],
              ['trial', '2310', '2310', '2026-01-02', '2027-01-01'],
            ],
            total: 18,
          },
        },
      ]),
      card('docker', 'found', [
        {
          kind: 'resource',
          ref: 'k1',
          title: 'acme-db',
          text: 'postgres:17-alpine',
          state: { label: 'running', tone: 'success' },
          key: '4f1c02ab',
          at: ago(2 * DAY),
          actions: ['restart', 'delete'],
        },
        {
          kind: 'resource',
          ref: 'k2',
          title: 'acme-worker',
          text: 'acme/worker:1.18',
          state: { label: 'exited (1)', tone: 'danger' },
          key: '91be77d0',
          actions: ['restart', 'delete'],
        },
      ]),
      card('hugging-face', 'found', [
        {
          kind: 'resource',
          ref: 'hf1',
          title: 'acme/tiny-reader',
          text: 'A small model that reads receipts and gives back the amounts.',
          labels: ['image-to-text', 'receipts'],
          likes: 318,
          people: [{ name: 'Acme', role: 'owner' }],
          url: 'https://huggingface.co/acme/tiny-reader',
        },
      ]),
      // What a service that says almost nothing leaves: a name, and no invented facts.
      card('zapier', 'changed', [{ kind: 'resource', title: 'New lead to the team channel' }]),
    ],
  },
];
