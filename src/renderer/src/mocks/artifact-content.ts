import type { Artifact, ArtifactContent, ArtifactDocBlock, ArtifactSheet } from '@/domain';

/* Preview content for agent artifacts. Specific artifacts get tailored content; everything else
 * gets believable content for its type, seeded by its title. */

const capacity: ArtifactSheet[] = [
  {
    name: 'This week',
    formats: { 2: 'integer', 3: 'integer', 4: 'percent' },
    rows: [
      ['Agent', 'Focus', 'Tasks', 'Hours', 'Load'],
      ['Nova', 'Launch coordination', 6, 18, 0.72],
      ['Rune', 'Pricing config, Safari fix', 4, 31, 0.94],
      ['Echo', 'VAT research', 3, 12, 0.48],
      ['Juno', 'Reviews', 9, 22, 0.88],
      ['Pixel', 'Promo banner', 2, 14, 0.56],
      ['Sage', 'Changelog', 1, 4, 0.16],
      ['Bolt', 'CI watch', 5, 20, 0.8],
      ['Total', null, 30, 121, null],
    ],
  },
  {
    name: 'Next week',
    formats: { 2: 'integer', 3: 'integer' },
    rows: [
      ['Agent', 'Focus', 'Tasks', 'Hours'],
      ['Nova', 'Retro and follow-ups', 3, 10],
      ['Rune', 'Checkout cleanup', 5, 28],
      ['Juno', 'Reviews', 7, 18],
    ],
  },
];

const budget: ArtifactSheet[] = [
  {
    name: 'Budget',
    formats: { 1: 'currency', 2: 'currency', 3: 'percent' },
    rows: [
      ['Channel', 'Planned', 'Spent', 'Used'],
      ['Paid social', 12000, 9340, 0.778],
      ['Search', 8000, 8120, 1.015],
      ['Newsletter', 1500, 420, 0.28],
      ['Influencers', 6000, 3900, 0.65],
      ['Events', 4000, 0, 0],
      ['Content', 2500, 1980, 0.792],
      ['Total', 34000, 23760, 0.699],
    ],
  },
];

const genericSheet = (title: string): ArtifactSheet[] => [
  {
    name: 'Sheet1',
    formats: { 1: 'integer', 2: 'integer', 3: 'percent' },
    rows: [
      ['Item', 'Before', 'After', 'Change'],
      ...['checkout', 'cart', 'pricing', 'promo', 'account', 'vendor', 'polyfills', 'icons'].map(
        (name, i) => {
          const before = 40 + ((title.length * (i + 3)) % 90);
          const after = Math.round(before * (0.7 + ((i * 7) % 5) / 10));
          return [name, before, after, (after - before) / before];
        },
      ),
    ],
  },
];

const launchPlan: ArtifactDocBlock[][] = [
  [
    { kind: 'h1', text: 'Launch plan' },
    {
      kind: 'p',
      text: 'The public launch is Friday at 10:00 BRT. This plan lists owners, the timeline and how we roll back if checkout errors rise above 1%.',
    },
    { kind: 'h2', text: 'Owners' },
    {
      kind: 'table',
      rows: [
        ['Workstream', 'Owner', 'Reviewer'],
        ['Promo banner', 'Rune', 'Juno'],
        ['Pricing copy', 'Pixel', 'Maya'],
        ['VAT wording', 'Echo', 'Juno'],
        ['Release notes', 'Sage', 'Nova'],
      ],
    },
    { kind: 'h2', text: 'Timeline' },
    {
      kind: 'list',
      ordered: true,
      items: [
        'Thursday 18:00 — merge freeze',
        'Friday 09:30 — go/no-go',
        'Friday 10:00 — flag on for 10%',
        'Friday 14:00 — 100% if error rate is flat',
      ],
    },
  ],
  [
    { kind: 'h2', text: 'Rollback' },
    {
      kind: 'p',
      text: 'Turning the flag off restores the old pricing page within a minute. No migration runs, so rollback has no data cost.',
    },
    {
      kind: 'list',
      items: [
        'Bolt watches checkout errors and pages Nova above 1%.',
        'Juno confirms the rollback in #launch.',
        'Sage updates the status page.',
      ],
    },
    { kind: 'h2', text: 'Open questions' },
    { kind: 'p', text: 'Can pricing config reload without a deploy? Rune is checking (PR #412).' },
  ],
];

