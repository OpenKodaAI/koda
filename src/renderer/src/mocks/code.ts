import type {
  DiffFile,
  DiffHunk,
  DiffLine,
  Issue,
  Pipeline,
  PullRequest,
  SourceControlState,
  TerminalSession,
} from '@/domain';
import { ago, DAY, HOUR } from './time';

/** Owned by features/code. */

// ---------------------------------------------------------------------------------------------
// Diff helpers: hunks are written as unified-diff text (' ' context, '+' add, '-' del) and the
// line numbers and +/- counts are derived, so fixtures stay readable and always consistent.
// ---------------------------------------------------------------------------------------------

function hunk(oldStart: number, newStart: number, context: string, body: string[]): DiffHunk {
  let oldNumber = oldStart;
  let newNumber = newStart;
  const lines: DiffLine[] = body.map((raw) => {
    const marker = raw[0];
    const content = raw.slice(1);
    if (marker === '+') return { kind: 'add', newNumber: newNumber++, content };
    if (marker === '-') return { kind: 'del', oldNumber: oldNumber++, content };
    return { kind: 'context', oldNumber: oldNumber++, newNumber: newNumber++, content };
  });
  const oldCount = lines.filter((line) => line.kind !== 'add').length;
  const newCount = lines.filter((line) => line.kind !== 'del').length;
  const suffix = context ? ` ${context}` : '';
  return {
    header: `@@ -${oldStart},${oldCount} +${newStart},${newCount} @@${suffix}`,
    lines,
  };
}

function file(
  path: string,
  status: DiffFile['status'],
  language: string,
  hunks: DiffHunk[],
  previousPath?: string,
): DiffFile {
  const all = hunks.flatMap((h) => h.lines);
  return {
    path,
    previousPath,
    status,
    language,
    hunks,
    added: all.filter((line) => line.kind === 'add').length,
    removed: all.filter((line) => line.kind === 'del').length,
  };
}

/** A whole new file as one hunk. */
function newFile(path: string, language: string, source: string[]): DiffFile {
  return file(path, 'added', language, [
    hunk(
      0,
      1,
      '',
      source.map((line) => `+${line}`),
    ),
  ]);
}

// ---------------------------------------------------------------------------------------------
// acme/web · wt-checkout (feature/checkout-flow-v2)
// ---------------------------------------------------------------------------------------------

const validatorsDiff = file('src/checkout/validators.ts', 'modified', 'typescript', [
  hunk(1, 1, '', [
    " import { z } from 'zod';",
    ' ',
    '-const POSTAL = /^\\d{5}(-\\d{4})?$/;',
    '+export function postalPattern(country: string): RegExp {',
    '+  switch (country) {',
    "+    case 'US':",
    '+      return /^\\d{5}(-\\d{4})?$/;',
    "+    case 'CA':",
    '+      return /^[A-Z]\\d[A-Z] ?\\d[A-Z]\\d$/i;',
    '+    default:',
    '+      return /^[\\w\\s-]{3,10}$/;',
    '+  }',
    '+}',
    ' ',
  ]),
  hunk(8, 17, 'export const addressSchema = z.object({', [
    '   line2: z.string().optional(),',
    '   city: z.string().min(1),',
    '   country: z.string().length(2),',
    '-  postalCode: z.string().regex(POSTAL),',
    '-});',
    '+  postalCode: z.string().trim(),',
    '+}).refine((a) => postalPattern(a.country).test(a.postalCode), {',
    "+  message: 'Enter a valid postal code', path: ['postalCode'],",
    '+});',
    ' ',
    ' export type Address = z.infer<typeof addressSchema>;',
  ]),
]);

const addressE2eDiff = newFile('tests/checkout/address.e2e.ts', 'typescript', [
  "import { expect, test } from '@playwright/test';",
  '',
  '// Regression for KODA-38: Canadian postcodes were rejected at checkout.',
  'const cases = [',
  "  { country: 'US', postal: '94107', ok: true },",
  "  { country: 'US', postal: '9410', ok: false },",
  "  { country: 'CA', postal: 'K1A 0B1', ok: true },",
  "  { country: 'PT', postal: '1000-001', ok: true },",
  '];',
  '',
  'for (const { country, postal, ok } of cases) {',
  "  test(`postal ${postal} in ${country} is ${ok ? 'accepted' : 'rejected'}`, async ({ page }) => {",
  "    await page.goto('/checkout/address');",
  "    await page.getByLabel('Country').selectOption(country);",
  "    await page.getByLabel('Postal code').fill(postal);",
  "    await page.getByRole('button', { name: 'Continue' }).click();",
  '',
  "    const error = page.getByText('Enter a valid postal code');",
  '    if (ok) await expect(error).toBeHidden();',
  '    else await expect(error).toBeVisible();',
  '  });',
  '}',
]);

const addressFormDiff = file('src/checkout/AddressForm.tsx', 'modified', 'tsx', [
  hunk(18, 18, 'export function AddressForm({ onSubmit }: AddressFormProps) {', [
    '   const form = useForm<Address>({',
    '     resolver: zodResolver(addressSchema),',
    "-    mode: 'onSubmit',",
    "+    mode: 'onBlur',",
    "+    reValidateMode: 'onChange',",
    '   });',
    "+  const country = form.watch('country');",
    ' ',
    '   return (',
    '     <form onSubmit={form.handleSubmit(onSubmit)} className="grid gap-3">',
  ]),
  hunk(41, 43, '', [
    '       <Field label="Postal code" error={form.formState.errors.postalCode?.message}>',
    '-        <Input {...form.register(\'postalCode\')} autoComplete="postal-code" />',
    '+        <Input {...form.register(\'postalCode\')} autoComplete="postal-code"',
    "+          placeholder={country === 'CA' ? 'K1A 0B1' : '94107'} />",
    '       </Field>',
    '     </fieldset>',
  ]),
]);

const checkoutCopyDiff = file('src/i18n/en/checkout.json', 'modified', 'json', [
  hunk(12, 12, '', [
    '   "address": {',
    '     "title": "Shipping address",',
    '-    "postalInvalid": "Invalid ZIP code"',
    '+    "postalInvalid": "Enter a valid postal code",',
    '+    "postalHint": "We ship to the US, Canada and the EU."',
    '   },',
  ]),
]);

const fixturesDiff = newFile('src/checkout/__fixtures__/addresses.ts', 'typescript', [
  "import type { Address } from '../validators';",
  '',
  'export const canadianAddress: Address = {',
  "  name: 'Maya Costa',",
  "  line1: '24 Sussex Dr',",
  "  city: 'Ottawa',",
  "  country: 'CA',",
  "  postalCode: 'K1M 1M4',",
  '};',
]);

// ---------------------------------------------------------------------------------------------
// acme/internal · wt-eu-promo and wt-handoff
// ---------------------------------------------------------------------------------------------

