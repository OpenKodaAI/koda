import type { DiffFile, Message, MessageBlock } from '@/domain';
import { richShowcaseMessages } from './chat-showcase-rich';
import { serviceShowcaseMessages } from './chat-showcase-services';
import { ago } from './time';

/**
 * The `dm-rune` conversation: Maya and Rune ship the pricing page (acme-web #412).
 * It exercises every `MessageBlock` type at least once — the chat blocks gallery renders it too.
 * The data and link blocks live in `chat-showcase-rich.ts`, the cards of services in
 * `chat-showcase-services.ts`.
 */

const conversationId = 'dm-rune';
const rune = { kind: 'agent', agentId: 'rune' } as const;
const maya = { kind: 'user' } as const;

/* ---------------------------------------------------------------- images */

function svg(body: string, width = 1200, height = 760): string {
  const doc = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${body}</svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(doc)}`;
}

const ink = 'oklch(0.22 0.01 260)';
const paper = 'oklch(0.985 0.002 260)';
const line = 'oklch(0.9 0.005 260)';
const muted = 'oklch(0.62 0.01 260)';
const green = 'oklch(0.68 0.15 155)';

function planCard(x: number, y: number, w: number, name: string, price: string, featured = false) {
  const fill = featured ? ink : 'white';
  const text = featured ? paper : ink;
  const rows = [0, 1, 2, 3]
    .map(
      (i) =>
        `<circle cx="${x + 36}" cy="${y + 250 + i * 40}" r="7" fill="${green}"/><rect x="${x + 54}" y="${y + 244 + i * 40}" width="${w - 110 - i * 18}" height="12" rx="6" fill="${featured ? 'oklch(0.4 0.01 260)' : line}"/>`,
    )
    .join('');
  return `<rect x="${x}" y="${y}" width="${w}" height="460" rx="22" fill="${fill}" stroke="${line}"/>
<text x="${x + 32}" y="${y + 64}" font-family="Inter, sans-serif" font-size="26" font-weight="600" fill="${text}">${name}</text>
<text x="${x + 32}" y="${y + 150}" font-family="Inter, sans-serif" font-size="64" font-weight="700" fill="${text}">${price}</text>
<text x="${x + 40 + price.length * 40}" y="${y + 150}" font-family="Inter, sans-serif" font-size="22" fill="${muted}">/mo</text>
<rect x="${x + 32}" y="${y + 180}" width="${w - 64}" height="1" fill="${featured ? 'oklch(0.35 0.01 260)' : line}"/>
${rows}
<rect x="${x + 32}" y="${y + 392}" width="${w - 64}" height="44" rx="12" fill="${featured ? paper : ink}"/>
<text x="${x + w / 2}" y="${y + 420}" text-anchor="middle" font-family="Inter, sans-serif" font-size="17" font-weight="600" fill="${featured ? ink : paper}">Get started</text>`;
}

const desktopShot = svg(`<rect width="1200" height="760" fill="${paper}"/>
<rect x="0" y="0" width="1200" height="64" fill="white" stroke="${line}"/>
<circle cx="48" cy="32" r="12" fill="${ink}"/><text x="72" y="39" font-family="Inter, sans-serif" font-size="20" font-weight="600" fill="${ink}">Acme</text>
<text x="600" y="140" text-anchor="middle" font-family="Inter, sans-serif" font-size="44" font-weight="700" fill="${ink}">Simple pricing for every team</text>
<rect x="510" y="168" width="180" height="40" rx="20" fill="white" stroke="${line}"/><rect x="514" y="172" width="86" height="32" rx="16" fill="${ink}"/>
<text x="557" y="193" text-anchor="middle" font-family="Inter, sans-serif" font-size="14" fill="${paper}">Monthly</text><text x="645" y="193" text-anchor="middle" font-family="Inter, sans-serif" font-size="14" fill="${muted}">Annual</text>
${planCard(84, 250, 320, 'Starter', '$0')}${planCard(440, 250, 320, 'Team', '$24', true)}${planCard(796, 250, 320, 'Business', '$59')}`);

const mobileShot = svg(
  `<rect width="600" height="760" fill="oklch(0.94 0.005 260)"/>
