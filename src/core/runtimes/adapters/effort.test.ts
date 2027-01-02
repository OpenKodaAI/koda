import { expect, it, onTestFinished } from 'vitest';
import type { EffortLevel } from '@koda/contracts/entities/model';
import { fixture } from './fixture';
import { createExternalRuntimes } from './index';

function started(effort: EffortLevel | null, isSupported = true) {
  const f = fixture();
  f.start.model = { slug: 'x', effort };
  f.launch.effort = isSupported;
  const registry = createExternalRuntimes(f.deps);
  onTestFinished(() => registry.close());
  return { ...f, registry };
}

it.each(['low', 'max', 'ultra', null] as const)(
  'L04 AC 9 L05 §5.6 a turn of Codex names the level %s as its own list does',
  async (effort) => {
    const { registry, start, turn, peers } = started(effort);
    const runtime = registry.get('codex');
    await runtime.send(await runtime.start(start), turn);
    const sent = peers[0].out.find((m) => (m as { method?: string }).method === 'turn/start');
    const { params } = sent as { params: Record<string, unknown> };
    expect(params.effort).toBe(effort ?? undefined);
    expect('effort' in params).toBe(effort !== null);
  },
);

it.each([
  ['xhigh', true, 'xhigh'],
  ['max', true, 'max'],
  // A version without the flag, and a model without levels, start as they always did.
  ['max', false, undefined],
  [null, true, undefined],
] as const)(
  'L04 AC 9 L05 §5.6 Claude Code gets %s with --effort (known flag: %s)',
  async (effort, isSupported, expected) => {
    const { registry, start, spawn, launch } = started(effort, isSupported);
    launch.mediation = 'http-hook';
    start.installation = 'claude-cli';
    await registry.get('claude-cli').start(start);
    const argv = spawn.mock.calls[0]?.[0] ?? [];
    const at = argv.indexOf('--effort');
    expect(at < 0 ? undefined : argv[at + 1]).toBe(expected);
  },
);
