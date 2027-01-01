import { createRequire } from 'node:module';
import type * as headless from '@xterm/headless';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { join } from 'node:path';
import { it, expect, vi, onTestFinished } from 'vitest';
import { record } from '../../../../test/fixtures/perf-record';
import { migratedTestDb } from '../../db/testing';
import { createDomainBus, realClock } from '../../kernel';
import { createNodePtyBridge, createTerminals } from '../../terminals';
import { createRedactor } from '../../secrets';
import { createLocalWorkspace } from '../../workspace';
import { streamingSpawnerOf } from './streaming-spawner';

const bench = process.env['KODA_PTY_BENCH'] === '1';
const owner = { principal: 'local-desktop', clientId: 'desktop' } as const;
it.runIf(bench)(
  'L27 AC 11 B24, L20 AC 17, L20 AC 33: real standalone host into one terminal stream',
  async () => {
    const { Terminal } = createRequire(import.meta.url)('@xterm/headless') as typeof headless;
    const parse = vi.spyOn(Terminal.prototype, 'write');
    onTestFinished(() => parse.mockRestore());
    const control = new Terminal({ logLevel: 'off' });
    await new Promise<void>((resolve) => control.write('control', resolve));
    expect(parse).toHaveBeenCalledOnce();
    control.dispose();
    parse.mockClear();
    const t = migratedTestDb();
    const env = { HOME: t.dir, LANG: 'C', SystemRoot: process.env['SystemRoot'] };
    const pty = createNodePtyBridge(realClock, env, join(process.cwd(), 'out/main/pty-host.js'));
    const workspace = createLocalWorkspace({
      clock: realClock,
      token: t.ids.ulid,
      guard: () => 'outside_scope',
      sandbox: 'unsandboxed',
      spawner: streamingSpawnerOf({ spawn: vi.fn() }, process.platform, pty),
      trashDir: t.dir,
    });
    const put = vi.fn(async () => {
      throw new Error('unexpected persistence');
    });
    const sessions = createTerminals({
      ...t,
      clock: realClock,
      env,
      home: t.dir,
      domainBus: createDomainBus(),
      settings: { get: () => 10000 },
      workspace: () => ({ ...workspace, listListeningPorts: async () => [] }),
      projects: () => {
        throw new Error();
      },
      pty,
      redactor: createRedactor(),
      blobs: { put, removeRef: vi.fn(), resolve: () => undefined, verify: async () => 'missing' },
    });
    onTestFinished(async () => {
      await sessions.close();
      t.close();
    });
    const blocks = 80 * 30;
    const source = `if(process.env.CODEX_HOME!==process.cwd()||process.env.UNLISTED)process.exit(2)
process.stdin.once('data',()=>{
let count=0,accepted=0
const frame=Buffer.alloc(65536,120)
const start=performance.now()
function emit(){
if(count===${blocks}){process.stdout.write('',()=>process.stdout.write('KODA_BYTES='+accepted+'!',()=>process.exit(0)));return}
count++
const next=()=>setTimeout(emit,Math.max(0,start+count*12.5-performance.now()))
if(process.stdout.write(frame,()=>{accepted+=frame.length}))next()
else process.stdout.once('drain',next)
}
emit()
})`;
    const { id, exited } = await sessions.spawnForSignIn({
      cwd: t.dir,
      env: { CODEX_HOME: t.dir },
      argv: [process.execPath, '-e', source],
    });
    const stream = await sessions.service.attachTerminal({ id, after: 0 }, owner);
    let report = '';
    let bytes = 0,
      frames = 0;
    const timing = monitorEventLoopDelay({ resolution: 5 });
    timing.enable();
    const start = performance.now();
    const drain = (async () => {
      for await (const frame of stream) {
        if (frame.type !== 'items') continue;
        for (const item of frame.items)
          if (item.kind === 'output') {
            const other = item.data.replaceAll(/x+/g, '');
            bytes += item.data.length - other.length;
            report += other;
            frames++;
          }
      }
    })();
    await sessions.service.writeTerminal({ id, data: 'go\r' }, owner);
    try {
      await drain;
    } finally {
      timing.disable();
    }
    const produced = Number(/KODA_BYTES=(\d+)!/.exec(report)?.[1]);
    const coreParseCalls = parse.mock.calls.length;
    const p99 = timing.percentile(99) / 1e6;
    process.stdout.write(
      JSON.stringify({
        produced,
        bytes,
        frames,
        coreParseCalls,
        p99,
        durationMs: performance.now() - start,
      }) + '\n',
    );
    record('B24.lost', produced - bytes, 1);
    record('B24.parses', coreParseCalls, 1);
    record('B24.p99', p99, 1);
    expect(await exited).toBe(0);
    expect(produced, 'The writer must report the accepted payload').toBe(blocks * 65536);
    expect(bytes).toBe(produced);
    expect(coreParseCalls).toBe(0);
    expect(put).not.toHaveBeenCalled();
    expect(p99).toBeLessThanOrEqual(20);
  },
  90000,
);
