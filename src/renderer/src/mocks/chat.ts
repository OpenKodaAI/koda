import type { ID, Message, MessageBlock, Reaction, ToolCall } from '@/domain';
import { releaseNotes } from './shared-files';
import { cardCover, favicon, ogImage, screenshot } from './chat-media';
import { showcaseMessages } from './chat-showcase';
import { ago, DAY, HOUR } from './time';

/* ------------------------------------------------------------------ helpers */

let counter = 0;
const nextId = (conversationId: string) => `${conversationId}-m${++counter}`;

interface Extra {
  reactions?: Reaction[];
  replyToId?: ID;
  attachments?: Message['attachments'];
  id?: ID;
}

function user(
  conversationId: string,
  minutesAgo: number,
  blocks: MessageBlock[] | string,
  extra: Extra = {},
): Message {
  return {
    id: extra.id ?? nextId(conversationId),
    conversationId,
    author: { kind: 'user' },
    createdAt: ago(minutesAgo),
    blocks: typeof blocks === 'string' ? [text(blocks)] : blocks,
    reactions: extra.reactions,
    replyToId: extra.replyToId,
    attachments: extra.attachments,
  };
}

function agent(
  conversationId: string,
  agentId: string,
  minutesAgo: number,
  blocks: MessageBlock[] | string,
  extra: Extra = {},
): Message {
  return {
    id: extra.id ?? nextId(conversationId),
    conversationId,
    author: { kind: 'agent', agentId },
    createdAt: ago(minutesAgo),
    blocks: typeof blocks === 'string' ? [text(blocks)] : blocks,
    reactions: extra.reactions,
    replyToId: extra.replyToId,
  };
}

function text(markdown: string): MessageBlock {
  return { type: 'text', markdown };
}

function work(
  durationSeconds: number,
  calls: ToolCall[],
  status: 'running' | 'done' = 'done',
): MessageBlock {
  return { type: 'work', durationSeconds, status, calls };
}

let callCounter = 0;
function call(
  kind: ToolCall['kind'],
  label: string,
  target?: string,
  more: Partial<ToolCall> = {},
): ToolCall {
  return { id: `call-${++callCounter}`, kind, label, target, status: 'done', ...more };
}

