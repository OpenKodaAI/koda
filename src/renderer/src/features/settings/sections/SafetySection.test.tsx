import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { KodaError } from '@koda/contracts/errors';
import type { DecisionAuditRow } from '@koda/contracts/entities/guardrails';
import { TooltipProvider, useToasts } from '@/design-system/primitives';
import { fixtureId, wrapClient } from '@/services/data/test-harness';
import { setupSection, unfold } from './settings-test';
import { SafetySection } from './SafetySection';

type Setup = Parameters<typeof setupSection>[0];
type Harness = Awaited<ReturnType<typeof setupSection>>;

async function open(
  options: Setup = {},
  prepare?: (h: Harness) => void,
  locale?: 'pt-BR',
  at = '/settings/safety',
) {
  const h = await setupSection(options, locale);
  prepare?.(h);
  h.show(
    <MemoryRouter initialEntries={[at]}>
      <TooltipProvider>
        <SafetySection />
      </TooltipProvider>
    </MemoryRouter>,
  );
  return { ...h, user: userEvent.setup() };
}
const inputs = (h: Harness, path: string) => h.callsTo(path).map((call) => call.input);

describe('Settings → Permissions & safety: rules (L09 §5.7)', () => {
  it('confirms a rule from another device, and only then it works', async () => {
    const h = await open();
    const confirm = await screen.findByRole('button', { name: 'Confirm rule: Run npm run build' });
    const row = confirm.closest('[data-rule]');
    expect(row).toHaveTextContent('It allows nothing until you confirm it here.');
    expect(within(row as HTMLElement).queryByRole('switch')).toBeNull();
    await h.user.click(confirm);
    expect(
      await screen.findByRole('switch', { name: 'Use rule: Run npm run build' }),
    ).toBeChecked();
    expect(inputs(h, 'guardrails.confirmRule')).toMatchObject([{ accept: true }]);
  });

  it('discards a rule from another device', async () => {
    const h = await open();
    await h.user.click(
      await screen.findByRole('button', { name: 'Discard rule: Run npm run build' }),
    );
    await waitFor(() => expect(screen.queryByText('Run npm run build')).toBeNull());
    expect(inputs(h, 'guardrails.confirmRule')).toMatchObject([{ accept: false }]);
  });

  it('says what a rule covers, turns it off and deletes it after asking', async () => {
    const h = await open();
    const toggle = await screen.findByRole('switch', { name: 'Use rule: Run npm test' });
    expect(toggle.closest('[data-rule]')).toHaveTextContent(
      'Allow without asking · All agents · any further arguments · also when unattended · used 12 times',
    );
    await h.user.click(toggle);
    await waitFor(() => expect(toggle).not.toBeChecked());
    await h.user.click(screen.getByRole('button', { name: 'Actions of rule: Run npm test' }));
    await h.user.click(await screen.findByRole('menuitem', { name: 'Delete' }));
    const ask = await screen.findByRole('dialog', { name: 'Delete this rule?' });
    await h.user.click(within(ask).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(screen.queryByText('Run npm test')).toBeNull());
  }, 60_000);

  it('adds a rule, and a refusal keeps the draft', async () => {
    const h = await open({ params: 'live=off&seed=empty' });
    expect(await screen.findByText(/^No rules yet/)).toBeInTheDocument();
    await h.user.click(screen.getByRole('button', { name: 'Add rule' }));
    const dialog = await screen.findByRole('dialog', { name: 'New rule' });
    await h.user.click(within(dialog).getByRole('radio', { name: 'Allow without asking' }));
    const command = within(dialog).getByRole('textbox', { name: 'Command' });
    await h.user.type(command, 'bash -c "echo hi"');
    await h.user.click(within(dialog).getByRole('checkbox', { name: 'Any further arguments' }));
    await h.user.click(within(dialog).getByRole('button', { name: 'Add rule' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('allow too much');
    expect(command).toHaveValue('bash -c "echo hi"');
    await h.user.clear(command);
    await h.user.type(command, 'git status');
    await h.user.click(within(dialog).getByRole('button', { name: 'Add rule' }));
    expect(await screen.findByText('Run git status')).toBeInTheDocument();
  }, 60_000);

  it('names the access of a file rule in Portuguese', async () => {
    await open(
      { params: 'live=off&seed=empty' },
      ({ core }) => {
        const { rules } = core.state.policy;
        rules.set('rul_x', {
          id: 'rul_00000000000000000000000009',
          agentId: null,
          automationId: null,
          effect: 'ask',
          matcher: { kind: 'literal_path', path: '/a/b', scope: 'file', access: 'write' },
          toolName: null,
          appliesUnattended: false,
          status: 'active',
          source: 'settings',
          enabled: true,
          matchCount: 0,
          lastMatchedAt: null,
          createdAt: '2026-01-01T00:00:00.000Z',
          preview: {
            key: 'guardrails.rule.preview.file',
            params: { path: '/a/b', access: 'write' },
          },
        });
      },
      'pt-BR',
    );
    expect(await screen.findByText('Gravar o arquivo /a/b')).toBeInTheDocument();
  });

  it('a list that fails says so and offers another try', async () => {
    await open({
      client: (core) =>
        wrapClient(core.client, (path, call) =>
          path === 'guardrails.rules' ? () => Promise.reject(new KodaError('core.internal')) : call,
        ),
    });
    expect(await screen.findByRole('alert', {}, { timeout: 5_000 })).toHaveTextContent(
      'Couldn’t load this setting.',
    );
  });
});

it('R5448: a rule that another window made stricter stays so after a save here', async () => {
  const h = await open();
  await h.user.click(await screen.findByRole('button', { name: 'Actions of rule: Run npm test' }));
  await h.user.click(await screen.findByRole('menuitem', { name: 'Edit' }));
  const dialog = within(await screen.findByRole('dialog'));
  const command = dialog.getByRole('textbox');
  await h.user.clear(command);
  await h.user.type(command, 'npm run lint');
  const rule = (await h.core.client.guardrails.rules({})).items.find(
    ({ matcher }) => matcher.kind === 'command' && matcher.args[0] === 'test',
  );
  if (!rule) throw new Error('Missing fixture');
  await h.core.client.guardrails.updateRule({
    ruleId: rule.id,
    rule: { effect: 'ask', appliesUnattended: false },
    idempotencyKey: crypto.randomUUID(),
  });
  await h.user.click(dialog.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  const saved = (await h.core.client.guardrails.rules({})).items.find(({ id }) => id === rule.id);
  expect(saved).toMatchObject({
    effect: 'ask',
    appliesUnattended: false,
    matcher: { args: ['run', 'lint'] },
  });
}, 60_000);

describe('Settings → Permissions & safety: hosts and budgets', () => {
  it('L09 §5.11: shows each host with its class, adds one and removes it', async () => {
    const h = await open();
    await unfold('Hosts that commands may reach');
    const list = await screen.findByRole('group', { name: 'Hosts that commands may reach' });
    // R5817: one list of chips for each class.
    const down = within(list).getByRole('list', { name: 'Download only' });
    const both = within(list).getByRole('list', { name: 'Can receive data' });
    expect(within(down).getByText('pypi.org')).toBeVisible();
    expect(within(both).getByText('github.com')).toBeVisible();
    expect(within(down).queryByText('github.com')).toBeNull();
    await h.user.click(screen.getByRole('button', { name: 'Add host' }));
    const dialog = await screen.findByRole('dialog', { name: 'New host' });
    const host = within(dialog).getByRole('textbox', { name: 'Host' });
    await h.user.type(host, '*.example.com');
    await h.user.click(within(dialog).getByRole('button', { name: 'Add host' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('not a valid host name');
    await h.user.clear(host);
    await h.user.type(host, 'npm.example.com');
    await h.user.click(within(dialog).getByRole('button', { name: 'Add host' }));
    await within(list).findByText('npm.example.com');
    await h.user.click(await screen.findByRole('button', { name: 'Remove npm.example.com' }));
    await waitFor(() => expect(within(list).queryByText('npm.example.com')).toBeNull());
  }, 60_000);

  it('L09 §5.13: the way to the monthly budget is in sight, not inside an explanation', async () => {
    await open();
    const link = await screen.findByRole('link', { name: 'Monthly budget' });
    expect(link).toHaveAttribute('href', '/reports');
    expect(link.closest('.sr-only')).toBeNull();
  });

  it('L09 §5.13: changes the budget of a run and gives an agent its own', async () => {
    const h = await open();
    await h.user.click(await screen.findByRole('button', { name: 'Change Budget of a run' }));
    const dialog = await screen.findByRole('dialog', { name: 'Budget of a run' });
    const amount = within(dialog).getByRole('textbox', { name: 'Limit' });
    expect(amount).toHaveValue('5');
    await h.user.clear(amount);
    await h.user.type(amount, '1001');
    expect(within(dialog).getByRole('alert')).toHaveTextContent('from $0.01 to $1,000.00');
    expect(within(dialog).getByRole('button', { name: 'Save' })).toBeDisabled();
    await h.user.clear(amount);
    await h.user.type(amount, '7.5');
    await h.user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/up to \$7\.50/)).toBeInTheDocument();
    expect(inputs(h, 'guardrails.setBudget')).toMatchObject([
      { scope: 'run', limitMicroUsd: 7_500_000 },
    ]);
    // R5448: what the person left alone is not sent, so another window keeps its change.
    expect(inputs(h, 'guardrails.setBudget')[0]).not.toHaveProperty('basis');
    expect(inputs(h, 'guardrails.setBudget')[0]).not.toHaveProperty('limitTokens');
    expect(h.core.state.policy.budgets).toContainEqual(
      expect.objectContaining({ limitTokens: 2_000_000, basis: 'equivalent' }),
    );
    expect(h.core.state.policy.budgets).toHaveLength(2);

    await h.user.click(await screen.findByRole('button', { name: 'Add a budget for one agent' }));
    const own = await screen.findByRole('dialog', { name: 'Budget for one agent' });
    await h.user.click(within(own).getByRole('button', { name: 'Save' }));
    const list = await screen.findByRole('list', { name: 'Budgets for one agent' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(1);
    await h.user.click(within(list).getByRole('button', { name: /^Actions of/ }));
    await h.user.click(await screen.findByRole('menuitem', { name: 'Remove' }));
    await waitFor(() =>
      expect(screen.queryByRole('list', { name: 'Budgets for one agent' })).toBeNull(),
    );
  }, 60_000);
});

describe('Settings → Permissions & safety: limits, sandbox and the rest', () => {
  it('L09 §2.5: a limit saves on Enter, refuses what is out of range, and Escape undoes', async () => {
    const h = await open();
    await unfold('How long approvals stay open');
    const field = await screen.findByRole('textbox', { name: 'While you are here' });
    await h.user.clear(field);
    await h.user.type(field, '10{Enter}');
    expect(screen.getByRole('alert')).toHaveTextContent('from 60 to 10,080');
    expect(h.callsTo('guardrails.setLimits')).toHaveLength(0);
    await h.user.keyboard('{Escape}');
    expect(field).toHaveValue('1440');
    await h.user.clear(field);
    await h.user.type(field, '120{Enter}');
    await waitFor(() => expect(h.core.state.policy.limits.attendedMinutes).toBe(120));
    expect(inputs(h, 'guardrails.setLimits')).toMatchObject([{ attendedMinutes: 120 }]);
  });

  it('a refused limit stays in the field', async () => {
    const h = await open({}, ({ core }) => void (core.state.vault.state = 'unavailable'));
    await unfold('Run limits');
    const field = await screen.findByRole('textbox', { name: 'Same action in a row' });
    await h.user.clear(field);
    await h.user.type(field, '9{Enter}');
    await waitFor(() => expect(field).toHaveAttribute('aria-invalid', 'true'));
    expect(field).toHaveValue('9');
    expect(h.core.state.policy.limits.identicalCalls).toBe(3);
  });

  it('L09 §5.10: states the risk before commands may run without a sandbox', async () => {
    const h = await open();
    await unfold('Sandbox');
    const toggle = await screen.findByRole('switch', { name: 'Run commands without a sandbox' });
    await h.user.click(toggle);
    const risk = await screen.findByRole('dialog', { name: /without a sandbox\?$/ });
    expect(risk).toHaveTextContent('runs with your full rights');
    await h.user.click(within(risk).getByRole('button', { name: 'Cancel' }));
    expect(h.callsTo('guardrails.setAllowUnsandboxed')).toHaveLength(0);
    await h.user.click(toggle);
    await h.user.click(await screen.findByRole('button', { name: 'I understand, allow it' }));
    await waitFor(() => expect(toggle).toBeChecked());
    await h.user.click(toggle);
    await waitFor(() => expect(toggle).not.toBeChecked());
    expect(inputs(h, 'guardrails.setAllowUnsandboxed')).toMatchObject([
      { value: true, acknowledge: true },
      { value: false },
    ]);
  }, 60_000);

  it.each([
    ['guardrails.sandbox.ubuntu_userns', /^Ubuntu restricts the user namespaces/, 1],
    ['guardrails.sandbox.reason.bwrap_missing', /^The sandbox needs bubblewrap/, 0],
  ])('L29 §5.1: %s shows the page that says how to allow it', async (reasonKey, words, links) => {
    await open({
      client: (core) =>
        wrapClient(core.client, (path, call) =>
          path === 'guardrails.state'
            ? async (input, options) => {
                const state = (await call(input, options)) as { sandbox: object[] };
                const row = { ...state.sandbox[0], status: 'unavailable', reasonKey };
                return { ...state, sandbox: [row] };
              }
            : call,
        ),
    });
    await screen.findByText(words);
    const found = screen.queryAllByRole('link', { name: 'Show the ways to allow it' });
    expect(found.map((link) => link.getAttribute('href'))).toEqual(
      links ? [expect.stringMatching(/^https:\/\/github\.com\/.+\/docs\/linux-sandbox\.md$/)] : [],
    );
  });

  it('adds and removes a protected path, and wants a full path for the sandbox', async () => {
    const h = await open();
    await unfold('Sandbox');
    const paths = await screen.findByRole('textbox', { name: 'Add to More protected paths' });
    await h.user.type(paths, '~/private/**{Enter}');
    expect(await screen.findByText('~/private/**')).toBeInTheDocument();
    await h.user.click(screen.getByRole('button', { name: 'Remove ~/private/**' }));
    await waitFor(() => expect(screen.queryByText('~/private/**')).toBeNull());
    const read = screen.getByRole('textbox', { name: 'Add to More folders commands may read' });
    await h.user.type(read, 'share{Enter}');
    expect(screen.getByRole('alert')).toHaveTextContent('Enter a full path');
    expect(read).toHaveValue('share');
  });

  it('L09 §5.19: lists what was changed outside Koda until it is reviewed', async () => {
    const reset = { table: 'guardrail_rules', id: 'rul_1', cause: 'inserted' };
    let reviewed = false;
    const h = await open({
      client: (core) =>
        wrapClient(core.client, (path, call) => async (input, options) => {
          const answer = await call(input, options);
          if (path !== 'guardrails.state') return answer;
          const resets = reviewed ? [] : [reset];
          const anchorUnconfirmed = [{ table: 'budgets', id: 'bud_1' }];
          return {
            ...(answer as object),
            integrity: { reviewPending: !reviewed, resets, anchorUnconfirmed },
          };
        }),
    });
    const row = (await screen.findByText('rul_1')).closest('li');
    expect(row).toHaveTextContent('Rule rul_1 · added');
    expect(screen.getByText(/Until you review them/)).toBeInTheDocument();
    expect(screen.getByText('bud_1').closest('li')).toHaveTextContent('Budget bud_1');
    reviewed = true;
    await h.user.click(screen.getByRole('button', { name: 'I have reviewed these' }));
    expect(await screen.findByText('Nothing changed outside Koda.')).toBeInTheDocument();
    expect(inputs(h, 'guardrails.reviewIntegrity')).toMatchObject([{ reviewed: true }]);
    await h.user.click(screen.getByRole('button', { name: 'Confirm these settings' }));
    expect(inputs(h, 'guardrails.reviewIntegrity')).toMatchObject([
      { reviewed: true },
      { confirmAnchor: true },
    ]);
  });

  it('L25 §5.2: the inbox item about a change opens at the review', async () => {
    const scroll = vi.spyOn(Element.prototype, 'scrollIntoView');
    await open({}, undefined, undefined, '/settings/safety?show=integrity');
    const text = await screen.findByText('Nothing changed outside Koda.');
    await waitFor(() => expect(scroll).toHaveBeenCalled());
    expect(scroll.mock.contexts[0]).toContainElement(text);
    scroll.mockRestore();
  });

  it('L09 §5.16: stops all agents, and releases only after asking', async () => {
    const h = await open();
    await h.user.click(await screen.findByRole('button', { name: 'Stop all' }));
    await h.user.click(await screen.findByRole('button', { name: 'Release' }));
    const ask = await screen.findByRole('dialog', { name: 'Release the kill switch?' });
    expect(ask).toHaveTextContent('Nothing resumes by itself.');
    await h.user.click(within(ask).getByRole('button', { name: 'Release' }));
    expect(await screen.findByRole('button', { name: 'Stop all' })).toBeInTheDocument();
  });

  it('R5430: releases a host that has its own switch on, while the one here is off', async () => {
    const h = await open();
    const { hosts } = h.core.state;
    const mini = hosts.get(fixtureId('hst', 'mac-mini'));
    mini.killSwitchOn = true;
    hosts.changed(mini.id);
    expect(await screen.findByText(/^Nothing runs on mac-mini/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Stop all' })).toBeInTheDocument();
    await h.user.click(screen.getByRole('button', { name: 'Release hosts' }));
    const ask = await screen.findByRole('dialog', { name: 'Release the kill switch?' });
    await h.user.click(within(ask).getByRole('button', { name: 'Release' }));
    await waitFor(() => expect(screen.queryByText(/^Nothing runs on mac-mini/)).toBeNull());
    expect(mini.killSwitchOn).toBeUndefined();
  });

  it('L09 §5.17: shows the decision log and keeps it as long as asked', async () => {
    const h = await open();
    await h.user.click(await screen.findByRole('button', { name: 'Open' }));
    const log = await screen.findByRole('dialog', { name: 'Decision log' });
    expect(await within(log).findByText('No decisions yet.')).toBeInTheDocument();
    await h.user.keyboard('{Escape}');
    const days = screen.getByRole('textbox', { name: 'Keep decisions for' });
    await h.user.clear(days);
    await h.user.type(days, '30{Enter}');
    await waitFor(() =>
      expect(inputs(h, 'settings.set')).toMatchObject([
        { key: 'guardrails.auditRetentionDays', value: 30 },
      ]),
    );
  });

  it('L09 §9 (R5411): saves the whole decision log as a table', async () => {
    const saved: Blob[] = [];
    vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => {
      saved.push(blob as Blob);
      return 'blob:koda';
    });
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockReturnValue();
    const h = await open();
    const row = {
      ...{ at: '2026-12-30T10:00:00.000Z', stepId: null, ruleId: null, approvalId: null },
      ...{ runId: fixtureId('run', 'one'), agentId: fixtureId('agt', 'nova'), principal: 'user' },
      ...{ classes: ['write', 'network'], effectiveMode: 'auto-edit', taintState: 'clean' },
      ...{ unattended: true, decision: 'deny', reasonCodes: ['mode'], toolName: '=run' },
    } as const;
    // More than one page of them.
    const rows = Array.from({ length: 130 }, (_, n) => ({ ...row, id: 130 - n }));
    h.core.state.policy.audit.push(...(rows as unknown as DecisionAuditRow[]));
    await h.user.click(await screen.findByRole('button', { name: 'Open' }));
    const log = await screen.findByRole('dialog', { name: 'Decision log' });
    await h.user.click(await within(log).findByRole('button', { name: 'Export as CSV' }));
    await waitFor(() =>
      expect(useToasts.getState().toasts.at(-1)).toMatchObject({
        ...{ title: 'Exported koda-decisions.csv', description: '130 rows' },
      }),
    );
    expect(click).toHaveBeenCalledOnce();
    const lines = (await saved[0]!.text()).trimEnd().split('\r\n');
    expect(lines).toHaveLength(131);
    expect(lines[0]).toBe(
      'id,time,decision,reasons,tool,classes,mode,taint,unattended,principal,agent_id,run_id,step_id,rule_id,approval_id',
    );
    expect(lines[130]).toBe(
      `1,2026-12-30T10:00:00.000Z,deny,mode,'=run,write network,auto-edit,clean,true,user,${row.agentId},${row.runId},,,`,
    );
  });
});
