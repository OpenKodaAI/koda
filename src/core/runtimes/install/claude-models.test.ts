import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it, onTestFinished, vi } from 'vitest';
import { migratedTestDb } from '../../db/testing';
import { tempDir } from '../../kernel/testing';
import { probeSpawner } from './fixture';
import { ProbeProcesses } from './process';
import { probe } from './probe';

const ALL = ['low', 'medium', 'high', 'xhigh', 'max'];

/** A program that answers `auth status`, and `initialize` with `reply` (L05 §5.6). */
function claude(reply: string) {
  const dir = tempDir();
  const t = migratedTestDb();
  const p = new ProbeProcesses(t.clock, probeSpawner(t), randomUUID);
  const script = join(dir.path, 'claude.cjs');
  const calls = join(dir.path, 'calls.jsonl');
  writeFileSync(
    script,
    `
const fs = require('node:fs');
const args = process.argv.slice(2);
const note = (value) => fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify(value) + '\\n');
if (args.join(' ') === 'auth status') {
  console.log(JSON.stringify({ loggedIn: true, email: 'a@example.test', subscriptionType: 'max' }));
  process.exit(0);
}
note({ args });
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const sent = JSON.parse(line);
  note({ sent });
  const answer = (response) => console.log(JSON.stringify({ type: 'control_response', response }));
  ${reply}
});
`,
  );
  onTestFinished(() => {
    p.close();
    t.close();
    dir.cleanup();
  });
  return {
    clock: t.clock,
    calls,
    run: () =>
      probe(p, 'claude-cli', {
        argv: [process.execPath, script],
        cwd: dir.path,
        env: { HOME: dir.path },
      }),
  };
}

const success = (models: unknown) => `
  console.log(JSON.stringify({ type: 'system', subtype: 'ui_invalidate' }));
  answer({ subtype: 'success', request_id: sent.request_id, response: { commands: [], models: ${JSON.stringify(models)} } });`;

it('L05 AC 14 takes the models of Claude Code and the levels of each from its own list', async () => {
  const { run, calls } = claude(
    success([
      {
        value: 'default',
        displayName: 'Default',
        supportsEffort: true,
        supportedEffortLevels: ALL,
      },
      { value: 'opus', resolvedModel: 'x', supportsEffort: true, supportedEffortLevels: ALL },
      {
        value: 'claude-opus-4-6',
        supportsEffort: true,
        supportedEffortLevels: ['low', 'medium', 'high', 'max', 'later'],
      },
      { value: 'claude-haiku-4-5' },
      { value: 'opus[1m]', supportsEffort: true, supportedEffortLevels: ALL },
    ]),
  );
  expect(await run()).toEqual({
    signedIn: true,
    account: 'a@example.test',
    plan: 'max',
    models: 3,
    listing: [
      { slug: 'opus', efforts: ALL, defaultEffort: null },
      {
        slug: 'claude-opus-4-6',
        efforts: ['low', 'medium', 'high', 'max'],
        defaultEffort: null,
      },
      { slug: 'claude-haiku-4-5', efforts: [], defaultEffort: null },
    ],
  });
  const noted = readFileSync(calls, 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as { args?: string[]; sent?: unknown });
  // No message is sent, so nothing is inferred, and nothing of the user's is loaded.
  expect(noted.flatMap((n) => (n.sent ? [n.sent] : []))).toEqual([
    { type: 'control_request', request_id: 'koda', request: { subtype: 'initialize' } },
  ]);
  const args = noted.find((n) => n.args)?.args ?? [];
  for (const flag of ['--safe-mode', '--strict-mcp-config', '--no-session-persistence'])
    expect(args).toContain(flag);
});

it.each([
  ['exits', 'process.exit(1);'],
  [
    'answers with an error',
    "answer({ subtype: 'error', request_id: sent.request_id, error: 'no' });",
  ],
  ['lists nothing', success([])],
  ['answers in another shape', "answer({ subtype: 'success', request_id: 'koda', response: 4 });"],
])(
  'L05 §5.6 a Claude Code that %s keeps the login and its known names, with the levels unknown',
  async (_name, reply) => {
    const result = await claude(reply).run();
    expect(result).toMatchObject({ signedIn: true, account: 'a@example.test' });
    expect(result.listing).toEqual(
      ['opus', 'sonnet', 'haiku'].map((slug) => ({ slug, efforts: null, defaultEffort: null })),
    );
  },
);

it('L05 §5.6 a version that states no levels at all leaves them unknown', async () => {
  const { run } = claude(success([{ value: 'opus', displayName: 'Opus' }]));
  expect((await run()).listing).toEqual([{ slug: 'opus', efforts: null, defaultEffort: null }]);
});

it('L05 §5.6 a Claude Code that never answers holds the sign-in for 15 seconds, and no more', async () => {
  const { run, clock, calls } = claude('');
  const result = run();
  await vi.waitFor(() => expect(readFileSync(calls, 'utf8')).toContain('"sent"'), 20_000);
  clock.advance(15_000);
  expect(await result).toMatchObject({
    signedIn: true,
    listing: ['opus', 'sonnet', 'haiku'].map((slug) => ({ slug, efforts: null })),
  });
});