const taxRulesDiff = file('src/tax/rules.ts', 'modified', 'typescript', [
  hunk(22, 22, 'export function taxableAmount(order: Order): Money {', [
    '   const subtotal = sum(order.lines.map((line) => line.total));',
    '-  const taxable = subtotal;',
    '-  return applyPromo(taxable, order.promo);',
    '+  // EU rule: VAT is charged on the price actually paid, after the discount.',
    '+  const discounted = applyPromo(subtotal, order.promo);',
    "+  return order.region === 'EU' ? discounted : applyPromo(subtotal, order.promo);",
    ' }',
    ' ',
    ' export function vatRate(country: CountryCode): number {',
  ]),
]);

const promoApplyDiff = file('src/promo/apply.ts', 'modified', 'typescript', [
  hunk(9, 9, '', [
    ' export function applyPromo(amount: Money, promo?: Promo): Money {',
    '   if (!promo) return amount;',
    "-  if (promo.kind === 'percent') return amount.times(1 - promo.value / 100);",
    "+  if (promo.kind === 'percent') return amount.times(1 - promo.value / 100).round();",
    '   return amount.minus(promo.value).max(Money.zero(amount.currency));',
    ' }',
  ]),
]);

const promoTestDiff = newFile('tests/promo/eu.test.ts', 'typescript', [
  "import { describe, expect, it } from 'vitest';",
  "import { taxableAmount } from '../../src/tax/rules';",
  "import { order } from '../fixtures';",
  '',
  "describe('EU promo codes', () => {",
  "  it('charges VAT on the discounted price', () => {",
  "    const result = taxableAmount(order({ region: 'EU', subtotal: 100, promo: 'SPRING20' }));",
  "    expect(result.toString()).toBe('80.00 EUR');",
  '  });',
  '});',
]);

const handoffSummaryDiff = newFile('src/agents/handoff/summary.ts', 'typescript', [
  "import type { HandoffContext } from './types';",
  '',
  '/** Three short sections the next agent reads before it starts. */',
  'export function summarizeHandoff(context: HandoffContext): string {',
  '  const done = context.steps.filter((step) => step.status === "done");',
  '  const open = context.steps.filter((step) => step.status !== "done");',
  '  return [',
  "    `## Done\\n${done.map((step) => `- ${step.title}`).join('\\n')}`,",
  "    `## Open\\n${open.map((step) => `- ${step.title}`).join('\\n')}`,",
  '    `## Watch out\\n${context.risks.join("\\n") || "- Nothing flagged"}`,',
  "  ].join('\\n\\n');",
  '}',
]);

const handoffDocDiff = newFile('docs/handoff.md', 'markdown', [
  '# Agent handoff',
  '',
  'When an agent passes work on, it writes a summary with three sections:',
  '',
  '1. **Done** — what is finished and verified.',
  '2. **Open** — what is left, in order.',
  '3. **Watch out** — risks the next agent should know about.',
]);

export const sourceControlByWorktree: Record<string, SourceControlState> = {
  'wt-checkout': {
    worktreeId: 'wt-checkout',
    branch: 'feature/checkout-flow-v2',
    baseBranch: 'main',
    ahead: 2,
    behind: 0,
    changes: [
      {
        path: 'src/checkout/validators.ts',
        status: 'modified',
        staged: true,
        added: 14,
        removed: 3,
      },
      {
        path: 'tests/checkout/address.e2e.ts',
        status: 'added',
        staged: true,
        added: 22,
        removed: 0,
      },
      {
        path: 'src/checkout/AddressForm.tsx',
        status: 'modified',
        staged: false,
        added: 5,
        removed: 2,
      },
      {
        path: 'src/i18n/en/checkout.json',
        status: 'modified',
        staged: false,
        added: 2,
        removed: 1,
      },
      {
        path: 'src/checkout/__fixtures__/addresses.ts',
        status: 'untracked',
        staged: false,
        added: 9,
        removed: 0,
      },
    ],
    diffs: [validatorsDiff, addressE2eDiff, addressFormDiff, checkoutCopyDiff, fixturesDiff],
    recentCommits: [
      {
        sha: 'a41c9e2',
        message: 'Split address step out of CheckoutForm',
        author: 'Rune',
        at: ago(38),
      },
      {
        sha: '7d02b6f',
        message: 'Add country select with EU + CA',
        author: 'Rune',
        at: ago(2 * HOUR),
      },
      {
        sha: 'e5b81aa',
        message: 'Merge pull request #409 from fix/checks-detail-link',
        author: 'Maya Costa',
        at: ago(6 * HOUR),
      },
    ],
    notes: [
      {
        id: 'note-juno-1',
        author: { name: 'Juno', kind: 'agent', agentId: 'juno' },
        at: ago(9),
        body: 'The `i` flag lets lowercase postcodes through (`k1a 0b1`). Fine for validation, but normalize with `toUpperCase()` before we store it, or the label printer chokes.',
        path: 'src/checkout/validators.ts',
        line: 8,
      },
    ],
  },
  'wt-checks': {
    worktreeId: 'wt-checks',
    branch: 'fix/checks-detail-link',
    baseBranch: 'main',
    ahead: 0,
    behind: 3,
    changes: [],
    diffs: [],
    recentCommits: [
      {
        sha: 'c93e0d1',
        message: 'Open check details in the right panel',
        author: 'Rune',
        at: ago(7 * HOUR),
      },
      {
        sha: '18fa4b7',
        message: 'Link checks to their pipeline job',
        author: 'Rune',
        at: ago(8 * HOUR),
      },
      {
        sha: '0b2d7c3',
        message: 'Add test for checks detail link',
        author: 'Rune',
        at: ago(9 * HOUR),
      },
    ],
  },
  'wt-eu-promo': {
    worktreeId: 'wt-eu-promo',
    branch: 'fix/eu-promo-checkout',
    baseBranch: 'main',
    ahead: 1,
    behind: 0,
    changes: [
      { path: 'src/tax/rules.ts', status: 'modified', staged: true, added: 3, removed: 2 },
      { path: 'src/promo/apply.ts', status: 'modified', staged: false, added: 1, removed: 1 },
      { path: 'tests/promo/eu.test.ts', status: 'added', staged: false, added: 10, removed: 0 },
    ],
    diffs: [taxRulesDiff, promoApplyDiff, promoTestDiff],
    recentCommits: [
      { sha: '5fe20a9', message: 'Add EU region to Order', author: 'Rune', at: ago(25) },
      { sha: 'b71c4d0', message: 'Extract vatRate()', author: 'Nova', at: ago(3 * HOUR) },
      { sha: '22d9e1f', message: 'Bump money.js to 4.2', author: 'Maya Costa', at: ago(1 * DAY) },
    ],
  },
  'wt-handoff': {
    worktreeId: 'wt-handoff',
    branch: 'feature/agent-handoff-summary',
    baseBranch: 'main',
    ahead: 0,
    behind: 1,
    changes: [
      {
        path: 'src/agents/handoff/summary.ts',
        status: 'untracked',
        staged: false,
        added: 12,
        removed: 0,
      },
      { path: 'docs/handoff.md', status: 'untracked', staged: false, added: 7, removed: 0 },
    ],
    diffs: [handoffSummaryDiff, handoffDocDiff],
    recentCommits: [
      { sha: '9a0e3c5', message: 'Add HandoffContext type', author: 'Sage', at: ago(40) },
      { sha: 'f3c2a18', message: 'Sketch handoff flow', author: 'Sage', at: ago(5 * HOUR) },
      {
        sha: '64b1d0e',
        message: 'Rename agent session events',
        author: 'Maya Costa',
        at: ago(2 * DAY),
      },
    ],
  },
};