const testPlan: ArtifactDocBlock[][] = [
  [
    { kind: 'h1', text: 'Checkout test plan' },
    {
      kind: 'p',
      text: '22 cases across cards, wallets and promo codes. Each runs on Chrome, Safari and Firefox before the flag goes to 100%.',
    },
    {
      kind: 'table',
      rows: [
        ['Case', 'Area', 'Status'],
        ['Visa, 3-D Secure', 'Cards', 'Pass'],
        ['Apple Pay on Safari', 'Wallets', 'Fixed'],
        ['Expired promo code', 'Promo', 'Pass'],
        ['EU price with VAT', 'Pricing', 'Pending'],
        ['Retry after decline', 'Cards', 'Pass'],
      ],
    },
    { kind: 'h2', text: 'Out of scope' },
    { kind: 'p', text: 'Gift cards and invoices stay on the old flow until next quarter.' },
  ],
  [
    { kind: 'h2', text: 'Environments' },
    { kind: 'p', text: 'Staging mirrors production pricing.' },
  ],
];

const riskyChanges: ArtifactDocBlock[][] = [
  [
    { kind: 'h1', text: 'Risky changes this week' },
    {
      kind: 'p',
      text: 'Three pull requests touch payments. Ranked by blast radius, highest first.',
    },
    { kind: 'h2', text: '1. PR #412 — pricing config reload' },
    {
      kind: 'p',
      text: 'Reads plans at runtime. A bad file would break checkout for everyone, so it needs a schema check and a fallback.',
    },
    { kind: 'h2', text: '2. PR #409 — Safari tap fix' },
    { kind: 'p', text: 'Small change, but on the pay button. Covered by the new e2e case.' },
    { kind: 'h2', text: '3. PR #401 — currency rounding' },
    { kind: 'p', text: 'Affects BRL only. Low risk after the unit tests Juno asked for.' },
  ],
];

const copyReview: ArtifactDocBlock[][] = [
  [
    { kind: 'h1', text: 'Checkout copy review' },
    { kind: 'p', text: '14 suggestions, 9 accepted. Shorter labels, one idea per line.' },
    {
      kind: 'table',
      rows: [
        ['Before', 'After'],
        ['Proceed to payment', 'Pay now'],
        ['Apply your discount code here', 'Promo code'],
        ['Your order has been placed', 'Order confirmed'],
        ['Shipping information', 'Delivery'],
      ],
    },
    { kind: 'h2', text: 'Tone' },
    { kind: 'p', text: 'Plain verbs, no exclamation marks, numbers as digits.' },
  ],
];

const timelinePdf: ArtifactDocBlock[][] = [
  [
    { kind: 'h1', text: 'Launch timeline' },
    { kind: 'p', text: 'Friday, 10:00 BRT. Owners and checkpoints, printable.' },
    {
      kind: 'table',
      rows: [
        ['When', 'What', 'Owner'],
        ['Thu 18:00', 'Merge freeze', 'Rune'],
        ['Fri 09:30', 'Go / no-go', 'Nova'],
        ['Fri 10:00', 'Flag on for 10%', 'Bolt'],
        ['Fri 14:00', 'Flag on for 100%', 'Nova'],
        ['Fri 16:00', 'Status page update', 'Sage'],
      ],
    },
    { kind: 'h2', text: 'Checkpoints' },
    {
      kind: 'list',
      items: ['Checkout errors under 1%', 'Support on call', 'Rollback rehearsed'],
    },
  ],
  [
    { kind: 'h2', text: 'Contacts' },
    {
      kind: 'p',
      text: 'Escalate in #launch first. If nobody answers within ten minutes, page the owner of the step that is blocked.',
    },
    {
      kind: 'table',
      rows: [
        ['Area', 'Owner', 'Backup', 'Reach'],
        ['Go / no-go', 'Nova', 'Rune', '#launch'],
        ['Checkout and flags', 'Bolt', 'Rune', '#ci-watch'],
        ['Pricing page', 'Rune', 'Pixel', '#web'],
        ['Status page and docs', 'Sage', 'Juno', '#docs'],
        ['Support', 'Echo', 'Sage', '#support'],
      ],
    },
    { kind: 'h2', text: 'Who decides' },
    {
      kind: 'list',
      items: [
        'Nova calls go or no-go at 09:30 and at every checkpoint.',
        'Bolt can turn the flag off without asking when checkout errors pass 1%.',
        'Anything that changes a price needs a second approval from Rune.',
      ],
    },
  ],
  [
    { kind: 'h2', text: 'Rollback' },
    {
      kind: 'p',
      text: 'Turning the flag off restores the old pricing page for everyone within a minute. No deploy is needed and no data is lost.',
    },
    {
      kind: 'list',
      ordered: true,
      items: [
        'Turn off the pricing-v2 flag in the dashboard.',
        'Confirm the old page loads in Germany, France and Brazil.',
        'Post the time and the reason in #launch.',
        'Update the status page if customers saw an error.',
        'Open a task with the logs before trying again.',
      ],
    },
    { kind: 'h2', text: 'When to roll back' },
    {
      kind: 'table',
      rows: [
        ['Signal', 'Threshold', 'Action'],
        ['Checkout errors', 'Above 1% for 5 minutes', 'Flag off'],
        ['Page load time', 'Above 3 seconds at p95', 'Hold at 10%'],
        ['Wrong VAT shown', 'Any report', 'Flag off for that market'],
        ['Support tickets', 'Double the usual hour', 'Hold and review'],
      ],
    },
  ],
  [
    { kind: 'h2', text: 'Appendix' },
    { kind: 'p', text: 'Dashboards and runbooks to keep open during the launch.' },
    {
      kind: 'table',
      rows: [
        ['Name', 'What it shows', 'Owner'],
        ['Checkout health', 'Errors and latency by market', 'Bolt'],
        ['Pricing funnel', 'Views, plan clicks, purchases', 'Echo'],
        ['Flag audit', 'Who changed which flag, and when', 'Nova'],
        ['Status page', 'What customers see', 'Sage'],
      ],
    },
    { kind: 'h2', text: 'After the launch' },
    {
      kind: 'list',
      items: [
        'Monday: compare the first weekend with the forecast.',
        'Wednesday: remove the old page and the flag.',
        'Friday: short retro, notes saved to memory.',
      ],
    },
  ],
];

