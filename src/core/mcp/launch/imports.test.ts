import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { it, expect, vi } from 'vitest';
import { harness } from '../../../../test/fixtures/mcp-launch/harness';
import { desktop } from '../../../../test/fixtures/mcp-launch/testing';
import { createRegistry } from './registry';
import { launchTestDb } from '../../../../test/fixtures/mcp-launch/testing';

it('L15 AC 19, L15 AC 37 scans read-only sources, masks values, and applies only selected rows', async ({
  onTestFinished,
}) => {
  const h = await harness();
  onTestFinished(h.cleanup);
  const claude = join(h.home, '.claude.json');
  const data = JSON.stringify({
    mcpServers: {
      demo: {
        command: process.execPath,
        args: [h.script, 'postgres://u:CANARY@db/x'],
        env: { API_KEY: 'TEST-CANARY-token' },
      },
      remote: { url: 'https://example.test/?key=CANARY2' },
      missing: { url: 'https://other.test/?key=CANARY3' },
    },
  });
  await writeFile(claude, data);
  await mkdir(join(h.home, '.cursor'));
  await mkdir(join(h.home, '.codex'));
  await writeFile(
    join(h.home, '.cursor/mcp.json'),
    JSON.stringify({ mcpServers: { shell: { command: 'bash', args: ['-c', 'test'] } } }),
  );
  await writeFile(
    join(h.home, '.codex/config.toml'),
    '[mcp_servers.unpinned]\ncommand="npx"\nargs=["-y","pkg"]',
  );
  const scan = await h.m.scanImports({}, desktop);
  expect(scan).toHaveLength(5);
  expect(JSON.stringify(scan)).not.toContain('CANARY');
  expect(scan.find((c) => c.name === 'shell')?.flags).toContain('runs-shell');
  expect(scan.find((c) => c.name === 'unpinned')?.flags).toContain('unpinned');
  const { value } = await h.m.applyImport(
    {
      candidates: scan.map((c) => ({
        id: c.id,
        include: c.source === 'claude-user',
        importSecrets: c.name !== 'missing',
      })),
    },
    desktop,
  );
  expect(value).toHaveLength(3);
  for (const row of value) {
    expect(row).toMatchObject({ origin: 'import', enabled: false, attention: 'consent' });
    expect(
      JSON.stringify(
        await h.m.getServer({ id: row.id }, { principal: 'device:test', clientId: 'test' }),
      ),
    ).not.toContain('CANARY');
  }
  const missing = value.find((r) => r.name === 'missing');
  expect(missing?.consentSummary?.statements).toContainEqual({ key: 'mcp.consent.missing_value' });
  const demo = value.find((r) => r.name === 'demo');
  if (!demo) throw new Error('missing fixture');
  await h.m.consent({ id: demo.id, configHash: demo.configHash }, desktop);
  const session = await h.m.acquire(demo.id, 'preview');
  const e = h.peers[0];
  if (e?.transport !== 'stdio') throw new Error('missing child');
  const output = await new Promise<string>((resolve) =>
    e.child.stdout?.once('data', (data) => resolve(String(data))),
  );
  expect(output).toContain('postgres://u:CANARY@db/x');
  session.release();
  await h.m.stop({ id: demo.id }, desktop);
  expect(await readFile(claude, 'utf8')).toBe(data);
  expect(await readFile(join(h.logs, demo.id + '.log'), 'utf8')).not.toContain('CANARY');
  expect(JSON.stringify(h.db.conn.prepare('select * from mcp_servers').all())).not.toContain(
    'CANARY',
  );
  await writeFile(join(h.home, '.codex/config.toml'), '[broken');
  expect(
    (await h.m.scanImports({}, desktop)).some((c) => c.error?.key === 'mcp.import_parse_failed'),
  ).toBe(true);
});

it('L15 AC 20 serves exactly the cached page and age when registry is offline', async ({
  onTestFinished,
}) => {
  const t = launchTestDb();
  onTestFinished(t.close);
  const send = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({
        servers: [
          {
            server: {
              name: 'demo',
              version: '1.2.3',
              description: 'demo entry',
              packages: [
                {
                  registryType: 'npm',
                  identifier: 'demo',
                  transport: { type: 'stdio' },
                  environmentVariables: [],
                },
              ],
            },
          },
        ],
        metadata: { nextCursor: 'next' },
      }),
    )
    .mockRejectedValue(new Error('offline'));
  const { searchRegistry, drain } = createRegistry({ ...t, transport: { send } });
  const first = await searchRegistry({ query: 'demo' }, new AbortController().signal);
  expect(first.items[0]?.name).toBe('demo');
  t.clock.advance(86400001);
  expect(await searchRegistry({ query: 'demo' }, new AbortController().signal)).toEqual({
    ...first,
    ageMs: 86400001,
  });
  await drain();
  expect(send).toHaveBeenCalledTimes(2);
});

it('L15 AC 19 and L15 AC 37 do not expose an encoded query key in a candidate', async ({
  onTestFinished,
}) => {
  const h = await harness();
  onTestFinished(h.cleanup);
  await writeFile(
    join(h.home, '.claude.json'),
    JSON.stringify({ mcpServers: { private: { url: 'https://example.test/?%61pi-key=CANARY' } } }),
  );
  const scan = await h.m.scanImports({}, desktop);
  expect(scan[0]?.flags).toContain('has-secrets');
  expect(JSON.stringify(scan)).not.toContain('CANARY');
});

it('L15 AC 19 checks duplicate identity independently of the candidate name', async ({
  onTestFinished,
}) => {
  const h = await harness();
  onTestFinished(h.cleanup);
  await h.setup();
  await writeFile(
    join(h.home, '.claude.json'),
    JSON.stringify({
      mcpServers: {
        renamed: { command: h.draft.launch.command, args: h.draft.args },
        demo: { command: h.draft.launch.command, args: ['--help'] },
      },
    }),
  );
  const scan = await h.m.scanImports({}, desktop);
  expect(scan.find((c) => c.name === 'renamed')?.flags).toContain('duplicate');
  expect(scan.find((c) => c.name === 'demo')?.flags).not.toContain('duplicate');
});