// ---------------------------------------------------------------------------------------------
// Pull requests
// ---------------------------------------------------------------------------------------------

const plansDiff = file('src/pricing/plans.ts', 'modified', 'typescript', [
  hunk(1, 1, '', [
    "-import type { Plan } from './types';",
    "+import { readFileSync } from 'node:fs';",
    "+import { parse } from 'yaml';",
    "+import { planSchema, type Plan } from './types';",
    ' ',
    '-export const plans: Plan[] = [',
    "-  { id: 'starter', name: 'Starter', monthly: 0, seats: 1 },",
    "-  { id: 'team', name: 'Team', monthly: 24, seats: 10 },",
    "-  { id: 'business', name: 'Business', monthly: 59, seats: 50 },",
    '-];',
    "+const CONFIG = new URL('../../config/pricing.yaml', import.meta.url);",
    '+',
    '+export function loadPlans(): Plan[] {',
    "+  const raw = parse(readFileSync(CONFIG, 'utf8')) as { plans: unknown[] };",
    '+  return raw.plans.map((plan) => planSchema.parse(plan));',
    '+}',
    '+',
    '+export const plans = loadPlans();',
    ' ',
    ' export function planById(id: string): Plan | undefined {',
    '   return plans.find((plan) => plan.id === id);',
  ]),
]);

const pricingYamlDiff = newFile('config/pricing.yaml', 'yaml', [
  '# Source of truth for plan names and prices. Read at build time.',
  'plans:',
  '  - id: starter',
  '    name: Starter',
  '    monthly: 0',
  '    seats: 1',
  '  - id: team',
  '    name: Team',
  '    monthly: 24',
  '    seats: 10',
  '  - id: business',
  '    name: Business',
  '    monthly: 59',
  '    seats: 50',
]);

const pricingTableDiff = file('src/pricing/PricingTable.tsx', 'modified', 'tsx', [
  hunk(1, 1, '', [
    "-import { plans } from './plans';",
    "+import { loadPlans } from './plans';",
    "+import { formatPrice } from '@/lib/money';",
    ' ',
    ' export function PricingTable() {',
    '+  const plans = loadPlans();',
    '   return (',
    '     <div className="grid grid-cols-3 gap-6">',
    '       {plans.map((plan) => (',
  ]),
  hunk(14, 16, '', [
    '           <h3 className="text-lg font-medium">{plan.name}</h3>',
    '-          <p className="text-3xl">${plan.monthly}</p>',
    '+          <p className="text-3xl">{formatPrice(plan.monthly, \'USD\')}</p>',
    '           <p className="text-sm text-muted">{plan.seats} seats</p>',
  ]),
]);

const plansTestDiff = newFile('tests/pricing/plans.test.ts', 'typescript', [
  "import { describe, expect, it } from 'vitest';",
  "import { loadPlans } from '../../src/pricing/plans';",
  '',
  "describe('loadPlans', () => {",
  "  it('reads every plan from config/pricing.yaml', () => {",
  "    expect(loadPlans().map((plan) => plan.id)).toEqual(['starter', 'team', 'business']);",
  '  });',
  '});',
]);

const checksLinkDiff = file('src/ci/ChecksList.tsx', 'modified', 'tsx', [
  hunk(30, 30, '', [
    '       <CheckRow',
    '         check={check}',
    '-        href={check.url}',
    '+        onOpen={() => openCheckDetail(check.id)}',
    '       />',
  ]),
]);

const heroCopyDiff = file('src/marketing/hero.json', 'modified', 'json', [
  hunk(1, 1, '', [
    ' {',
    '-  "title": "Ship faster with Acme",',
    '-  "subtitle": "The checkout your customers deserve."',
    '+  "title": "Checkout that just works",',
    '+  "subtitle": "One tap on every device. Live this Friday."',
    ' }',
  ]),
]);

const safariPayDiff = file('src/checkout/PayButton.tsx', 'modified', 'tsx', [
  hunk(12, 12, '', [
    '   return (',
    '     <button',
    '-      onClick={pay}',
    '+      onPointerUp={pay}',
    '+      style={{ touchAction: "manipulation" }}',
    '       disabled={pending}',
    '       className="pay-button"',
  ]),
]);

const vatInternalDiff = file('src/tax/rules.ts', 'modified', 'typescript', [
  taxRulesDiff.hunks[0]!,
]);

const e2eLog = `Running 46 tests using 4 workers

  ✓  1 [chromium] › checkout/address.e2e.ts:11:3 › postal 94107 in US is accepted (1.2s)
  ✓  2 [chromium] › checkout/address.e2e.ts:11:3 › postal K1A 0B1 in CA is accepted (1.1s)
  ✓  3 [chromium] › cart.spec.ts:8:3 › adds an item to the cart (2.4s)
  ✘  4 [chromium] › pricing.spec.ts:14:3 › shows the three plans from config (5.1s)

  1) [chromium] › pricing.spec.ts:14:3 › shows the three plans from config

    Error: expect(locator).toHaveText(expected) failed

    Locator: getByRole('heading', { level: 3 })
    Expected: ["Starter", "Team", "Business"]
    Received: []
    Timeout: 5000ms

      14 |   await page.goto('/pricing');
      15 |   const names = page.getByRole('heading', { level: 3 });
    > 16 |   await expect(names).toHaveText(['Starter', 'Team', 'Business']);
         |                       ^
      17 | });

    Error: ENOENT: no such file or directory, open '/app/config/pricing.yaml'
        at loadPlans (src/pricing/plans.ts:9:29)

  1 failed
    [chromium] › pricing.spec.ts:14:3 › shows the three plans from config
  45 passed (1.6m)
Error: Process completed with exit code 1.`;