const comparison: ArtifactSheet[] = [
  {
    name: 'Plans',
    formats: { 1: 'currency', 2: 'currency', 3: 'integer' },
    rows: [
      ['Competitor', 'Starter', 'Pro', 'Seats', 'VAT shown'],
      ['Acme', 12, 29, 5, 'Yes'],
      ['Northwind', 10, 24, 3, 'No'],
      ['Globex', 15, 35, 10, 'Yes'],
      ['Initech', 9, 19, 1, 'Checkout'],
      ['Umbrella', 14, 32, 5, 'Yes'],
    ],
  },
];

const genericDoc = (title: string, summary: string, pages: number): ArtifactDocBlock[][] =>
  Array.from({ length: pages }, (_, page) => [
    ...(page === 0
      ? [
          { kind: 'h1' as const, text: title },
          { kind: 'p' as const, text: summary },
        ]
      : []),
    { kind: 'h2', text: ['Context', 'Findings', 'Details', 'Next steps'][page % 4]! },
    {
      kind: 'p',
      text: 'Each market states prices differently. The pricing page must show the final price with VAT included and name the rate where the law requires it, without changing the layout for other regions.',
    },
    {
      kind: 'list',
      items: [
        'Germany and France: price includes VAT, rate shown on checkout.',
        'Netherlands: "incl. btw" next to every price.',
        'Ireland: no extra wording, receipt lists VAT.',
      ],
    },
    {
      kind: 'table',
      rows: [
        ['Market', 'Rate', 'Label'],
        ['DE', '19%', 'inkl. MwSt.'],
        ['FR', '20%', 'TTC'],
        ['NL', '21%', 'incl. btw'],
      ],
    },
    {
      kind: 'p',
      text: 'Sources are linked in the appendix. Echo checked each rule against the official tax authority page on the date of this report.',
    },
  ]);

const launchDeck = (title: string) => [
  { title, bullets: ['Go/no-go Thursday', 'Owners confirmed', 'Rollback in one minute'] },
  { title: 'Where we are', bullets: ['Banner done', 'VAT wording in review', 'Copy signed off'] },
  { title: 'Risks', bullets: ['Pricing reload needs a deploy', 'Safari tap fix not on main yet'] },
  { title: 'Timeline', bullets: ['Freeze 18:00', 'Flag 10% at 10:00', '100% at 14:00'] },
  { title: 'Asks', bullets: ['Approve the EU copy', 'Confirm support coverage Friday'] },
  { title: 'Decision', bullets: ['Go if checkout error rate stays under 1%'] },
];

const designDeck = [
  { title: 'Three directions for the hero', bullets: ['Calm', 'Bold', 'Playful'] },
  { title: 'Calm', bullets: ['Large product shot', 'One line of copy', 'Muted background'] },
  { title: 'Bold', bullets: ['Price first', 'High contrast', 'Works on small screens'] },
  { title: 'Playful', bullets: ['Stickers from the launch set', 'Hand-drawn arrows'] },
  { title: 'Recommendation', bullets: ['Bold for the EU launch, Calm after'] },
];

const code = `import { z } from 'zod';
import plans from '../../config/pricing.json';

/** One plan as it appears in config/pricing.json. */
const Plan = z.object({
  id: z.string(),
  name: z.string(),
  monthly: z.number().positive(),
  currency: z.enum(['USD', 'EUR', 'BRL']),
  // Shown with VAT included in the EU.
  vatIncluded: z.boolean().default(false),
});

export type Plan = z.infer<typeof Plan>;

export const pricing: Plan[] = z.array(Plan).parse(plans);

export function planById(id: string): Plan | undefined {
  return pricing.find((plan) => plan.id === id);
}
`;