<rect x="150" y="30" width="300" height="700" rx="40" fill="${paper}" stroke="${line}" stroke-width="2"/>
<rect x="250" y="44" width="100" height="18" rx="9" fill="${ink}"/>
<text x="300" y="120" text-anchor="middle" font-family="Inter, sans-serif" font-size="22" font-weight="700" fill="${ink}">Simple pricing</text>
<rect x="176" y="150" width="248" height="250" rx="18" fill="${ink}"/>
<text x="198" y="190" font-family="Inter, sans-serif" font-size="16" font-weight="600" fill="${paper}">Team</text>
<text x="198" y="250" font-family="Inter, sans-serif" font-size="44" font-weight="700" fill="${paper}">$24</text>
${[0, 1, 2].map((i) => `<circle cx="206" cy="${290 + i * 26}" r="5" fill="${green}"/><rect x="220" y="${285 + i * 26}" width="${150 - i * 20}" height="10" rx="5" fill="oklch(0.4 0.01 260)"/>`).join('')}
<rect x="176" y="420" width="248" height="200" rx="18" fill="white" stroke="${line}"/>
<text x="198" y="460" font-family="Inter, sans-serif" font-size="16" font-weight="600" fill="${ink}">Business</text>
<text x="198" y="520" font-family="Inter, sans-serif" font-size="44" font-weight="700" fill="${ink}">$59</text>
<rect x="176" y="650" width="248" height="48" rx="14" fill="${ink}"/>`,
  600,
  760,
);

const safariShot = svg(
  `<rect width="1200" height="760" fill="${paper}"/>
<rect x="0" y="0" width="1200" height="52" fill="oklch(0.95 0.004 260)"/>
${[0, 1, 2].map((i) => `<circle cx="${28 + i * 22}" cy="26" r="7" fill="${['oklch(0.7 0.17 25)', 'oklch(0.82 0.15 85)', 'oklch(0.72 0.17 150)'][i]}"/>`).join('')}
<rect x="380" y="13" width="440" height="26" rx="8" fill="white" stroke="${line}"/><text x="600" y="31" text-anchor="middle" font-family="Inter, sans-serif" font-size="13" fill="${muted}">acme.com/checkout</text>
<text x="120" y="150" font-family="Inter, sans-serif" font-size="34" font-weight="700" fill="${ink}">Checkout</text>
${[0, 1, 2].map((i) => `<rect x="120" y="${190 + i * 78}" width="560" height="54" rx="12" fill="white" stroke="${line}"/>`).join('')}
<rect x="120" y="440" width="560" height="60" rx="14" fill="${ink}"/><text x="400" y="478" text-anchor="middle" font-family="Inter, sans-serif" font-size="20" font-weight="600" fill="${paper}">Pay $288.00</text>
<circle cx="560" cy="470" r="34" fill="none" stroke="oklch(0.65 0.2 25)" stroke-width="4" stroke-dasharray="8 6"/>
<rect x="760" y="150" width="320" height="350" rx="18" fill="white" stroke="${line}"/>
<text x="790" y="200" font-family="Inter, sans-serif" font-size="20" font-weight="600" fill="${ink}">Team · Annual</text>
<text x="790" y="250" font-family="Inter, sans-serif" font-size="40" font-weight="700" fill="${ink}">$288</text>`,
);

const annualShot = svg(`<rect width="1200" height="760" fill="${paper}"/>
<text x="600" y="120" text-anchor="middle" font-family="Inter, sans-serif" font-size="40" font-weight="700" fill="${ink}">Annual billing</text>
<rect x="490" y="150" width="220" height="44" rx="22" fill="white" stroke="${line}"/><rect x="600" y="154" width="106" height="36" rx="18" fill="${ink}"/>
<text x="545" y="178" text-anchor="middle" font-family="Inter, sans-serif" font-size="15" fill="${muted}">Monthly</text><text x="653" y="178" text-anchor="middle" font-family="Inter, sans-serif" font-size="15" fill="${paper}">Annual</text>
<rect x="724" y="158" width="92" height="28" rx="14" fill="oklch(0.92 0.06 155)"/><text x="770" y="177" text-anchor="middle" font-family="Inter, sans-serif" font-size="13" font-weight="600" fill="oklch(0.45 0.12 155)">Save 20%</text>
${planCard(84, 250, 320, 'Starter', '$0')}${planCard(440, 250, 320, 'Team', '$19', true)}${planCard(796, 250, 320, 'Business', '$47')}`);

const linkThumb = svg(
  `<rect width="320" height="320" fill="oklch(0.25 0.02 265)"/>