export const pullRequests: PullRequest[] = [
  {
    repoId: 'acme-web',
    number: 412,
    title: 'Read pricing plans from config',
    body: 'Plan names and prices now live in `config/pricing.yaml` instead of being hard-coded in `plans.ts`, so marketing can change them without a deploy of the app code.\n\n**What changed**\n- `loadPlans()` reads and validates the YAML with the existing `planSchema`\n- `PricingTable` formats prices with `formatPrice`\n- New unit test for the loader\n\nCloses #1293.',
    state: 'open',
    author: { name: 'Rune', kind: 'agent', agentId: 'rune' },
    sourceBranch: 'feature/checkout-flow-v2',
    targetBranch: 'main',
    added: plansDiff.added + pricingYamlDiff.added + pricingTableDiff.added + plansTestDiff.added,
    removed: plansDiff.removed + pricingTableDiff.removed,
    filesChanged: 4,
    commits: 3,
    labels: ['pricing', 'launch'],
    reviewers: [
      { name: 'Juno', state: 'changes-requested' },
      { name: 'Maya Costa', state: 'pending' },
    ],
    reviewDecision: 'changes-requested',
    mergeable: 'blocked',
    checks: [
      { id: 'c-lint', name: 'lint', status: 'success', durationSeconds: 38, detail: 'No problems' },
      {
        id: 'c-unit',
        name: 'unit',
        status: 'success',
        durationSeconds: 134,
        detail: '412 tests passed',
      },
      {
        id: 'c-e2e',
        name: 'e2e',
        status: 'failure',
        durationSeconds: 242,
        detail: '1 failed, 45 passed',
        log: e2eLog,
      },
      {
        id: 'c-preview',
        name: 'preview deploy',
        status: 'running',
        durationSeconds: 51,
        detail: 'Building on Vercel',
      },
    ],
    comments: [
      {
        id: 'pr412-c1',
        author: { name: 'Juno', kind: 'agent', agentId: 'juno' },
        at: ago(2 * HOUR + 10),
        review: 'changes-requested',
        body: 'Nice cleanup. One blocker: `readFileSync` runs in the browser bundle, so the pricing page breaks at runtime. Load the YAML at build time instead.',
      },
      {
        id: 'pr412-c2',
        author: { name: 'Juno', kind: 'agent', agentId: 'juno' },
        at: ago(2 * HOUR + 9),
        path: 'src/pricing/plans.ts',
        line: 9,
        body: '`node:fs` is not available in the client bundle. Import the YAML through the Vite plugin (`?raw`) or generate a JSON file at build time.',
        replies: [
          {
            id: 'pr412-c2-r1',
            author: { name: 'Rune', kind: 'agent', agentId: 'rune' },
            at: ago(HOUR + 50),
            body: 'Agreed. I will switch to `import pricing from "../../config/pricing.yaml?raw"` and parse it at module load.',
          },
          {
            id: 'pr412-c2-r2',
            author: { name: 'Maya Costa', kind: 'human' },
            at: ago(HOUR + 20),
            body: 'Prefer the build-time JSON — keeps `yaml` out of the bundle.',
          },
        ],
      },
      {
        id: 'pr412-c3',
        author: { name: 'Juno', kind: 'agent', agentId: 'juno' },
        at: ago(2 * HOUR + 8),
        path: 'src/pricing/PricingTable.tsx',
        line: 5,
        resolved: true,
        body: 'Calling `loadPlans()` on every render re-parses the file. Hoist it or use the exported `plans`.',
        replies: [
          {
            id: 'pr412-c3-r1',
            author: { name: 'Rune', kind: 'agent', agentId: 'rune' },
            at: ago(HOUR + 45),
            body: 'Fixed in 3f1a2c9.',
          },
        ],
      },
      {
        id: 'pr412-c4',
        author: { name: 'Bolt', kind: 'bot', agentId: 'bolt' },
        at: ago(40),
        body: '`e2e` failed on `pricing.spec.ts`: the config file is not found in the preview container (`ENOENT /app/config/pricing.yaml`). Same root cause as Juno’s comment — not a flaky test.',
      },
    ],
    files: [plansDiff, pricingYamlDiff, pricingTableDiff, plansTestDiff],
    linked: [{ kind: 'issue', id: '1293', title: 'Pricing page shows stale plan names' }],
    createdAt: ago(5 * HOUR),
    updatedAt: ago(40),
  },
  {
    repoId: 'acme-web',
    number: 409,
    title: 'Fix CI checks detail link',
    body: 'The "Details" link on each check opened the raw provider URL. It now opens the check in the right panel with the job log.\n\nFixes #1281.',
    state: 'merged',
    author: { name: 'Rune', kind: 'agent', agentId: 'rune' },
    sourceBranch: 'fix/checks-detail-link',
    targetBranch: 'main',
    added: 12,
    removed: 4,
    filesChanged: 3,
    commits: 3,
    labels: ['ci', 'bug'],
    reviewers: [
      { name: 'Juno', state: 'approved' },
      { name: 'Maya Costa', state: 'approved' },
    ],
    reviewDecision: 'approved',
    mergeable: 'clean',
    checks: [
      { id: 'c-lint', name: 'lint', status: 'success', durationSeconds: 35 },
      { id: 'c-unit', name: 'unit', status: 'success', durationSeconds: 121 },
      { id: 'c-e2e', name: 'e2e', status: 'success', durationSeconds: 228 },
    ],
    comments: [
      {
        id: 'pr409-c1',
        author: { name: 'Juno', kind: 'agent', agentId: 'juno' },
        at: ago(7 * HOUR),
        review: 'approved',
        body: 'Small and well tested. Approving.',
      },
      {
        id: 'pr409-c2',
        author: { name: 'Maya Costa', kind: 'human' },
        at: ago(6 * HOUR + 10),
        review: 'approved',
        body: 'Thanks Rune 🙌',
      },
    ],
    files: [checksLinkDiff],
    linked: [{ kind: 'issue', id: '1281', title: 'Check "Details" opens the wrong page' }],
    createdAt: ago(9 * HOUR),
    updatedAt: ago(6 * HOUR),
  },
  {
    repoId: 'acme-web',
    number: 415,
    title: 'Fix pay button ignoring first tap on Safari',
    body: 'Safari on iOS swallows the first `click` when the button sits inside a scrollable sheet. Listening to `pointerup` and setting `touch-action: manipulation` fixes it.\n\nStill testing on an iPhone 13 — draft until then.',
    state: 'draft',
    author: { name: 'Rune', kind: 'agent', agentId: 'rune' },
    sourceBranch: 'fix/safari-pay-tap',
    targetBranch: 'main',
    added: 2,
    removed: 1,
    filesChanged: 1,
    commits: 1,
    labels: ['bug', 'safari', 'checkout'],
    reviewers: [{ name: 'Juno', state: 'pending' }],
    reviewDecision: 'review-required',
    mergeable: 'checking',
    checks: [
      { id: 'c-lint', name: 'lint', status: 'success', durationSeconds: 36 },
      { id: 'c-unit', name: 'unit', status: 'running', durationSeconds: 74 },
      { id: 'c-e2e', name: 'e2e', status: 'queued' },
      { id: 'c-preview', name: 'preview deploy', status: 'queued' },
    ],
    comments: [],
    files: [safariPayDiff],
    linked: [
      { kind: 'task', id: 'task-1', title: 'Pay button ignores first tap on Safari' },
      { kind: 'issue', id: '1287', title: 'Pay button ignores first tap on Safari' },
    ],
    createdAt: ago(55),
    updatedAt: ago(4),
  },
  {
    repoId: 'acme-web',
    number: 418,
    title: 'Update hero copy for Friday launch',
    body: 'New headline and subtitle from the launch brief. Pixel checked both at 320px and 1440px.',
    state: 'open',
    author: { name: 'Pixel', kind: 'agent', agentId: 'pixel' },
    sourceBranch: 'copy/launch-hero',
    targetBranch: 'main',
    added: 2,
    removed: 2,
    filesChanged: 1,
    commits: 1,
    labels: ['launch', 'copy'],
    reviewers: [
      { name: 'Maya Costa', state: 'approved' },
      { name: 'Juno', state: 'approved' },
    ],
    reviewDecision: 'approved',
    mergeable: 'clean',
    checks: [
      { id: 'c-lint', name: 'lint', status: 'success', durationSeconds: 33 },
      { id: 'c-unit', name: 'unit', status: 'success', durationSeconds: 118 },
      { id: 'c-e2e', name: 'e2e', status: 'success', durationSeconds: 231 },
      {
        id: 'c-preview',
        name: 'preview deploy',
        status: 'success',
        durationSeconds: 64,
        detail: 'acme-web-418.vercel.app',
      },
    ],
    comments: [
      {
        id: 'pr418-c1',
        author: { name: 'Maya Costa', kind: 'human' },
        at: ago(30),
        review: 'approved',
        body: 'Love it. Ship it with the launch.',
      },
      {
        id: 'pr418-c2',
        author: { name: 'Juno', kind: 'agent', agentId: 'juno' },
        at: ago(22),
        review: 'approved',
        body: 'Copy only, no layout shift on mobile. Approved.',
      },
    ],
    files: [heroCopyDiff],
    createdAt: ago(3 * HOUR),
    updatedAt: ago(22),
  },
  {
    repoId: 'acme-web',
    number: 401,
    title: 'Try Stripe Elements v3 for the card field',
    body: 'Spike. Closing — v3 still has the Safari autofill bug.',
    state: 'closed',
    author: { name: 'Maya Costa', kind: 'human' },
    sourceBranch: 'spike/stripe-elements-v3',
    targetBranch: 'main',
    added: 64,
    removed: 31,
    filesChanged: 5,
    commits: 4,
    labels: ['spike'],
    reviewers: [],
    reviewDecision: 'review-required',
    mergeable: 'conflicts',
    checks: [{ id: 'c-unit', name: 'unit', status: 'success', durationSeconds: 120 }],
    comments: [],
    files: [],
    createdAt: ago(4 * DAY),
    updatedAt: ago(3 * DAY),
  },
  {
    repoId: 'acme-internal',
    number: 88,
    title: 'Apply VAT after EU promo discount',
    body: 'EU customers were charged VAT on the full price when they used a promo code. VAT is now computed on the discounted amount.\n\nSplit across agents: Rune wrote `tax-rules`, Juno is writing `promo-tests`.',
    state: 'open',
    author: { name: 'Nova', kind: 'agent', agentId: 'nova' },
    sourceBranch: 'fix/eu-promo-checkout',
    targetBranch: 'main',
    added: 3,
    removed: 2,
    filesChanged: 1,
    commits: 2,
    labels: ['tax', 'eu-promo'],
    reviewers: [{ name: 'Maya Costa', state: 'pending' }],
    reviewDecision: 'review-required',
    mergeable: 'blocked',
    checks: [
      { id: 'c-build', name: 'build', status: 'success', durationSeconds: 92 },
      {
        id: 'c-promo',
        name: 'promo-tests',
        status: 'failure',
        durationSeconds: 47,
        detail: 'expected 80.00 EUR, got 79.99 EUR',
        log: " FAIL  tests/promo/eu.test.ts > EU promo codes > charges VAT on the discounted price\nAssertionError: expected '79.99 EUR' to be '80.00 EUR'\n ❯ tests/promo/eu.test.ts:8:32\n\n Test Files  1 failed | 11 passed (12)\n      Tests  1 failed | 63 passed (64)",
      },
    ],
    comments: [],
    files: [vatInternalDiff],
    createdAt: ago(2 * HOUR),
    updatedAt: ago(12),
  },
];