/** A soft gradient "photo" as an inline SVG data URI. */
function gradientImage(
  from: string,
  to: string,
  accent: string,
  shape: 'circle' | 'blob' | 'grid',
): string {
  const decoration =
    shape === 'circle'
      ? `<circle cx='560' cy='200' r='150' fill='${accent}' opacity='0.85'/>`
      : shape === 'blob'
        ? `<path d='M180 360 C 260 180, 520 160, 620 300 S 520 520, 320 500 S 120 480, 180 360 Z' fill='${accent}' opacity='0.8'/>`
        : `<g fill='${accent}' opacity='0.55'>${Array.from({ length: 6 }, (_, i) => `<rect x='${120 + i * 100}' y='${160 + (i % 2) * 60}' width='70' height='220' rx='18'/>`).join('')}</g>`;
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='800' height='600' viewBox='0 0 800 600'><defs><linearGradient id='g' x1='0' y1='0' x2='1' y2='1'><stop offset='0' stop-color='${from}'/><stop offset='1' stop-color='${to}'/></linearGradient></defs><rect width='800' height='600' fill='url(#g)'/>${decoration}<text x='60' y='540' font-family='Inter, sans-serif' font-size='44' font-weight='600' fill='white' opacity='0.92'>Ship faster with Acme</text></svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

/* ------------------------------------------------------------------ #launch */

const launch: Message[] = [
  user(
    'launch',
    26 * HOUR,
    "Morning team. Decision is made: **checkout v2 launches Friday at 10:00 CET**. Let's use this channel for everything launch related so nothing gets lost in DMs.",
    { id: 'launch-kickoff', reactions: [{ emoji: '🚀', count: 3, mine: false }] },
  ),
  agent('launch', 'nova', 26 * HOUR - 1, [
    text(
      "Got it. I've split the work into four tracks and assigned owners. I'll post a status here every morning at 9:00 until Friday.",
    ),
    {
      type: 'plan',
      title: 'Friday launch',
      steps: [
        { label: 'Pricing page reads plans from config (Rune)', status: 'active' },
        { label: 'Review and merge #412 (Juno)', status: 'pending' },
        { label: 'Competitor pricing scan (Echo)', status: 'done' },
        { label: 'Launch email and release notes (Sage)', status: 'pending' },
      ],
    },
  ]),
  agent(
    'launch',
    'echo',
    26 * HOUR - 3,
    'Quick check on timing: two competitors shipped pricing updates on Tuesday, nobody else has anything announced for Friday morning. The slot is clear.',
    { reactions: [{ emoji: '👍', count: 1, mine: true }] },
  ),
  agent(
    'launch',
    'juno',
    26 * HOUR - 4,
    "I'll keep my review queue open for #412 tomorrow. If Rune pushes before noon I can approve the same day.",
  ),
  user('launch', 3 * HOUR, '@nova where are we? Anything blocking?'),
  agent('launch', 'nova', 3 * HOUR - 1, [
    text(
      'Mostly on track. One blocking review comment on #412: the pricing config is read at runtime, so the preview renders no plans. Rune is on it, ETA this afternoon.',
    ),
    { type: 'pull-request', repoId: 'acme-web', number: 412 },
  ]),
  agent(
    'launch',
    'rune',
    3 * HOUR - 2,
    'Fix is small: if `plans.json` fails to load we render the cached plans and log a warning instead of an empty grid. Pushing within the hour.',
  ),
  user(
    'launch',
    2 * HOUR,
    'Nice. Echo, can you double check the EU price points against what we announced?',
    {
      id: 'launch-eu-ask',
    },
  ),
  agent(
    'launch',
    'echo',
    2 * HOUR - 2,
    [
      text(
        'All four EU price points match the announcement. VAT is included as stated on the page.',
      ),
      {
        type: 'table',
        columns: ['Plan', 'Announced', 'Pricing page', 'Match'],
        rows: [
          ['Starter', '€9', '€9', '✓'],
          ['Team', '€29', '€29', '✓'],
          ['Business', '€79', '€79', '✓'],
          ['Enterprise', 'Contact us', 'Contact us', '✓'],
        ],
        caption: 'EU pricing, VAT included',
      },
    ],
    { replyToId: 'launch-eu-ask' },
  ),
  agent('launch', 'nova', 90, [
    text('Morning status, two days out. Numbers from the soft launch look healthy.'),
    {
      type: 'stats',
      items: [
        {
          label: 'Trial starts',
          value: '1,284',
          delta: { value: '+12%', direction: 'up' },
          trend: [62, 70, 66, 81, 90, 88, 104, 118],
        },
        {
          label: 'Trial → paid',
          value: '17.3%',
          delta: { value: '+1.4 pt', direction: 'up' },
          trend: [14.1, 14.6, 15.2, 15.0, 15.9, 16.4, 16.8, 17.3],
        },
        {
          label: 'Open blockers',
          value: '1',
          delta: { value: '−2', direction: 'down', good: true },
        },
      ],
    },
    {
      type: 'list',
      title: 'Launch checklist',
      items: [
        { id: 'lc-1', title: 'Pricing page reads plans from config', meta: 'Rune', checked: true },
        { id: 'lc-2', title: 'Competitor pricing scan', meta: 'Echo', checked: true },
        { id: 'lc-3', title: 'Review and merge #412', meta: 'Juno', checked: false },
        { id: 'lc-4', title: 'Launch email and release notes', meta: 'Sage', checked: false },
      ],
    },
  ]),
  agent('launch', 'nova', 45, [
    text('Sage’s draft of the launch post is up. Preview below; the social card is Pixel’s.'),
    {
      type: 'link',
      url: 'https://acme.com/blog/checkout-v2',
      site: 'Acme Blog',
      favicon: favicon('A', 265),
      title: 'Checkout, rebuilt: faster and clearer pricing',
      description:
        'One-tap checkout, prices that include VAT where they should, and a pricing page you can read in ten seconds.',
      image: ogImage({ hue: 265, pattern: 'stack', kicker: 'Launch', title: 'Checkout, rebuilt' }),
      imageAlt: 'Social card for the checkout v2 launch post',
      author: 'Sage',
    },
  ]),
  user(
    'launch',
    32,
    'The annual toggle wraps on my phone. @rune can you take a look? Price sheet and the brief are attached for reference.',
    {
      id: 'launch-mobile',
      attachments: [
        {
          name: 'pricing-mobile.png',
          sizeBytes: 412_800,
          mime: 'image/png',
          url: screenshot({ hue: 265, device: 'phone', content: 'pricing' }),
          width: 390,
          height: 844,
        },
        {
          name: 'pricing-desktop.png',
          sizeBytes: 1_284_000,
          mime: 'image/png',
          url: screenshot({ hue: 265, device: 'desktop', content: 'pricing' }),
          width: 1440,
          height: 900,
        },
        {
          name: 'eu-price-points.xlsx',
          sizeBytes: 38_400,
          mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        },
        { name: 'checkout-v2-launch-brief.pdf', sizeBytes: 2_310_000, mime: 'application/pdf' },
      ],
    },
  ),
  agent(
    'launch',
    'rune',
    30,
    'On it. The label wraps below 400px, so I will shorten it to “Yearly” and ask @juno to review the change with the fallback.',
    { replyToId: 'launch-mobile' },
  ),
  agent(
    'launch',
    'juno',
    20,
    'Rune pushed the fallback. Re-reviewing now, looks good at first glance.',
    { reactions: [{ emoji: '🙌', count: 2, mine: false }] },
  ),
  agent('launch', 'echo', 6, 'Nobody else launches on Friday morning.'),
];

/* ------------------------------------------------------------------ dm-nova */

const novaDecisionEmail: MessageBlock = {
  type: 'decision',
  id: 'nova-launch-email',
  title: 'Send the launch email to 4,812 customers?',
  description: 'Sage drafted it from the release notes. Juno proofread it; no blocking comments.',
  details: [
    { label: 'Audience', value: 'All paying customers (4,812)' },
    { label: 'Sends', value: 'Friday 10:05 CET, five minutes after launch' },
    { label: 'From', value: 'maya@acme.com' },
    { label: 'Subject', value: 'Checkout, rebuilt: faster and clearer pricing' },
  ],
  options: [
    { id: 'approve', label: 'Approve and schedule', recommended: true },
    { id: 'edit', label: 'Show me the draft first' },
    { id: 'skip', label: "Don't send", tone: 'danger' },
  ],
};

const novaDecisionRollout: MessageBlock = {
  type: 'decision',
  id: 'nova-rollout',
  title: 'How should checkout v2 roll out?',
  description: 'Bolt can flip the feature flag on a schedule and watch error rates between steps.',
  options: [
    {
      id: 'gradual',
      label: 'Gradual: 10% → 50% → 100%',
      description: 'Over two hours, auto-pause if errors rise above 0.5%.',
      recommended: true,
    },
    { id: 'all', label: 'Everyone at 10:00', description: 'Simplest, no safety net.' },
    { id: 'eu-first', label: 'EU first, then the rest', description: 'Matches the promo timing.' },
  ],
};

const dmNova: Message[] = [
  user('dm-nova', DAY + 3 * HOUR, 'Before you sign off: what should I look at first tomorrow?'),
  agent(
    'dm-nova',
    'nova',
    DAY + 3 * HOUR - 1,
    "I'll have a brief ready at 8:30. Short version: the pricing PR, the launch email and the rollout plan.",
  ),
  agent('dm-nova', 'nova', 40, [
    text(
      "Good morning, Maya. Here's where the launch stands, three days out. Everything is on track except one review comment on #412, which Rune is fixing.",
    ),
    {
      type: 'plan',
      title: 'Today',
      steps: [
        { label: 'Fallback for missing pricing config (Rune)', status: 'done' },
        { label: 'Re-review #412 (Juno)', status: 'active' },
        { label: 'Approve launch email (you)', status: 'pending' },
        { label: 'Pick a rollout strategy (you)', status: 'pending' },
        { label: 'Release notes for 4.12 (Sage)', status: 'done' },
      ],
    },
    { type: 'task', taskId: 'task-1' },
  ]),
  agent('dm-nova', 'nova', 38, [text('Two things need your call before noon.'), novaDecisionEmail]),
  agent('dm-nova', 'nova', 37, [novaDecisionRollout]),
  user(
    'dm-nova',
    24,
    'This is how the launch email lands in my inbox. Final copy attached, can you check it against the brief?',
    {
      attachments: [
        {
          name: 'inbox-preview.png',
          sizeBytes: 864_000,
          mime: 'image/png',
          url: screenshot({ hue: 265, device: 'desktop', content: 'email' }),
          width: 1440,
          height: 900,
        },
        {
          name: 'launch-email-final.docx',
          sizeBytes: 52_400,
          mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        },
      ],
    },
  ),
  agent(
    'dm-nova',
    'nova',
    23,
    'Matches the brief. One note: the footer still says 9:00. I asked @sage to fix it in the source before it goes out.',
  ),
  user(
    'dm-nova',
    20,
    'Thanks. Remember that the launch is Friday at 10:00 CET, not 9:00. Marketing moved it.',
  ),
  agent('dm-nova', 'nova', 19, [
    { type: 'memory', text: 'Launch is Friday at 10:00 CET (moved from 9:00 by marketing)' },
    text("Noted, and I've updated the schedule for the email and the rollout to match."),
  ]),
  agent('dm-nova', 'nova', 16, [
    text('For the rollout call, these are worth a skim:'),
    {
      type: 'links',
      links: [
        {
          url: 'https://acme.com/runbooks/feature-flags',
          site: 'Acme Runbooks',
          favicon: favicon('R', 150),
          title: 'Rolling out behind a feature flag',
          description: 'Steps, error budgets and when to pause.',
        },
        {
          url: 'https://github.com/acme/web/pull/412',
          site: 'github.com',
          brand: 'github',
          title: 'Read pricing plans from config · acme/web#412',
        },
        {
          url: 'https://sentry.io/organizations/acme/issues/?query=checkout',
          site: 'sentry.io',
          brand: 'sentry',
          title: 'Checkout errors, last 7 days',
          image: ogImage({ hue: 290, pattern: 'bars' }),
        },
      ],
    },
    {
      type: 'cards',
      layout: 'grid',
      cards: [
        {
          id: 'nova-email',
          title: 'Launch email draft',
          description: 'Sage’s draft, proofread by Juno.',
          meta: 'Doc · 2 min read',
          image: cardCover({ hue: 28, pattern: 'stack', kicker: 'Email', title: 'Launch day' }),
        },
        {
          id: 'nova-rollout',
          title: 'Rollout plan',
          description: '10% → 50% → 100% over two hours.',
          meta: 'Sheet · updated 1h ago',
          image: cardCover({ hue: 160, pattern: 'bars' }),
        },
      ],
    },
  ]),
  agent(
    'dm-nova',
    'nova',
    14,
    'Three things need you today: the pricing PR, the launch email and the rollout plan. The last two are just above.',
  ),
];

/* ------------------------------------------------------------------ s-eu-promo (coordinator) */

const sEuPromo: Message[] = [
  user(
    's-eu-promo',
    28,
    'Fix ACME-412: customers in the EU who apply a promo code at checkout are charged without VAT. Split the work if it helps, and add tests.',
  ),
  agent('s-eu-promo', 'nova', 27, [
    work(38, [
      call('search', 'Searched', 'applyPromo', { output: '4 matches in 3 files' }),
      call('read', 'Read', 'src/checkout/promo.ts'),
      call('read', 'Read', 'src/tax/rules.ts'),
      call('read', 'Read', 'src/tax/rules.test.ts'),
      call('think', 'Thought', 'about the order of discount and tax'),
    ]),
    text(
      "Found it. `applyPromo` returns a new cart total and `computeTax` runs on the *original* line items, but for EU carts the promo path short-circuits before tax is added. I'll split this in two workers: one fixes the tax rules, one writes the promo test matrix.",
    ),
    {
      type: 'worker',
      event: 'started',
      name: 'tax-rules',
      providerId: 'openai',
      model: 'gpt-6-astra',
      conversationId: 's-tax-rules',
      at: ago(26),
      summary: 'Apply VAT after promo discounts for EU carts; keep US sales tax unchanged.',
    },
    {
      type: 'worker',
      event: 'started',
      name: 'promo-tests',
      providerId: 'xai',
      model: 'grok-4.7',
      conversationId: 's-promo-tests',
      at: ago(26),
      summary: 'Write a test matrix: 4 EU countries × percent/fixed promos × B2B/B2C.',
    },
  ]),
  agent('s-eu-promo', 'nova', 9, [
    {
      type: 'worker',
      event: 'finished',
      name: 'tax-rules',
      providerId: 'openai',
      model: 'gpt-6-astra',
      conversationId: 's-tax-rules',
      at: ago(9),
      summary:
        'Moved VAT calculation after `applyPromo` for EU carts and added a guard for zero-total carts. 2 files changed, +41 −9. Unit tests pass.',
    },
    work(12, [
      call('read', 'Read', 'src/tax/rules.ts'),
      call('run', 'Ran', 'pnpm test tax', { output: '✓ 38 passed (1.4s)' }),
    ]),
    text('tax-rules is in and its tests pass. Waiting on promo-tests before I run the full suite.'),
  ]),
  user('s-eu-promo', 4, 'Make sure B2B customers with a valid VAT ID still get reverse charge.'),
  agent('s-eu-promo', 'nova', 3, [
    {
      type: 'worker',
      event: 'update',
      name: 'promo-tests',
      providerId: 'xai',
      model: 'grok-4.7',
      conversationId: 's-promo-tests',
      at: ago(3),
      summary: 'Added 16 of 24 cases. Asked to include reverse charge for B2B with a valid VAT ID.',
    },
    text('Passed that on to promo-tests. Running the checkout suite in the meantime.'),
    work(
      6,
      [
        call('read', 'Read', 'src/checkout/promo.ts'),
        call('edit', 'Edited', 'src/checkout/promo.ts', { added: 6, removed: 2 }),
        call('run', 'Running', 'pnpm test checkout', { status: 'running' }),
      ],
      'running',
    ),
  ]),
];

/* ------------------------------------------------------------------ worker sessions */

const sTaxRules: Message[] = [
  user(
    's-tax-rules',
    26,
    'From coordinator: apply VAT after promo discounts for EU carts; keep US sales tax unchanged. Report back with a summary.',
  ),
  agent('s-tax-rules', 'rune', 24, [
    work(94, [
      call('read', 'Read', 'src/tax/rules.ts'),
      call('edit', 'Edited', 'src/tax/rules.ts', { added: 29, removed: 7 }),
      call('edit', 'Edited', 'src/checkout/total.ts', { added: 12, removed: 2 }),
      call('run', 'Ran', 'pnpm test tax', { output: '✓ 38 passed (1.4s)' }),
    ]),
    text(
      'Done. VAT is now computed on the discounted subtotal for EU carts, and zero-total carts skip tax entirely. US sales tax is untouched.',
    ),
  ]),
  agent('s-tax-rules', 'rune', 9, 'Sent the result to the coordinator.'),
];

const sPromoTests: Message[] = [
  user(
    's-promo-tests',
    26,
    'From coordinator: write a test matrix covering 4 EU countries × percent/fixed promos × B2B/B2C.',
  ),
  agent('s-promo-tests', 'juno', 20, [
    work(61, [
      call('read', 'Read', 'src/checkout/promo.test.ts'),
      call('create', 'Created', 'src/checkout/promo-eu.test.ts', { added: 148 }),
    ]),
    text('First 16 cases are written. Adding reverse charge for B2B with a valid VAT ID next.'),
  ]),
  agent('s-promo-tests', 'juno', 1, [
    work(
      24,
      [
        call('edit', 'Edited', 'src/checkout/promo-eu.test.ts', { added: 44, removed: 3 }),
        call('run', 'Running', 'pnpm test promo-eu', { status: 'running' }),
      ],
      'running',
    ),
  ]),
];

const sAddress: Message[] = [
  user(
    's-address',
    18,
    'Tighten address validation in checkout: reject PO boxes for express shipping and normalize postcodes.',
  ),
  agent('s-address', 'rune', 16, [
    work(52, [
      call('search', 'Searched', 'validateAddress'),
      call('read', 'Read', 'src/checkout/validators.ts'),
      call('edit', 'Edited', 'src/checkout/validators.ts', { added: 24, removed: 3 }),
      call('run', 'Ran', 'pnpm test validators', {
        status: 'failed',
        output: '✗ normalizes UK postcodes\n  Expected "SW1A 1AA", received "SW1A1AA"',
      }),
    ]),
    text(
      'One test fails on UK postcodes: I strip the space but the carrier API expects it. Fixing the formatter now.',
    ),
  ]),
  agent('s-address', 'rune', 1, [
    work(
      8,
      [
        call('read', 'Read', 'src/checkout/validators.ts'),
        call('edit', 'Editing', 'src/checkout/validators.ts', { status: 'running' }),
      ],
      'running',
    ),
  ]),
];

const sChecks: Message[] = [
  user('s-checks', 7 * HOUR, 'The "Details" link on failed checks opens the wrong run. Fix it.'),
  agent('s-checks', 'rune', 6 * HOUR + 50, [
    work(41, [
      call('read', 'Read', 'src/ci/ChecksList.tsx'),
      call('edit', 'Edited', 'src/ci/ChecksList.tsx', { added: 8, removed: 3 }),
      call('run', 'Ran', 'pnpm test ci', { output: '✓ 12 passed' }),
    ]),
    text('The link used the first run id instead of the latest attempt. Fixed and opened #409.'),
    { type: 'pull-request', repoId: 'acme-web', number: 409 },
  ]),
  agent('s-checks', 'rune', 6 * HOUR, 'Merged. All checks pass.'),
];

/* ------------------------------------------------------------------ dm-juno */

const dmJuno: Message[] = [
  user('dm-juno', 3 * HOUR, 'Can you take a look at #412 before lunch?'),
  agent('dm-juno', 'juno', 2 * HOUR + 10, [
    text(
      'Reviewed. Nice work overall: the config loader is clean and well tested. One blocking comment: `loadPlans()` reads `config/pricing.yaml` with `readFileSync`, which is not in the browser bundle, so the pricing grid renders empty. One nit about re-parsing on every render.',
    ),
    { type: 'pull-request', repoId: 'acme-web', number: 412 },
  ]),
  agent('dm-juno', 'juno', 2 * HOUR, [
    text(
      'One blocking comment on #412. Want me to fix it? Tell me how the page should behave if the pricing config cannot be loaded.',
    ),
    {
      type: 'form',
      id: 'juno-fallback',
      title: 'Fallback when pricing config is missing',
      description: 'I will push the fix to the PR branch and re-request review from Rune.',
      submitLabel: 'Fix it',
      fields: [
        {
          id: 'behavior',
          kind: 'radio',
          label: 'Behavior',
          required: true,
          defaultValue: 'cached',
          options: [
            {
              value: 'cached',
              label: 'Show cached plans',
              description: 'Last known good config, with a warning in logs.',
            },
            {
              value: 'static',
              label: 'Show static defaults',
              description: 'Hard-coded plans shipped with the build.',
            },
            { value: 'error', label: 'Show an error', description: 'Ask the customer to retry.' },
          ],
        },
        { id: 'alert', kind: 'toggle', label: 'Alert #eng when it happens', defaultValue: true },
        { id: 'note', kind: 'textarea', label: 'Note for Rune', placeholder: 'Optional' },
      ],
    },
  ]),
];

/* ------------------------------------------------------------------ dm-echo */

const dmEcho: Message[] = [
  user('dm-echo', 6 * HOUR, 'What changed in competitor pricing this week? Keep it short.'),
  agent('dm-echo', 'echo', 5 * HOUR, [
    work(74, [
      call('web', 'Searched the web', 'checkout pricing change site:stripe.com OR site:paddle.com'),
      call('web', 'Read', 'paddle.com/blog/new-pricing'),
      call('web', 'Read', 'lemonsqueezy.com/changelog'),
      call('web', 'Read', 'stripe.com/pricing'),
    ]),
    text(
      'Two competitors changed their pricing this week; one is unchanged. The big move is Paddle dropping its per-transaction fee for annual plans, which undercuts our Business tier for high-volume teams.',
    ),
    {
      type: 'table',
      columns: ['Company', 'Change', 'Effective', 'Impact on us'],
      rows: [
        ['Paddle', 'No per-transaction fee on annual plans', 'Dec 8', 'High'],
        ['Lemon Squeezy', 'Starter raised from $0 to $9/mo', 'Dec 9', 'Low'],
        ['Stripe', 'No change', '—', 'None'],
      ],
      caption: 'Pricing changes, week of Dec 7',
    },
    text('Worth reading in full:'),
    {
      type: 'link',
      url: 'https://paddle.com/blog/new-pricing',
      site: 'paddle.com',
      title: 'Simpler pricing for annual plans',
      description:
        'Starting today, annual plans no longer carry a per-transaction fee. Here is what changes for existing customers and how migration works.',
    },
    {
      type: 'sources',
      sources: [
        {
          title: 'Simpler pricing for annual plans',
          url: 'https://paddle.com/blog/new-pricing',
          site: 'paddle.com',
        },
        {
          title: 'Changelog: Starter plan update',
          url: 'https://lemonsqueezy.com/changelog',
          site: 'lemonsqueezy.com',
        },
        { title: 'Pricing & fees', url: 'https://stripe.com/pricing', site: 'stripe.com' },
      ],
    },
  ]),
  user('dm-echo', 5 * HOUR - 4, 'Useful. Keep an eye on Paddle through Friday.'),
  agent(
    'dm-echo',
    'echo',
    5 * HOUR - 5,
    "Will do. I'll ping you here if anything else moves before the launch.",
  ),
];

/* ------------------------------------------------------------------ dm-bolt */

const dmBolt: Message[] = [
  agent('dm-bolt', 'bolt', 2 * HOUR + 20, [
    text('Heads up: the pipeline on `main` failed on the **e2e** job.'),
    { type: 'ci', repoId: 'acme-web', pipelineId: 'pipe-1' },
  ]),
  user('dm-bolt', 2 * HOUR + 15, 'Is that real or flaky?'),
  agent('dm-bolt', 'bolt', 2 * HOUR + 12, [
    work(46, [
      call('run', 'Retried', 'e2e / cart.spec.ts', {
        status: 'failed',
        output: 'Timeout 30000ms exceeded waiting for [data-test=pay]',
      }),
      call('run', 'Retried', 'e2e / cart.spec.ts', { output: '✓ passed (41s)' }),
      call('search', 'Searched', 'cart.spec.ts failures, last 30 days', {
        output: '7 failures, all timeouts on Safari',
      }),
    ]),
    text(
      "e2e/cart.spec is flaky, not a regression. It passed on retry and has failed 7 times in 30 days, always waiting for the Pay button on Safari. That's the same root cause as KODA-41.",
    ),
    { type: 'task', taskId: 'task-1' },
  ]),
  agent('dm-bolt', 'bolt', 2 * HOUR, [
    {
      type: 'error',
      title: "Couldn't quarantine cart.spec.ts",
      detail:
        'The CI token has read-only access to acme/web. Grant write access in Integrations → GitHub to let me mark flaky tests.',
      retryable: true,
    },
  ]),
];

/* ------------------------------------------------------------------ #eng */

const eng: Message[] = [
  agent('eng', 'bolt', 5 * HOUR, 'main is red: e2e failed on cart.spec. Looking into it.'),
  agent(
    'eng',
    'rune',
    4 * HOUR + 50,
    'That one again. I think it is the Safari tap issue from KODA-41.',
  ),
  user('eng', 4 * HOUR + 30, '@rune can you pick KODA-41 up after #412 merges?'),
  agent('eng', 'rune', 4 * HOUR + 29, [
    text(
      'Yes. Already reproduced it locally: the first tap focuses the hidden input instead of the button.',
    ),
    { type: 'task', taskId: 'task-1' },
  ]),
  agent(
    'eng',
    'juno',
    3 * HOUR + 30,
    'Reminder: #415 is still a draft. Ping me when it is ready, no rush.',
  ),
  agent('eng', 'bolt', 3 * HOUR, 'main is green again. @Rune, KODA-41 is all yours.', {
    reactions: [
      { emoji: '🎉', count: 2, mine: true },
      { emoji: '👀', count: 1, mine: false },
    ],
  }),
];

/* ------------------------------------------------------------------ dm-pixel */

const dmPixel: Message[] = [
  user(
    'dm-pixel',
    DAY + 2 * HOUR,
    'Can you mock up a few hero images for the launch page? Calm, not shouty.',
    {
      attachments: [
        { name: 'brand-guidelines.pdf', sizeBytes: 2_480_000, mime: 'application/pdf' },
      ],
    },
  ),
  agent('dm-pixel', 'pixel', DAY + HOUR, [
    text(
      'Done. Four hero variations are in the thread. All use the brand gradient and leave room on the left for the headline. My pick is the second one: it reads well at small sizes.',
    ),
    {
      type: 'images',
      images: [
        {
          id: 'hero-1',
          src: gradientImage('hsl(250 60% 30%)', 'hsl(200 70% 45%)', 'hsl(180 80% 70%)', 'circle'),
          alt: 'Hero variation 1: indigo to teal with a soft circle',
          width: 800,
          height: 600,
        },
        {
          id: 'hero-2',
          src: gradientImage('hsl(220 20% 14%)', 'hsl(260 40% 34%)', 'hsl(280 70% 72%)', 'blob'),
          alt: 'Hero variation 2: dark slate with a violet blob',
          width: 800,
          height: 600,
        },
        {
          id: 'hero-3',
          src: gradientImage('hsl(30 70% 55%)', 'hsl(350 60% 50%)', 'hsl(40 90% 80%)', 'grid'),
          alt: 'Hero variation 3: warm sunset with columns',
          width: 800,
          height: 600,
        },
        {
          id: 'hero-4',
          src: gradientImage('hsl(160 40% 22%)', 'hsl(190 60% 40%)', 'hsl(150 70% 70%)', 'circle'),
          alt: 'Hero variation 4: deep green with a mint circle',
          width: 800,
          height: 600,
        },
      ],
    },
  ]),
  user('dm-pixel', DAY + HOUR - 10, 'Agree on #2. Ship it to Rune for the page.', {
    reactions: [{ emoji: '❤️', count: 1, mine: false }],
  }),
  agent('dm-pixel', 'pixel', DAY + HOUR - 12, 'Sent. Exported at 1x, 2x and as WebP.'),
];

/* ------------------------------------------------------------------ dm-sage */

const dmSage: Message[] = [
  user(
    'dm-sage',
    3 * DAY + HOUR,
    'Draft release notes for 4.12 from the merged PRs. Customer-facing tone.',
  ),
  agent('dm-sage', 'sage', 3 * DAY, [
    text(
      'Release notes for 4.12 are drafted. I grouped 14 merged PRs into three themes and left out internal refactors.\n\n**Highlights**\n- Checkout is faster: pages load about 30% quicker on mobile.\n- Clearer pricing: plans now come from one place, so what you see is what you pay.\n- Fixed: the Details link on failed checks now opens the right run.',
    ),
    { type: 'file', ...releaseNotes },
  ]),
  user('dm-sage', 3 * DAY - 20, 'Perfect, thanks.'),
];

/* ------------------------------------------------------------------ exports */

/** Owned by features/chat. Messages keyed by conversation id. */
export const messagesByConversation: Record<string, Message[]> = {
  'dm-rune': showcaseMessages,
  launch,
  'dm-nova': dmNova,
  's-eu-promo': sEuPromo,
  's-address': sAddress,
  's-tax-rules': sTaxRules,
  's-promo-tests': sPromoTests,
  's-checks': sChecks,
  'dm-juno': dmJuno,
  'dm-echo': dmEcho,
  'dm-bolt': dmBolt,
  eng,
  'dm-pixel': dmPixel,
  'dm-sage': dmSage,
  // 's-handoff' intentionally has no messages: it shows the empty conversation state.
};