const checklist = (title: string, summary: string) => `# ${title}

${summary}

## Before the flag

- [x] Owners confirmed for every workstream
- [x] Rollback plan reviewed by **Juno**
- [ ] Pricing config reload without deploy
- [ ] VAT wording approved for DE, FR, NL

## During

1. Error rate under 1% for 30 minutes
2. Support on call until 18:00

> Ask before anything that sends, spends, deletes or publishes.
`;

const markdownById: Record<string, (title: string, summary: string) => string> = {
  'rune-a2': (title) => `# ${title}

**Symptom:** the pay button needs two taps on Safari 17.

## Repro

1. Open checkout on an iPhone
2. Tap *Pay now* once
3. Nothing happens; the second tap submits

## Root cause

A \`:hover\` style moves the button 1px, so the first tap only triggers hover.

\`\`\`css
.pay:hover { transform: none; }
\`\`\`
`,
  'juno-a1': (title) => `# ${title}

**Verdict:** one change requested.

## Requested

- Reloading \`config/pricing.json\` must not drop the old plans when the new file is invalid.

## Looks good

- Schema check with zod
- Tests for every currency
- Clear commit history
`,
  'sage-a1': (title) => `# ${title}

_Draft — waiting for the final PR list._

## New

- EU prices now include VAT on the pricing page
- Promo banner for the launch week

## Fixed

- Pay button needed two taps on Safari
- Rounding of BRL totals

## Changed

- Shorter checkout labels
`,
  'bolt-a1': (title) => `# ${title}

Two failures on \`main\`, both WebKit, same race.

| Run | Test | Result |
| --- | --- | --- |
| #2381 | adds item to cart | failed |
| #2384 | applies promo code | failed |
| #2385 | adds item to cart | passed |

## Cause

The cart badge updates before the request settles. Wait for the response, not the badge.
`,
};

const documents: Record<string, ArtifactDocBlock[][]> = {
  'nova-a1': launchPlan,
  'rune-a3': testPlan,
  'juno-a2': riskyChanges,
  'pixel-a3': copyReview,
};

const days = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

/** Preview content for an artifact, or `undefined` when it cannot be previewed. */
export function artifactContent(artifact: Artifact): ArtifactContent | undefined {
  const { id, title, summary } = artifact;
  switch (artifact.type) {
    case 'sheet':
      return {
        type: 'sheet',
        sheets:
          id === 'nova-a2'
            ? capacity
            : id === 'nova-a6'
              ? budget
              : id === 'echo-a2'
                ? comparison
                : genericSheet(title),
      };
    case 'document':
      return {
        type: 'document',
        pages: documents[id] ?? genericDoc(title, summary, 2),
      };
    case 'pdf':
      return { type: 'pdf', pages: id === 'nova-a4' ? timelinePdf : genericDoc(title, summary, 6) };
    case 'markdown':
      return { type: 'markdown', markdown: (markdownById[id] ?? checklist)(title, summary) };
    case 'image':
      return artifact.transparent
        ? { type: 'image', width: 1024, height: 1024, transparent: true, hue: 320 }
        : { type: 'image', width: 1200, height: 300, transparent: false, hue: 28 };
    case 'slides':
      return { type: 'slides', slides: id === 'pixel-a5' ? designDeck : launchDeck(title) };
    case 'code':
      return { type: 'code', language: artifact.extension, code };
    case 'page':
      return {
        type: 'page',
        url: 'https://preview.acme.dev/onboarding',
        title,
        blocks: [
          { kind: 'h1', text: 'Welcome to Acme' },
          { kind: 'p', text: 'Three short steps and your workspace is ready.' },
          {
            kind: 'list',
            ordered: true,
            items: ['Name your workspace', 'Invite your team', 'Connect your first app'],
          },
        ],
      };
    case 'chart':
      return id === 'bolt-a2'
        ? {
            type: 'chart',
            labels: ['W1', 'W2', 'W3', 'W4', 'W5', 'W6'],
            series: [
              { name: 'e2e', values: [14, 11, 16, 9, 7, 5] },
              { name: 'unit', values: [3, 4, 2, 2, 1, 1] },
              { name: 'visual', values: [5, 6, 4, 6, 3, 2] },
            ],
          }
        : {
            type: 'chart',
            labels: days,
            series: [
              { name: 'Nova', values: [320, 410, 380, 520, 460, 120, 90] },
              { name: 'Rune', values: [520, 610, 700, 640, 580, 80, 40] },
              { name: 'Juno', values: [210, 260, 240, 300, 330, 60, 20] },
            ],
          };
    default:
      return undefined;
  }
}