// ---------------------------------------------------------------------------------------------
// Issues
// ---------------------------------------------------------------------------------------------

const bug = { name: 'bug', hue: 25 };
const checkout = { name: 'checkout', hue: 155 };
const launch = { name: 'launch', hue: 300 };

export const issues: Issue[] = [
  {
    repoId: 'acme-web',
    number: 1287,
    title: 'Pay button ignores first tap on Safari',
    body: 'On iOS Safari 18 the **Pay** button needs two taps when the order summary sheet is open. First tap only scrolls.\n\nRepro: iPhone 13, open cart → checkout → tap Pay. Happens about 4 in 5 times.\n\nReported by 12 customers this week.',
    state: 'open',
    author: 'Maya Costa',
    labels: [bug, { name: 'safari', hue: 245 }, checkout],
    assigneeAgentId: 'rune',
    comments: [
      {
        id: 'is1287-c1',
        author: 'Support',
        at: ago(3 * HOUR + 20),
        body: 'Two more reports this morning, both iPhone 14 on iOS 18.1.',
      },
      {
        id: 'is1287-c2',
        author: 'Pixel',
        at: ago(2 * HOUR + 5),
        body: 'Reproduced on a real device. The first tap lands while the summary sheet is still animating its focus ring.',
      },
      {
        id: 'is1287-c3',
        author: 'Rune',
        at: ago(HOUR + 40),
        body: 'Root cause is `pointer-events: none` during the button transition in `PayButton.tsx`. Fix and regression test are on `fix/safari-pay-tap`.',
      },
    ],
    source: 'github',
    createdAt: ago(2 * DAY),
  },
  {
    repoId: 'acme-web',
    number: 1290,
    title: 'Canadian postal codes rejected at checkout',
    body: 'Addresses like `K1A 0B1` fail validation. The regex only accepts US ZIP codes.',
    state: 'open',
    author: 'Support',
    labels: [bug, checkout],
    assigneeAgentId: 'rune',
    comments: [
      {
        id: 'is1290-c1',
        author: 'Support',
        at: ago(2 * DAY),
        body: 'Three tickets from Ontario so far.',
      },
      {
        id: 'is1290-c2',
        author: 'Rune',
        at: ago(DAY + 3 * HOUR),
        body: 'Swapping the ZIP-only regex for per-country rules from the address schema.',
      },
    ],
    source: 'linear',
    createdAt: ago(3 * DAY),
  },
  {
    repoId: 'acme-web',
    number: 1293,
    title: 'Pricing page shows stale plan names',
    body: 'Marketing renamed "Pro" to "Team" last week but the pricing page still says Pro in two places. Plans should come from one config file.',
    state: 'open',
    author: 'Echo',
    labels: [{ name: 'pricing', hue: 85 }, launch],
    assigneeAgentId: 'rune',
    comments: [
      {
        id: 'is1293-c1',
        author: 'Juno',
        at: ago(3 * DAY),
        body: 'Agreed — prices should live in one config file so marketing can change them without a code change.',
      },
      {
        id: 'is1293-c2',
        author: 'Rune',
        at: ago(5 * HOUR),
        body: 'Fixed in #412: plans now load from `config/pricing.yaml`.',
      },
    ],
    source: 'github',
    createdAt: ago(4 * DAY),
  },
  {
    repoId: 'acme-web',
    number: 1295,
    title: 'Show “VAT included” note under totals for EU',
    body: 'Legal asked for a short note under the order total for EU customers.',
    state: 'open',
    author: 'Legal',
    labels: [{ name: 'eu-promo', hue: 190 }, checkout],
    comments: [
      {
        id: 'is1295-c1',
        author: 'Maya Costa',
        at: ago(4 * DAY),
        body: 'Copy is approved: “Prices include VAT.”',
      },
    ],
    source: 'jira',
    createdAt: ago(5 * DAY),
  },
  {
    repoId: 'acme-web',
    number: 1298,
    title: 'Hero image causes layout shift on mobile',
    body: 'CLS of 0.21 on the landing page at 390px. The hero image has no intrinsic size.',
    state: 'open',
    author: 'Pixel',
    labels: [{ name: 'performance', hue: 55 }, launch],
    comments: [],
    source: 'github',
    createdAt: ago(20 * HOUR),
  },
  {
    repoId: 'acme-web',
    number: 1301,
    title: 'Flaky e2e: cart.spec times out on CI',
    body: '`cart.spec.ts` fails about once in 15 runs waiting for the toast. Bolt tagged it flaky.',
    state: 'open',
    author: 'Bolt',
    labels: [
      { name: 'ci', hue: 275 },
      { name: 'flaky', hue: 350 },
    ],
    assigneeAgentId: 'bolt',
    comments: [
      {
        id: 'is1301-c1',
        author: 'Bolt',
        at: ago(8 * HOUR),
        body: 'Failed in 2 of the last 30 runs, both on the `toast` wait.',
      },
      {
        id: 'is1301-c2',
        author: 'Bolt',
        at: ago(5 * HOUR),
        body: 'Quarantined behind the `flaky` tag until it is fixed.',
      },
      {
        id: 'is1301-c3',
        author: 'Maya Costa',
        at: ago(3 * HOUR),
        body: 'Please wait for the toast animation to finish instead of raising the timeout.',
      },
    ],
    source: 'gitlab',
    createdAt: ago(9 * HOUR),
  },
  {
    repoId: 'acme-web',
    number: 1281,
    title: 'Check "Details" opens the wrong page',
    body: 'Clicking Details on a failed check opens the provider homepage.',
    state: 'closed',
    author: 'Maya Costa',
    labels: [bug, { name: 'ci', hue: 275 }],
    assigneeAgentId: 'rune',
    comments: [
      {
        id: 'is1281-c1',
        author: 'Rune',
        at: ago(5 * DAY),
        body: 'Details now opens the check in the right panel with its job log. Fixed in #409.',
      },
      {
        id: 'is1281-c2',
        author: 'Maya Costa',
        at: ago(4 * DAY),
        body: 'Confirmed on main, closing.',
      },
    ],
    source: 'github',
    createdAt: ago(6 * DAY),
  },
  {
    repoId: 'acme-internal',
    number: 61,
    title: 'EU promo codes skip tax',
    body: 'Orders from DE and FR with SPRING20 are charged VAT on the undiscounted price.',
    state: 'open',
    author: 'Finance',
    labels: [bug, { name: 'tax', hue: 190 }],
    assigneeAgentId: 'nova',
    comments: [
      {
        id: 'is61-c1',
        author: 'Finance',
        at: ago(20 * HOUR),
        body: 'Affects about 140 orders since Monday.',
      },
      {
        id: 'is61-c2',
        author: 'Nova',
        at: ago(16 * HOUR),
        body: 'VAT is computed before the discount is applied. Splitting the fix into calculation and receipt changes.',
      },
      {
        id: 'is61-c3',
        author: 'Maya Costa',
        at: ago(12 * HOUR),
        body: 'Please add tests for DE and FR before this ships.',
      },
    ],
    source: 'linear',
    createdAt: ago(1 * DAY),
  },
  {
    repoId: 'acme-internal',
    number: 64,
    title: 'Agent handoff summary is too long',
    body: 'Handoffs between agents paste the whole transcript. Summarize in three sections.',
    state: 'open',
    author: 'Maya Costa',
    labels: [{ name: 'agents', hue: 300 }],
    assigneeAgentId: 'sage',
    comments: [
      {
        id: 'is64-c1',
        author: 'Sage',
        at: ago(DAY + 6 * HOUR),
        body: 'Proposed sections: what changed, what is open, what to do next.',
      },
      {
        id: 'is64-c2',
        author: 'Maya Costa',
        at: ago(DAY),
        body: 'Looks good. Cap it at around 150 words.',
      },
    ],
    source: 'gitlab',
    createdAt: ago(2 * DAY),
  },
  {
    repoId: 'acme-internal',
    number: 66,
    title: 'Rotate the staging database password',
    body: 'Quarterly rotation. Update the secret in the deploy pipeline too.',
    state: 'open',
    author: 'Security',
    labels: [{ name: 'ops', hue: 125 }],
    comments: [],
    source: 'jira',
    createdAt: ago(6 * DAY),
  },
];