<rect x="60" y="80" width="200" height="160" rx="16" fill="oklch(0.32 0.03 265)"/>
<rect x="84" y="108" width="90" height="14" rx="7" fill="oklch(0.85 0.02 265)"/>
<rect x="84" y="138" width="150" height="10" rx="5" fill="oklch(0.55 0.03 265)"/>
<rect x="84" y="160" width="130" height="10" rx="5" fill="oklch(0.55 0.03 265)"/>
<rect x="84" y="196" width="70" height="24" rx="8" fill="oklch(0.75 0.14 155)"/>`,
  320,
  320,
);

/* ---------------------------------------------------------------- code */

const plansDiff: DiffFile = {
  path: 'src/pricing/plans.ts',
  status: 'modified',
  language: 'typescript',
  added: 14,
  removed: 9,
  hunks: [
    {
      header: '@@ -1,18 +1,23 @@',
      lines: [
        { kind: 'del', oldNumber: 1, content: "import type { Plan } from './types';" },
        {
          kind: 'add',
          newNumber: 1,
          content: "import type { Plan, PlanId, Region } from './types';",
        },
        { kind: 'add', newNumber: 2, content: "import { pricingConfig } from '@/config/pricing';" },
        { kind: 'context', oldNumber: 2, newNumber: 3, content: '' },
        { kind: 'del', oldNumber: 3, content: 'export const PLANS: Plan[] = [' },
        { kind: 'del', oldNumber: 4, content: "  { id: 'starter', name: 'Starter', monthly: 0 }," },
        { kind: 'del', oldNumber: 5, content: "  { id: 'team', name: 'Team', monthly: 24 }," },
        {
          kind: 'del',
          oldNumber: 6,
          content: "  { id: 'business', name: 'Business', monthly: 59 },",
        },
        { kind: 'del', oldNumber: 7, content: '];' },
        {
          kind: 'add',
          newNumber: 4,
          content: '/** Plans come from config so marketing can change prices without a deploy. */',
        },
        {
          kind: 'add',
          newNumber: 5,
          content: 'export function getPlans(region: Region = "us"): Plan[] {',
        },
        {
          kind: 'add',
          newNumber: 6,
          content: '  return pricingConfig.plans.map((plan) => withRegionalPrice(plan, region));',
        },
        { kind: 'add', newNumber: 7, content: '}' },
        { kind: 'context', oldNumber: 8, newNumber: 8, content: '' },
        {
          kind: 'del',
          oldNumber: 9,
          content: 'export function annualPrice(plan: Plan): number {',
        },
        {
          kind: 'add',
          newNumber: 9,
          content:
            'export function annualPrice(plan: Plan, discount = pricingConfig.annualDiscount): number {',
        },
        {
          kind: 'del',
          oldNumber: 10,
          content: '  return Math.round(plan.monthly * 12 * 0.8);',
        },
        {
          kind: 'add',
          newNumber: 10,
          content: '  return Math.round(plan.monthly * 12 * (1 - discount));',
        },
        { kind: 'context', oldNumber: 11, newNumber: 11, content: '}' },
        { kind: 'context', oldNumber: 12, newNumber: 12, content: '' },
        {
          kind: 'context',
          oldNumber: 13,
          newNumber: 13,
          content: 'export function findPlan(id: string): Plan | undefined {',
        },
        {
          kind: 'del',
          oldNumber: 14,
          content: '  return PLANS.find((plan) => plan.id === id);',
        },
        {
          kind: 'add',
          newNumber: 14,
          content: '  return getPlans().find((plan) => plan.id === (id as PlanId));',
        },
        { kind: 'context', oldNumber: 15, newNumber: 15, content: '}' },
      ],
    },
    {
      header: '@@ -31,6 +36,12 @@ export function formatPrice(',
      lines: [
        {
          kind: 'context',
          oldNumber: 31,
          newNumber: 36,
          content:
            '  return new Intl.NumberFormat(locale, { style: "currency", currency }).format(amount);',
        },
        { kind: 'context', oldNumber: 32, newNumber: 37, content: '}' },
        { kind: 'add', newNumber: 38, content: '' },
        {
          kind: 'add',
          newNumber: 39,
          content: 'function withRegionalPrice(plan: Plan, region: Region): Plan {',
        },
        {
          kind: 'add',
          newNumber: 40,
          content: '  const multiplier = pricingConfig.regions[region]?.multiplier ?? 1;',
        },
        {
          kind: 'add',
          newNumber: 41,
          content: '  return { ...plan, monthly: Math.round(plan.monthly * multiplier) };',
        },
        { kind: 'add', newNumber: 42, content: '}' },
      ],
    },
  ],
};

const configCode = `import { z } from 'zod';

