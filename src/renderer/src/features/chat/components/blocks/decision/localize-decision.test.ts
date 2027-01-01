import type { MessageBlock } from '@/domain';
import { localizeDecision } from './localize-decision';

type Decision = Extract<MessageBlock, { type: 'decision' }>;

const t = (key: string, params?: Record<string, unknown>) =>
  key === 'pending.approval.tool' ? `Allow ${String(params?.['tool'])}?` : `T(${key})`;
const translate = (ref: { key: string }) => `M(${ref.key})`;

const projected: Decision = {
  type: 'decision',
  id: 'apr_1',
  title: 'pending.approval.tool',
  details: [
    { label: 'guardrails.detail.tool', value: 'write_file' },
    { label: 'guardrails.detail.target', value: 'notes.md' },
  ],
  options: [
    { id: 'allow-once', label: 'pending.option.allow-once', recommended: true },
    { id: 'deny', label: 'pending.option.deny', tone: 'danger' },
  ],
  resolvedOptionId: 'allow-once',
};

describe('localizeDecision (a decision block the Core projected carries message keys)', () => {
  it('translates the title with the tool of its detail rows, the options and the detail labels', () => {
    const block = localizeDecision(projected, t, translate);
    expect(block.title).toBe('Allow write_file?');
    expect(block.options.map((o) => o.label)).toEqual([
      'T(pending.option.allow-once)',
      'T(pending.option.deny)',
    ]);
    expect(block.details?.map((d) => d.label)).toEqual([
      'M(guardrails.detail.tool)',
      'M(guardrails.detail.target)',
    ]);
    expect(block.resolvedOptionId).toBe('allow-once');
  });

  it('leaves an agent decision and an already translated block alone', () => {
    const agent: Decision = { ...projected, id: 'dec_1', title: 'Ship?' };
    expect(localizeDecision(agent, t, translate)).toBe(agent);
    const done: Decision = {
      ...projected,
      title: 'Allow x?',
      options: [{ id: 'a', label: 'Yes' }],
    };
    expect(localizeDecision(done, t, translate).title).toBe('Allow x?');
    expect(localizeDecision(done, t, translate).options[0]?.label).toBe('Yes');
  });

  it('names an approval that expired or was cancelled', () => {
    const block = localizeDecision({ ...projected, resolvedOptionId: 'expired' }, t, translate);
    expect(block.options.some((o) => o.id === 'expired')).toBe(true);
  });

  it('names the real reason an approval closed without an answer (superseded, run stopped, …)', () => {
    for (const reason of ['superseded', 'run_stopped', 'kill_switch', 'core_restart']) {
      const block = localizeDecision({ ...projected, resolvedOptionId: reason }, t, translate);
      expect(block.options.find((o) => o.id === reason)?.label).toBe(
        `T(pending.resolution.${reason})`,
      );
    }
  });

  it('L23 §5.5, §5.11: a fill and the start of a session of the screen have a title of their own', () => {
    const fill = { label: 'computer.fill.site', value: 'https://example.com' };
    const start = { label: 'computer.desktop.start_warning_host', value: 'true' };
    const of = (row: typeof fill) =>
      localizeDecision({ ...projected, details: [row] }, t, translate);
    expect(of(fill)).toMatchObject({
      title: 'T(pending.approval.fill)',
      details: [{ label: 'M(computer.fill.site)', value: 'https://example.com' }],
    });
    expect(of(start)).toMatchObject({
      title: 'T(pending.approval.screen)',
      details: [{ label: 'M(computer.desktop.start_warning_host)', value: '' }],
    });
  });
});

it('L15 AC 38: translates a URL decision without touching its origin', () => {
  const block = {
    ...projected,
    id: 'eli_1',
    description: 'https://site.test',
    title: 'mcp.elicitation.title',
    options: [{ id: 'accept', label: 'mcp.elicitation.open' }],
  };
  expect(localizeDecision(block, t, translate)).toMatchObject({
    title: 'M(mcp.elicitation.title)',
    description: block.description,
    options: [{ label: 'M(mcp.elicitation.open)' }],
  });
});