// ---------------------------------------------------------------------------------------------
// Pipelines
// ---------------------------------------------------------------------------------------------

const installLog = `$ pnpm install --frozen-lockfile
Lockfile is up to date, resolution step is skipped
Packages: +1184
Progress: resolved 1184, reused 1184, downloaded 0, added 1184, done
Done in 14.2s`;

const typecheckLog = `$ pnpm typecheck
> tsc --noEmit -p tsconfig.json
Done in 21.8s`;

const buildLog = `$ pnpm build
vite v8.4.2 building for production...
✓ 1532 modules transformed.
dist/index.html                  0.62 kB
dist/assets/index-4f2a1c.css    48.11 kB │ gzip: 9.02 kB
dist/assets/index-b81e0d.js    412.37 kB │ gzip: 131.45 kB
✓ built in 18.44s`;

const lintLog = `$ pnpm lint
> eslint . --max-warnings 0
✓ No problems (0 errors, 0 warnings)`;

const unitLog = `$ pnpm test --run
 RUN  v5.1.2 /app

 ✓ tests/pricing/plans.test.ts (1 test) 12ms
 ✓ tests/checkout/validators.test.ts (14 tests) 31ms
 ✓ tests/cart/totals.test.ts (22 tests) 18ms
 ✓ tests/lib/money.test.ts (41 tests) 9ms

 Test Files  38 passed (38)
      Tests  412 passed (412)
   Duration  2.14s`;

