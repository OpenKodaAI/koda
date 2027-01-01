import { all, fixture } from './fixture';
import { codexPeer } from '../../../../test/fixtures/m6-codex-peer';
import { copilotPeer } from '../../../../test/fixtures/m6-copilot-peer';
import { afterEach, expect, it } from 'vitest';
import { join } from 'node:path';
import { writeFileSync, existsSync } from 'node:fs';
import { migratedTestDb } from '../../db/testing';
import { createProcesses } from '../../processes';
import { realClock } from '../../kernel';
import { createLocalWorkspace, rootsGuard } from '../../workspace';
import { createExternalRuntimes } from './index';

function supervised(script: string) {
  const t = migratedTestDb();
  afterEach(() => t.close());
  const f = fixture();
  const root = f.start.cwd;
  const file = join(root, 'peer.cjs');
  writeFileSync(file, script);
  const { spawner } = createProcesses({
    ...t,
    clock: realClock,
    bootId: 'fixture',
    envPolicy: { isAllowedName: (name) => ['HOME', 'COPILOT_CONNECTION_TOKEN'].includes(name) },
  });
  f.start.workspace = createLocalWorkspace({
    clock: realClock,
    guard: rootsGuard({ writeRoots: [root], readRoots: [], denylist: [] }),
    token: () => t.ids.ulid(),
    trashDir: join(root, 'trash'),
    sandbox: 'active',
    spawner: {
      async spawn({ stdin, ...request }) {
        const child = await spawner.spawn({
          ...request,
          stdin: stdin === 'null' ? 'ignore' : 'pipe',
        });
        if (!child.stdout) throw new Error('Missing pipe');
        return {
          ...child,
          pgid: child.pid,
          output: child.stdout,
          write(data) {
            child.stdin?.write(data);
          },
          endInput() {
            child.stdin?.end();
          },
        };
      },
    },
  });
  f.launch.argv = [process.execPath, file];
  f.launch.env = { HOME: root };
  f.deps.clock = realClock;
  const registry = createExternalRuntimes(f.deps);
  return { ...f, registry };
}

it('L05 AC 6, 18, 25, 33 — a supervised child gets a private cwd, stdin and independent diagnostics', async () => {
  const { start, registry, launch } = supervised(`
 if (!process.argv.includes('--no-session-persistence') || process.cwd()===process.env.HOME)process.exit(1);
 process.stderr.write("invalid diagnostic bytes");
 process.stdin.on('data',data=>{
 const frame={type:'result',result:data.toString(),usage:{input_tokens:3}};
 process.stdout.write(JSON.stringify(frame)+'\\n');
 });
 `);
  start.installation = 'claude-cli';
  launch.mediation = 'none';
  try {
    const result = await registry.get('claude-cli').oneShot({
      credentialId: 'credential',
      system: 'title',
      model: start.model,
      prompt: 'short',
      maxOutputTokens: 5,
      signal: start.signal,
    });
    expect(result).toEqual({ text: 'short', usage: { inputTokens: 3 } });
  } finally {
    await registry.close();
  }
});

it.each([false, true])(
  'L05 AC 2, 19, 20, 33 — supervised SDK over authenticated loopback, one-shot %s',
  async (shot) => {
    const { start, turn, registry, launch } = supervised(copilotPeer('adapter'));
    launch.helper = { command: 'koda-hook', args: ['--socket', 'bridge.sock'] };
    start.installation = 'copilot';
    const rt = registry.get('copilot');
    try {
      if (shot) {
        const result = await rt.oneShot({
          credentialId: 'credential',
          system: 'title',
          model: start.model,
          prompt: 'short',
          maxOutputTokens: 5,
          signal: start.signal,
        });
        expect(result.text).toBe('hello');
        expect(existsSync(join(start.cwd, 'removed'))).toBe(true);
        return;
      }
      const h = await rt.start(start);
      await rt.send(h, turn);
      expect(await all(rt.events(h))).toMatchObject([
        { type: 'turn.started' },
        { type: 'text.delta', text: 'hello' },
        { type: 'turn.completed', stopReason: 'end' },
      ]);
    } finally {
      await registry.close();
    }
  },
);

it.each(['codex', 'copilot'] as const)(
  'L05 AC 2, L05 AC 19: supervised %s accepts the Koda bridge and measures UTF-8 turns',
  async (kind) => {
    const peer = kind === 'codex' ? codexPeer : copilotPeer('client');
    const { registry, start, turn, launch } = supervised(peer);
    launch.effort = true;
    launch.helper = { command: 'koda-hook', args: ['--socket', 'bridge.sock'] };
    start.installation = kind;
    start.model = { slug: kind + '-fixture', effort: 'medium' };
    const runtime = registry.get(kind);
    try {
      const handle = await runtime.start(start);
      for (const [message, index] of [
        ['Check the café', 1],
        ['Continue with résumé', 2],
      ] as const) {
        await runtime.send(handle, { ...turn, turnId: 't' + index, message });
        expect(await all(runtime.events(handle))).toMatchObject([
          { type: 'turn.started', turnId: 't' + index },
          { type: 'text.delta', text: `Reply ${index} — received` },
          { type: 'usage.reported', usage: { inputTokens: 10 + index, outputTokens: 2 + index } },
          { type: 'turn.completed', stopReason: 'end' },
        ]);
      }
    } finally {
      await registry.close();
    }
  },
);