const plan = z.object({
  id: z.enum(['starter', 'team', 'business']),
  name: z.string(),
  monthly: z.number().nonnegative(),
  seats: z.number().int().positive().optional(),
  highlighted: z.boolean().default(false),
  features: z.array(z.string()).min(1),
});

export const pricingSchema = z.object({
  currency: z.literal('USD'),
  annualDiscount: z.number().min(0).max(0.5),
  plans: z.array(plan).length(3),
  regions: z.record(z.string(), z.object({ multiplier: z.number().positive() })),
});

export type PricingConfig = z.infer<typeof pricingSchema>;

export const pricingConfig: PricingConfig = pricingSchema.parse({
  currency: 'USD',
  annualDiscount: 0.2,
  plans: [
    { id: 'starter', name: 'Starter', monthly: 0, features: ['3 projects', 'Community support'] },
    {
      id: 'team',
      name: 'Team',
      monthly: 24,
      highlighted: true,
      features: ['Unlimited projects', 'Shared workspaces', 'Priority support'],
    },
    { id: 'business', name: 'Business', monthly: 59, features: ['SSO', 'Audit log', 'SLA'] },
  ],
  regions: { us: { multiplier: 1 }, eu: { multiplier: 0.92 }, br: { multiplier: 0.65 } },
});`;

const testCode = `it('applies the EU multiplier and the annual discount', () => {
  const team = getPlans('eu').find((plan) => plan.id === 'team')!;
  expect(team.monthly).toBe(22);
  expect(annualPrice(team)).toBe(211);
});`;

/* ---------------------------------------------------------------- blocks */

const decisionPending: MessageBlock = {
  type: 'decision',
  id: 'dec-merge-412',
  title: 'Merge #412 into main?',
  description:
    'Juno still has changes requested and e2e is red on the pricing config fix. Merging deploys the new pricing page to staging right away.',
  details: [
    { label: 'Branch', value: 'feature/checkout-flow-v2 → main' },
    { label: 'Checks', value: '2 passed · 1 failed (e2e) · 1 running (preview deploy)' },
    { label: 'Review', value: 'Juno: changes requested · Maya Costa: pending' },
    { label: 'Deploys to', value: 'staging.acme.com — production stays on Friday 10:00' },
  ],
  options: [
    {
      id: 'queue',
      label: 'Merge when ready',
      description: 'Waits for Juno’s approval and a green e2e run',
      recommended: true,
    },
    { id: 'merge', label: 'Merge now', description: 'Overrides the failing e2e check' },
    { id: 'hold', label: 'Hold until Friday', tone: 'neutral' },
  ],
};

const decisionResolved: MessageBlock = {
  type: 'decision',
  id: 'dec-plan-source',
  title: 'Where should plan prices live?',
  description: 'Juno asked for prices to stop being hard-coded.',
  options: [
    { id: 'config', label: 'Typed config file', recommended: true },
    { id: 'cms', label: 'Read from the CMS' },
  ],
  resolvedOptionId: 'config',
};

const decisionDanger: MessageBlock = {
  type: 'decision',
  id: 'dec-drop-legacy',
  title: 'Delete the legacy /plans page?',
  description: 'Nothing links to it since March, but 41 visits came from old emails last week.',
  details: [
    { label: 'Removes', value: 'src/pages/plans-legacy.tsx and 3 tests' },
    { label: 'Redirect', value: '/plans → /pricing (301)' },
  ],
  options: [
    { id: 'redirect', label: 'Keep a redirect', recommended: true },
    { id: 'delete', label: 'Delete everything', tone: 'danger' },
    { id: 'skip', label: 'Leave it' },
  ],
};

const launchForm: MessageBlock = {
  type: 'form',
  id: 'form-launch-copy',
  title: 'Launch details for the pricing page',
  description: 'I will put these in the release notes and the announcement draft.',
  submitLabel: 'Send details',
  fields: [
    {
      id: 'headline',
      kind: 'text',
      label: 'Headline',
      placeholder: 'Simple pricing for every team',
      required: true,
    },
    {
      id: 'highlight',
      kind: 'radio',
      label: 'Plan to highlight',
      required: true,
      defaultValue: 'team',
      options: [
        { value: 'team', label: 'Team', description: 'Most signups last quarter' },
        { value: 'business', label: 'Business', description: 'Highest revenue per seat' },
      ],
    },
    {
      id: 'billing',
      kind: 'select',
      label: 'Default billing period',
      defaultValue: 'annual',
      options: [
        { value: 'monthly', label: 'Monthly' },
        { value: 'annual', label: 'Annual (save 20%)' },
      ],
    },
    { id: 'launch', kind: 'date', label: 'Launch date', required: true },
    {
      id: 'seats',
      kind: 'number',
      label: 'Seats included in Team',
      defaultValue: 5,
      help: 'Shown under the price.',
    },
    {
      id: 'regions',
      kind: 'checkbox',
      label: 'Regions with local prices',
      defaultValue: ['eu'],
      options: [
        { value: 'eu', label: 'Europe' },
        { value: 'br', label: 'Brazil' },
        { value: 'in', label: 'India' },
      ],
    },
    { id: 'banner', kind: 'toggle', label: 'Show the EU promo banner', defaultValue: true },
    {
      id: 'notes',
      kind: 'textarea',
      label: 'Notes for the announcement',
      placeholder: 'Anything Pixel should know for the visuals…',
    },
  ],
};

/* ---------------------------------------------------------------- messages */

export const showcaseMessages: Message[] = [
  {
    id: 'rune-m1',
    conversationId,
    author: maya,
    createdAt: ago(190),
    blocks: [
      {
        type: 'text',
        markdown:
          'Morning! Where are we on the pricing page? Juno left a review on **#412** last night.',
      },
    ],
  },
  {
    id: 'rune-m2',
    conversationId,
    author: rune,
    createdAt: ago(189),
    blocks: [
      {
        type: 'work',
        durationSeconds: 38,
        status: 'done',
        calls: [
          {
            id: 'c1',
            kind: 'tool',
            label: 'Fetched',
            target: 'acme/web#412 review',
            status: 'done',
          },
          { id: 'c2', kind: 'read', label: 'Read', target: 'src/pricing/plans.ts', status: 'done' },
          {
            id: 'c3',
            kind: 'search',
            label: 'Searched',
            target: '"PLANS" in src/',
            status: 'done',
            output:
              'src/pricing/plans.ts:3\nsrc/pages/pricing.tsx:12\nsrc/checkout/summary.tsx:48\nsrc/pages/plans-legacy.tsx:7',
          },
          {
            id: 'c4',
            kind: 'edit',
            label: 'Edited',
            target: 'src/pricing/plans.ts',
            status: 'done',
            added: 14,
            removed: 9,
          },
          {
            id: 'c5',
            kind: 'create',
            label: 'Created',
            target: 'src/config/pricing.ts',
            status: 'done',
            added: 38,
          },
          {
            id: 'c6',
            kind: 'run',
            label: 'Ran',
            target: 'pnpm vitest run src/pricing',
            status: 'failed',
            output:
              'FAIL  src/pricing/plans.test.ts > annualPrice > rounds to whole dollars\nAssertionError: expected 230.4 to be 230\n  at plans.test.ts:21:31',
          },
          {
            id: 'c7',
            kind: 'edit',
            label: 'Edited',
            target: 'src/pricing/plans.test.ts',
            status: 'done',
            added: 6,
            removed: 2,
          },
          {
            id: 'c8',
            kind: 'run',
            label: 'Ran',
            target: 'pnpm vitest run src/pricing',
            status: 'done',
            output:
              '✓ src/pricing/plans.test.ts (9 tests) 41ms\n\nTest Files  1 passed (1)\n     Tests  9 passed (9)',
          },
        ],
      },
      {
        type: 'text',
        markdown: `Juno asked for one thing: prices were hard-coded in \`plans.ts\`. I moved them into a typed config so marketing can change them without a deploy.

### What changed
- Plans now come from \`src/config/pricing.ts\`, validated with **zod** at startup
- \`annualPrice()\` takes the discount from config instead of a magic \`0.8\`
- Regional multipliers for EU and Brazil, ready for the [EU promo](https://acme.com/eu-promo)

### Still open
- [x] Move prices out of \`plans.ts\`
- [ ] Address Juno's blocking comment (load the config at build time)
- [x] Keep \`findPlan()\` backwards compatible
- [ ] Visual check on Safari (blocked by KODA-41)
- [ ] Copy for the launch post

> Tests are green locally — 9 passed, one rounding test needed fixing.`,
      },
      { type: 'pull-request', repoId: 'acme-web', number: 412 },
    ],
  },
  {
    id: 'rune-m3',
    conversationId,
    author: rune,
    createdAt: ago(188),
    blocks: [
      { type: 'text', markdown: 'Here is the core of the change:' },
      { type: 'diff', file: plansDiff },
      {
        type: 'code',
        language: 'typescript',
        filename: 'src/config/pricing.ts',
        code: configCode,
      },
      decisionResolved,
    ],
  },
  {
    id: 'rune-m4',
    conversationId,
    author: maya,
    createdAt: ago(150),
    blocks: [{ type: 'text', markdown: 'Nice. CI went red overnight though — is that us?' }],
  },
  {
    id: 'rune-m5',
    conversationId,
    author: rune,
    createdAt: ago(149),
    blocks: [
      {
        type: 'text',
        markdown:
          'Partly. On #412 the `e2e` job fails on `pricing.spec.ts`: `config/pricing.yaml` is not in the preview container, the same cause as Juno’s blocking comment. The WebKit checkout failure on main is separate — same root cause as the Safari pay button bug.',
      },
      { type: 'ci', repoId: 'acme-web', pipelineId: 'pipe-1' },
      {
        type: 'error',
        title: '',
        detail: '',
        retryable: true,
        code: 'provider.overloaded',
        message: { key: 'provider.overloaded', params: { provider: 'Anthropic' } },
      },
      {
        type: 'worker',
        event: 'started',
        name: 'e2e-triage',
        providerId: 'openai',
        model: 'gpt-6-mini',
        conversationId: 's-checks',
        at: ago(148),
        summary: 'Reproduce the WebKit failure in checkout.spec.ts and find the first bad commit.',
      },
      { type: 'task', taskId: 'task-1' },
    ],
  },
  {
    id: 'rune-m6',
    conversationId,
    author: rune,
    createdAt: ago(131),
    blocks: [
      {
        type: 'worker',
        event: 'update',
        name: 'e2e-triage',
        providerId: 'openai',
        model: 'gpt-6-mini',
        conversationId: 's-checks',
        at: ago(136),
        summary:
          'Reproduced on WebKit 18.2. The first tap on Pay is swallowed by the focus ring transition.',
      },
      {
        type: 'worker',
        event: 'finished',
        name: 'e2e-triage',
        providerId: 'openai',
        model: 'gpt-6-mini',
        conversationId: 's-checks',
        at: ago(131),
        summary:
          'Root cause: `pointer-events: none` during the 150ms button transition in `PayButton.tsx`. Fix is one line; added a regression test.',
      },
      {
        type: 'worker',
        event: 'failed',
        name: 'visual-diff',
        providerId: 'anthropic',
        model: 'claude-haiku-5-5',
        at: ago(130),
        summary: 'Percy token expired — the visual snapshot job could not start.',
      },
      { type: 'code', language: 'typescript', filename: 'checkout.spec.ts', code: testCode },
      {
        type: 'images',
        images: [
          {
            id: 'img-1',
            src: safariShot,
            alt: 'Checkout in Safari with the Pay button highlighted',
            width: 1200,
            height: 760,
          },
        ],
      },
      { type: 'issue', repoId: 'acme-web', number: 1287 },
    ],
  },
  {
    id: 'rune-m7',
    conversationId,
    author: maya,
    createdAt: ago(95),
    blocks: [
      {
        type: 'audio',
        title: 'Voice note',
        durationSeconds: 47,
        waveform: [
          0.2, 0.35, 0.5, 0.42, 0.7, 0.88, 0.62, 0.4, 0.3, 0.55, 0.78, 0.92, 0.7, 0.5, 0.36, 0.28,
          0.44, 0.66, 0.8, 0.58, 0.4, 0.22, 0.3, 0.52, 0.74, 0.9, 0.68, 0.46, 0.34, 0.5, 0.62, 0.48,
          0.3, 0.2, 0.38, 0.6, 0.82, 0.7, 0.5, 0.32, 0.24, 0.4, 0.56, 0.44, 0.3, 0.18, 0.26, 0.4,
        ],
        transcript:
          'Hey Rune — quick one. Can you show me the page on desktop and mobile before we merge? And Echo pulled competitor pricing yesterday, I would love a short comparison. Also remember: launch is Friday at ten, not nine.',
      },
    ],
  },
  {
    id: 'rune-m8',
    conversationId,
    author: rune,
    createdAt: ago(93),
    blocks: [
      { type: 'memory', text: 'Launch is Friday at 10:00' },
      {
        type: 'images',
        images: [
          {
            id: 'img-2',
            src: desktopShot,
            alt: 'Pricing page on desktop, monthly billing',
            width: 1200,
            height: 760,
          },
          {
            id: 'img-3',
            src: annualShot,
            alt: 'Pricing page on desktop, annual billing',
            width: 1200,
            height: 760,
          },
          { id: 'img-4', src: mobileShot, alt: 'Pricing page on mobile', width: 600, height: 760 },
        ],
      },
      {
        type: 'text',
        markdown:
          'And the comparison from Echo’s research. We are the cheapest per seat at Team, but the only one without a free trial on Business.',
      },
      {
        type: 'table',
        caption: 'Team-tier pricing, billed annually, per seat',
        columns: ['Product', 'Team / mo', 'Business / mo', 'Free trial', 'SSO'],
        rows: [
          ['Acme (new)', '$19', '$47', '—', 'Business'],
          ['Linear', '$8', '$14', '14 days', 'Enterprise'],
          ['Notion', '$10', '$20', '—', 'Business'],
          ['Figma', '$16', '$55', '30 days', 'Organization'],
          ['Vercel', '$20', 'Custom', '14 days', 'Enterprise'],
        ],
      },
      {
        type: 'chart',
        title: 'Trial-to-paid conversion by plan',
        chart: 'bar',
        unit: '%',
        labels: ['Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'],
        series: [
          { name: 'Team', values: [11.2, 12.8, 12.1, 14.6, 15.9, 17.3] },
          { name: 'Business', values: [6.4, 7.1, 6.8, 8.2, 8.9, 9.6] },
        ],
      },
      {
        type: 'sources',
        sources: [
          {
            title: 'Pricing — plans for teams of all sizes',
            url: 'https://linear.app/pricing',
            site: 'linear.app',
            brand: 'linear',
          },
          {
            title: 'Notion pricing plans',
            url: 'https://www.notion.com/pricing',
            site: 'notion.com',
            brand: 'notion',
          },
          {
            title: 'Figma plans and pricing',
            url: 'https://www.figma.com/pricing',
            site: 'figma.com',
            brand: 'figma',
          },
          {
            title: 'Vercel pricing',
            url: 'https://vercel.com/pricing',
            site: 'vercel.com',
            brand: 'vercel',
          },
        ],
      },
      {
        type: 'link',
        layout: 'compact',
        url: 'https://www.priceintelligently.com/blog/saas-pricing-page-best-practices',
        title: 'Pricing page best practices: what 300 SaaS companies teach us',
        description:
          'Highlight one plan, default to annual billing, and put the most common question right under the price. A data study of conversion across 300 pricing pages.',
        site: 'priceintelligently.com',
        image: linkThumb,
      },
    ],
  },
  {
    id: 'rune-m9',
    conversationId,
    author: maya,
    createdAt: ago(40),
    attachments: [
      {
        name: 'pricing-copy-v3.docx',
        sizeBytes: 48_213,
        mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      },
    ],
    blocks: [
      { type: 'text', markdown: 'Looks great. Ship it — and draft the launch notes please.' },
    ],
  },
  {
    id: 'rune-m10',
    conversationId,
    author: rune,
    createdAt: ago(38),
    blocks: [
      {
        type: 'plan',
        title: 'Ship the pricing page',
        steps: [
          { label: 'Move plans to typed config', status: 'done' },
          { label: 'Fix the Safari pay button (KODA-41)', status: 'done' },
          { label: 'Merge #412 and deploy to staging', status: 'active' },
          { label: 'Write launch notes', status: 'pending' },
          { label: 'Publish Friday at 10:00', status: 'pending' },
        ],
      },
      decisionPending,
      decisionDanger,
      // `launch-plan.md` of `shared-files.ts`: the mock Core gives it this id.
      { type: 'artifact', artifactId: 'art_01JM0CK000000000007J82E5JE', agentId: 'rune' },
      { type: 'agents', agentIds: ['juno', 'pixel'] },
      { type: 'channel', conversationId: 'launch' },
      {
        type: 'file',
        name: 'pricing-page-qa-checklist-final-v2.pdf',
        sizeBytes: 1_284_506,
        mime: 'application/pdf',
      },
      launchForm,
    ],
  },
  ...richShowcaseMessages,
  ...serviceShowcaseMessages,
  {
    id: 'rune-m11',
    conversationId,
    author: rune,
    createdAt: ago(1),
    streaming: true,
    blocks: [
      {
        type: 'work',
        durationSeconds: 6,
        status: 'running',
        calls: [
          {
            id: 'r1',
            kind: 'think',
            label: 'Thought',
            target: 'about the release notes structure',
            status: 'done',
          },
          { id: 'r2', kind: 'read', label: 'Read', target: 'CHANGELOG.md', status: 'done' },
          {
            id: 'r3',
            kind: 'web',
            label: 'Fetching',
            target: 'acme.com/blog/pricing-2025',
            status: 'running',
          },
        ],
      },
    ],
  },
];