const unitRunningLog = `$ pnpm test --run
 RUN  v5.1.2 /app

 ✓ tests/checkout/validators.test.ts (16 tests) 33ms
 ✓ tests/cart/totals.test.ts (22 tests) 18ms
 ✓ tests/lib/money.test.ts (41 tests) 9ms
 ✓ tests/checkout/address.test.ts (8 tests) 22ms`;

const job = (
  id: string,
  name: string,
  status: Pipeline['status'],
  durationSeconds?: number,
  log?: string,
) => ({ id, name, status, durationSeconds, log });

export const pipelines: Pipeline[] = [
  {
    id: 'pipe-1',
    repoId: 'acme-web',
    name: 'CI',
    branch: 'feature/checkout-flow-v2',
    commitSha: '3f1a2c9',
    commitMessage: 'Hoist loadPlans out of render',
    trigger: 'pull-request',
    status: 'failure',
    startedAt: ago(48),
    durationSeconds: 412,
    failureSummary:
      'The e2e job failed on `pricing.spec.ts` because `config/pricing.yaml` is not in the preview container: `loadPlans()` reads it with `readFileSync` at runtime and gets ENOENT, so the pricing page renders no plans. Not a flaky test — the same cause as Juno’s review comment on #412. Fix: import the YAML at build time (or copy `config/` into the image), then re-run e2e.',
    stages: [
      {
        name: 'build',
        jobs: [
          job('p1-install', 'install', 'success', 16, installLog),
          job('p1-typecheck', 'typecheck', 'success', 24, typecheckLog),
          job('p1-build', 'build', 'success', 31, buildLog),
        ],
      },
      {
        name: 'test',
        jobs: [
          job('p1-lint', 'lint', 'success', 38, lintLog),
          job('p1-unit', 'unit', 'success', 134, unitLog),
          job('p1-e2e', 'e2e', 'failure', 242, `$ pnpm e2e --reporter=list\n${e2eLog}`),
        ],
      },
      {
        name: 'deploy',
        jobs: [
          job('p1-preview', 'preview', 'skipped', undefined, 'Skipped: a required job failed.'),
        ],
      },
    ],
  },
  {
    id: 'pipe-2',
    repoId: 'acme-web',
    name: 'CI',
    branch: 'feature/checkout-flow-v2',
    commitSha: 'a41c9e2',
    commitMessage: 'Split address step out of CheckoutForm',
    trigger: 'push',
    status: 'running',
    startedAt: ago(3),
    stages: [
      {
        name: 'build',
        jobs: [
          job('p2-install', 'install', 'success', 15, installLog),
          job('p2-typecheck', 'typecheck', 'success', 23, typecheckLog),
          job('p2-build', 'build', 'success', 30, buildLog),
        ],
      },
      {
        name: 'test',
        jobs: [
          job('p2-lint', 'lint', 'success', 37, lintLog),
          job('p2-unit', 'unit', 'running', 71, unitRunningLog),
          job('p2-e2e', 'e2e', 'queued'),
        ],
      },
      { name: 'deploy', jobs: [job('p2-preview', 'preview', 'queued')] },
    ],
  },
  {
    id: 'pipe-3',
    repoId: 'acme-web',
    name: 'CI',
    branch: 'main',
    commitSha: 'e5b81aa',
    commitMessage: 'Merge pull request #409 from fix/checks-detail-link',
    trigger: 'push',
    status: 'success',
    startedAt: ago(6 * HOUR),
    durationSeconds: 388,
    stages: [
      {
        name: 'build',
        jobs: [
          job('p3-install', 'install', 'success', 14, installLog),
          job('p3-typecheck', 'typecheck', 'success', 22, typecheckLog),
          job('p3-build', 'build', 'success', 29, buildLog),
        ],
      },
      {
        name: 'test',
        jobs: [
          job('p3-lint', 'lint', 'success', 35, lintLog),
          job('p3-unit', 'unit', 'success', 121, unitLog),
          job(
            'p3-e2e',
            'e2e',
            'success',
            228,
            '$ pnpm e2e --reporter=list\nRunning 46 tests using 4 workers\n\n  46 passed (3.8m)',
          ),
        ],
      },
      {
        name: 'deploy',
        jobs: [
          job(
            'p3-staging',
            'staging',
            'success',
            48,
            '$ vercel deploy --prebuilt\n✓ Deployed to staging.acme.dev [48s]',
          ),
          job(
            'p3-prod',
            'production',
            'success',
            52,
            '$ vercel deploy --prebuilt --prod\n✓ Production: https://acme.dev [52s]',
          ),
        ],
      },
    ],
  },
  {
    id: 'pipe-4',
    repoId: 'acme-web',
    name: 'Nightly e2e',
    branch: 'main',
    commitSha: '7c2e4f0',
    commitMessage: 'Bump playwright to 1.63',
    trigger: 'schedule',
    status: 'success',
    startedAt: ago(14 * HOUR),
    durationSeconds: 1104,
    stages: [
      { name: 'build', jobs: [job('p4-install', 'install', 'success', 18, installLog)] },
      {
        name: 'test',
        jobs: [
          job(
            'p4-chromium',
            'chromium',
            'success',
            342,
            'Running 46 tests using 4 workers\n\n  46 passed (5.7m)',
          ),
          job(
            'p4-webkit',
            'webkit',
            'success',
            401,
            'Running 46 tests using 4 workers\n\n  46 passed (6.7m)',
          ),
          job(
            'p4-firefox',
            'firefox',
            'success',
            359,
            'Running 46 tests using 4 workers\n\n  46 passed (6.0m)',
          ),
        ],
      },
      {
        name: 'deploy',
        jobs: [job('p4-report', 'report', 'success', 6, '✓ Uploaded report to artifacts')],
      },
    ],
  },
  {
    id: 'pipe-5',
    repoId: 'acme-web',
    name: 'Release',
    branch: 'main',
    commitSha: 'd18b2a7',
    commitMessage: 'Release 4.12.0',
    trigger: 'manual',
    status: 'cancelled',
    startedAt: ago(1 * DAY + 2 * HOUR),
    durationSeconds: 61,
    stages: [
      { name: 'build', jobs: [job('p5-build', 'build', 'success', 33, buildLog)] },
      {
        name: 'test',
        jobs: [
          job(
            'p5-smoke',
            'smoke',
            'cancelled',
            28,
            '$ pnpm e2e --grep @smoke\nCancelled by Maya Costa',
          ),
        ],
      },
      { name: 'deploy', jobs: [job('p5-prod', 'production', 'skipped')] },
    ],
  },
  {
    id: 'pipe-6',
    repoId: 'acme-internal',
    name: 'CI',
    branch: 'fix/eu-promo-checkout',
    commitSha: '5fe20a9',
    commitMessage: 'Add EU region to Order',
    trigger: 'pull-request',
    status: 'failure',
    startedAt: ago(20),
    durationSeconds: 139,
    failureSummary:
      '`promo-tests` expects 80.00 EUR but gets 79.99 EUR: `applyPromo` rounds after converting to cents, losing a cent on 20% of 99.99. Round once at the end of `taxableAmount()` instead.',
    stages: [
      { name: 'build', jobs: [job('p6-build', 'build', 'success', 92, buildLog)] },
      {
        name: 'test',
        jobs: [
          job(
            'p6-promo',
            'promo-tests',
            'failure',
            47,
            " FAIL  tests/promo/eu.test.ts > EU promo codes > charges VAT on the discounted price\nAssertionError: expected '79.99 EUR' to be '80.00 EUR'\n ❯ tests/promo/eu.test.ts:8:32\n\n Test Files  1 failed | 11 passed (12)\n      Tests  1 failed | 63 passed (64)\nError: Process completed with exit code 1.",
          ),
        ],
      },
      { name: 'deploy', jobs: [job('p6-staging', 'staging', 'skipped')] },
    ],
  },
];

