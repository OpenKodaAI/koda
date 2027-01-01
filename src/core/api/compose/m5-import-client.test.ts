import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { expect, it, onTestFinished, vi } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { desktopFixture } from './m4-fixture';
import * as platform from './m5-platform';

function sources(home: string, project: string) {
  const config =
    process.platform === 'darwin'
      ? 'Library/Application Support'
      : process.platform === 'win32'
        ? 'AppData/Roaming'
        : '.config';
  const remote = (name: string) => ({ url: 'https://example.test/' + name });
  const json = (mcpServers: object, projects?: object) =>
    JSON.stringify({ mcpServers, projects }, null, 3) + '\n';
  return new Map([
    [
      join(home, '.claude.json'),
      json({ user: remote('user') }, { [project]: { mcpServers: { nested: remote('nested') } } }),
    ],
    [join(home, config, 'Claude/claude_desktop_config.json'), json({ desktop: remote('desktop') })],
    [
      join(home, '.codex/config.toml'),
      [
        '# Keep this comment and the original line endings.',
        '[mcp_servers.codex]',
        'url = "https://example.test/codex"',
        '[mcp_servers.unpinned]',
        'command = "npx"',
        'args = ["-y", "example"]',
        '',
      ].join('\r\n'),
    ],
    [
      join(home, '.cursor/mcp.json'),
      json({
        cursor: { ...remote('cursor'), headers: { 'X-Fixture': 'synthetic-value' } },
        shell: { command: 'bash', args: ['-c', 'true'] },
        shim: { command: 'sample.cmd' },
      }),
    ],
    [join(project, '.mcp.json'), json({ local: remote('local') })],
    [join(project, '.cursor/mcp.json'), json({ editor: remote('editor') })],
  ]);
}

async function importDesktop() {
  const projects: { id: string; path: string }[] = [];
  const build = platform.buildMcpPlatform;
  const hook = vi
    .spyOn(platform, 'buildMcpPlatform')
    .mockImplementation((k, area, blobs) => build(k, area, blobs, () => projects));
  onTestFinished(() => hook.mockRestore());
  const t = await desktopFixture(() => startFakeProviderServer([...defaultRoutes]))();
  const { mcp } = t.client;
  const built = hook.mock.results[0];
  const k = hook.mock.calls[0]?.[0];
  if (!k || built?.type !== 'return' || built.value.importRoot !== built.value.home)
    throw new Error('Expected an isolated import home');
  const home = built.value.home;
  const path = join(home, 'project');
  await mkdir(path, { recursive: true });
  const id = k.ids.next('rep');
  const project = await realpath(path);
  projects.push({ id, path: project });
  const originals = sources(home, project);
  for (const [path, data] of originals) {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, data);
  }
  return { mcp, originals, id };
}

it('L15 AC 19: applying Claude, Codex and Cursor imports preserves each source byte for byte', async () => {
  const { mcp, originals, id } = await importDesktop();
  const workspace = { kind: 'workspace' };
  const scoped = { kind: 'project', id };
  const selected = [
    { name: 'user', source: 'claude-user', scope: workspace, flags: [] },
    { name: 'nested', source: 'claude-project', scope: scoped, flags: [] },
    { name: 'desktop', source: 'claude-desktop', scope: workspace, flags: [] },
    { name: 'codex', source: 'codex', scope: workspace, flags: [] },
    { name: 'cursor', source: 'cursor-user', scope: workspace, flags: ['has-secrets'] },
    { name: 'local', source: 'claude-project', scope: scoped, flags: [] },
    { name: 'editor', source: 'cursor-project', scope: scoped, flags: [] },
  ];
  const scan = await mcp.scanImports({});
  expect(scan).toHaveLength(selected.length + 3);
  for (const candidate of [
    ...selected,
    { name: 'unpinned', source: 'codex', flags: ['unpinned'] },
    { name: 'shell', source: 'cursor-user', flags: ['runs-shell'] },
    { name: 'shim', source: 'cursor-user', flags: ['windows-shim'] },
  ])
    expect(scan.find((row) => row.name === candidate.name)).toMatchObject(candidate);
  expect(JSON.stringify(scan)).not.toContain('synthetic-value');
  const { value } = await mcp.applyImport({
    candidates: scan.map((row) => ({
      id: row.id,
      include: selected.some((c) => c.name === row.name),
      importSecrets: false,
    })),
  });
  expect(value).toHaveLength(selected.length);
  const { items } = await mcp.listServers({});
  expect(items).toHaveLength(selected.length);
  for (const { name, scope } of selected)
    expect(items.find((row) => row.name === name)).toMatchObject({
      name,
      scope,
      origin: 'import',
      enabled: false,
      status: 'stopped',
      attention: 'consent',
    });
  const again = await mcp.scanImports({});
  expect(again.find((row) => row.name === 'codex')?.flags).toContain('duplicate');
  for (const [path, data] of originals) expect(await readFile(path)).toEqual(Buffer.from(data));
});