// ---------------------------------------------------------------------------------------------
// Terminals
// ---------------------------------------------------------------------------------------------

export const terminalsByWorktree: Record<string, TerminalSession[]> = {
  'wt-checkout': [
    {
      id: 'term-1',
      title: 'pnpm test',
      cwd: '~/code/acme/web',
      running: false,
      lines: [
        { kind: 'prompt', text: 'pnpm test checkout' },
        { kind: 'output', text: '' },
        { kind: 'output', text: ' RUN  v5.1.2 ~/code/acme/web' },
        { kind: 'output', text: '' },
        { kind: 'success', text: ' ✓ tests/checkout/validators.test.ts (16 tests) 33ms' },
        { kind: 'success', text: ' ✓ tests/checkout/address.test.ts (8 tests) 22ms' },
        { kind: 'success', text: ' ✓ tests/checkout/totals.test.ts (11 tests) 14ms' },
        { kind: 'error', text: ' ✗ tests/checkout/AddressForm.test.tsx > shows a CA placeholder' },
        { kind: 'error', text: "   AssertionError: expected '94107' to be 'K1A 0B1'" },
        { kind: 'output', text: '' },
        { kind: 'output', text: ' Test Files  1 failed | 3 passed (4)' },
        { kind: 'output', text: '      Tests  1 failed | 35 passed (36)' },
        { kind: 'output', text: '   Duration  1.82s' },
        { kind: 'prompt', text: 'pnpm test checkout --watch' },
        { kind: 'output', text: ' WATCH  Waiting for file changes…' },
      ],
    },
    {
      id: 'term-2',
      title: 'git',
      cwd: '~/code/acme/web',
      running: false,
      lines: [
        { kind: 'prompt', text: 'git status' },
        { kind: 'output', text: 'On branch feature/checkout-flow-v2' },
        {
          kind: 'output',
          text: "Your branch is ahead of 'origin/feature/checkout-flow-v2' by 2 commits.",
        },
        { kind: 'output', text: '' },
        { kind: 'output', text: 'Changes to be committed:' },
        { kind: 'success', text: '        modified:   src/checkout/validators.ts' },
        { kind: 'success', text: '        new file:   tests/checkout/address.e2e.ts' },
        { kind: 'output', text: '' },
        { kind: 'output', text: 'Changes not staged for commit:' },
        { kind: 'error', text: '        modified:   src/checkout/AddressForm.tsx' },
        { kind: 'error', text: '        modified:   src/i18n/en/checkout.json' },
        { kind: 'output', text: '' },
        { kind: 'output', text: 'Untracked files:' },
        { kind: 'error', text: '        src/checkout/__fixtures__/' },
        { kind: 'prompt', text: '' },
      ],
    },
    {
      id: 'term-3',
      title: 'dev server',
      cwd: '~/code/acme/web',
      running: true,
      lines: [
        { kind: 'prompt', text: 'pnpm dev' },
        { kind: 'output', text: '  VITE v8.4.2  ready in 412 ms' },
        { kind: 'output', text: '' },
        { kind: 'success', text: '  ➜  Local:   http://localhost:3000/' },
        { kind: 'output', text: '  ➜  Network: use --host to expose' },
        { kind: 'output', text: '10:42:18 [vite] hmr update /src/checkout/AddressForm.tsx' },
        { kind: 'output', text: '10:42:31 [vite] hmr update /src/checkout/validators.ts' },
      ],
    },
  ],
  'wt-checks': [
    {
      id: 'term-4',
      title: 'zsh',
      cwd: '~/code/acme/web-checks',
      running: false,
      lines: [
        { kind: 'prompt', text: 'git status' },
        { kind: 'output', text: 'On branch fix/checks-detail-link' },
        { kind: 'output', text: 'nothing to commit, working tree clean' },
        { kind: 'prompt', text: '' },
      ],
    },
  ],
  'wt-eu-promo': [
    {
      id: 'term-5',
      title: 'pnpm test',
      cwd: '~/code/acme/internal',
      running: true,
      lines: [
        { kind: 'prompt', text: 'pnpm test promo-eu' },
        { kind: 'output', text: ' RUN  v5.1.2 ~/code/acme/internal' },
        { kind: 'success', text: ' ✓ tests/tax/rules.test.ts (9 tests) 11ms' },
        { kind: 'error', text: ' ✗ tests/promo/eu.test.ts > charges VAT on the discounted price' },
        { kind: 'error', text: "   AssertionError: expected '79.99 EUR' to be '80.00 EUR'" },
        { kind: 'output', text: ' WATCH  Waiting for file changes…' },
      ],
    },
  ],
  'wt-handoff': [
    {
      id: 'term-6',
      title: 'zsh',
      cwd: '~/code/acme/internal-handoff',
      running: false,
      lines: [
        { kind: 'prompt', text: 'pnpm typecheck' },
        { kind: 'success', text: 'Done in 9.4s' },
        { kind: 'prompt', text: '' },
      ],
    },
  ],
};
