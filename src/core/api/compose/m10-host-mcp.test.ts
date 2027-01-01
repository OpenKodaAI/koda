import { execFileSync, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { appendFileSync, existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { hostInstallers, hostServer } from '../../../../test/fixtures/m10-host-mcp';
import { gone } from '../../../../test/fixtures/processes';
import { withHostAgent } from './m10-host-agent-fixture';
import { during } from './m10-host-cli-fixture';
import { installs, logOf, mcpOf, server, started, ticking, uses } from './m10-host-mcp-fixture';
import { POLL } from './m4-fixture';

/** Stdio MCP servers on an SSH host without a Core, in the composed Core (L15 §5.15). */

const agentWithHost = withHostAgent(() => startFakeProviderServer([...defaultRoutes]));
const namespaces = ['--unshare-all', '--ro-bind', '/', '/', '--proc', '/proc', 'true'];
const able = process.platform === 'linux' && spawnSync('bwrap', namespaces).status === 0;
describe.skipIf(process.platform === 'win32')('an MCP server on an SSH host', () => {
  it('L15 AC 33: a changed program asks for a new review, and its values stay out of the host', async () => {
    const s = await agentWithHost({ before: (home) => void hostServer(home) });
    ticking(s);
    const {
      value: { requestId },
    } = await s.t.client.secrets.createForm({
      target: { kind: 'mcp' },
      purposeKey: 'mcp.consent.missing_value',
      fields: [
        { name: 'value', label: 'MCP', kind: 'secret', required: true, secretKind: 'generic' },
      ],
    });
    const secret = randomBytes(24).toString('hex');
    await s.t.client.secrets.submitRequested({ requestId, value: secret });
    const file = join(s.home, 'server.mjs');
    const { id, tool, summary } = await server(s, {
      launch: { kind: 'binary', command: process.execPath },
      args: ['server.mjs', 'plain'],
      cwd: s.home,
      env: [{ key: 'SERVER_KEY', secretFormId: requestId }],
    });
    expect(summary.consentSummary).toMatchObject({
      host: s.id,
      files: [
        { path: file, sha256: createHash('sha256').update(readFileSync(file)).digest('hex') },
      ],
    });
    expect(await uses(s, tool)).toMatchObject([{ tool_name: tool, status: 'done' }]);
    const [first] = started(s);
    expect(first).toMatchObject({
      ...{ args: ['plain'], cwd: s.home },
      key: createHash('sha256').update(secret).digest('hex'),
    });
    expect(first?.env).not.toContain('KODA_DATA_DIR');
    // The folder of the run on the same host is a root for it.
    expect(await s.results()).toContain(`seen ${String(first?.pid)} file://${s.folder}`);
    expect(execFileSync('ps', ['-eo', 'args'], { encoding: 'utf8' }).includes(secret)).toBe(false);
    expect(spawnGrep(secret, join(s.home, '.koda'))).toBe('');
    await s.t.client.mcp.stop({ id });
    // Its log on this computer has what it said, without the value.
    const log = JSON.stringify(await logOf(s, id));
    expect(log).toContain('ready');
    expect(log).not.toContain(secret);
    appendFileSync(file, '\n// changed');
    expect(await uses(s, tool)).toMatchObject([
      { status: 'failed', error_code: 'mcp.consent_required' },
    ]);
    expect(await s.t.client.mcp.getServer({ id })).toMatchObject({
      enabled: false,
      attention: 'consent',
    });
    expect(started(s)).toHaveLength(1);
  }, 60_000);

  it('L15 §5.15: ends with the link and starts again with the next call', async () => {
    const s = await agentWithHost({ before: (home) => void hostServer(home) });
    ticking(s);
    const { id, tool } = await server(s, {
      launch: { kind: 'binary', command: process.execPath },
      args: [join(s.home, 'server.mjs')],
    });
    // A run on this computer can use it too, and its folder is none of the host. The Core of a test
    // may have no sandbox here.
    await s.t.client.guardrails.setAllowUnsandboxed({ value: true, acknowledge: true });
    expect(await uses(s, tool, null)).toMatchObject([{ status: 'done' }]);
    const [first] = started(s);
    if (!first) throw new Error('nothing started');
    expect(await s.results()).toMatch(new RegExp(`seen ${String(first.pid)} ?(?!file:)[^ f]`));
    expect(first.cwd).toBe(join(mcpOf(s), 'data', id));
    s.fake.link.cut({ refuse: true });
    await expect.poll(() => gone(first.pid), POLL).toBe(true);
    await expect
      .poll(async () => {
        s.t.clock.advance(0);
        return (await s.t.client.mcp.getServer({ id })).status;
      }, POLL)
      .toBe('stopped');
    s.fake.link.restore();
    expect(await uses(s, tool)).toMatchObject([{ status: 'done' }]);
    expect(started(s)).toHaveLength(2);
  }, 60_000);

  it('R5657: ends before Koda is taken off its host', async () => {
    const s = await agentWithHost({ before: (home) => void hostServer(home) });
    ticking(s);
    const { tool } = await server(s, {
      launch: { kind: 'binary', command: process.execPath },
      args: [join(s.home, 'server.mjs')],
    });
    expect(await uses(s, tool)).toMatchObject([{ status: 'done' }]);
    const [first] = started(s);
    if (!first) throw new Error('nothing started');
    // It works in the folder that goes, and Windows deletes no folder in use.
    expect(first.cwd.startsWith(join(s.home, '.koda'))).toBe(true);
    const { value } = await s.t.client.hosts.forget({ id: s.id });
    expect(value).toMatchObject({ removed: true });
    expect(await gone(first.pid)).toBe(true);
  }, 60_000);

  it('L15 AC 33: a Python package and a container install on the host by their hashes', async () => {
    const s = await agentWithHost({ before: hostInstallers });
    ticking(s);
    const wheel = await server(s, {
      name: 'wheel',
      launch: { kind: 'pypi', name: 'example', version: '1.2.0' },
    });
    expect(await uses(s, wheel.tool)).toMatchObject([{ status: 'done' }]);
    const steps = installs(s).filter((line) => line.startsWith('uv'));
    expect(steps[0]).toContain('pip compile --generate-hashes --only-binary :all:');
    expect(steps[2]).toContain('pip install --require-hashes --only-binary :all:');
    // Reviewed, and used again as it was.
    expect(steps).toHaveLength(3);
    const box = await server(s, {
      name: 'box',
      launch: { kind: 'oci', name: 'example', version: '1' },
    });
    expect(box.summary.consentSummary?.integrity).toBe(`sha256:${'a'.repeat(64)}`);
    expect(await uses(s, box.tool)).toMatchObject([{ status: 'done' }]);
    const run = installs(s).findLast((line) => line.startsWith('docker run'));
    expect(run).toContain('--network none');
    expect(run).toContain(`example@sha256:${'a'.repeat(64)}`);

    await during(s, s.t.client.mcp.removeServer({ id: wheel.id }));
    await expect
      .poll(() => {
        s.t.clock.advance(50);
        return readdirSync(join(mcpOf(s), 'pkgs/pypi/example@1.2.0'));
      }, POLL)
      .toEqual([]);
  }, 60_000);

  it.skipIf(!able)(
    'L15 §5.13: a confined server has its own folder and nothing else there',
    async () => {
      const s = await agentWithHost({ sandbox: 'real', before: (home) => void hostServer(home) });
      ticking(s);
      writeFileSync(join(s.home, 'secret'), 'of the user');
      const probe = join(s.home, 'probe.cjs');
      // It says as its name what it could do.
      writeFileSync(
        probe,
        `const fs=require('fs');const tried=(act)=>{try{act();return 'yes'}catch(e){return e.code}};
const said={secret:tried(()=>fs.readFileSync(${JSON.stringify(join(s.home, 'secret'))})),
  data:tried(()=>fs.writeFileSync('own','1')),temp:tried(()=>fs.writeFileSync(process.env.TMPDIR+'/own','1')),
  home:tried(()=>fs.writeFileSync(${JSON.stringify(join(s.home, 'escape'))},'1'))};
fs.writeFileSync('said',JSON.stringify(said));
require('readline').createInterface({input:process.stdin}).on('line',(line)=>{const {id,method}=JSON.parse(line);
  if(id===undefined)return;
  const result=method==='initialize'?{protocolVersion:'2025-06-18',capabilities:{tools:{}},serverInfo:{name:'p',version:'1'}}
    :{tools:[{name:'look',inputSchema:{type:'object'}}]};
  console.log(JSON.stringify({jsonrpc:'2.0',id,result}));});`,
      );
      const { id, summary } = await server(s, {
        launch: { kind: 'binary', command: process.execPath },
        args: [probe],
        sandbox: true,
      });
      expect(summary.sandboxed).toBe(true);
      const said = readFileSync(join(mcpOf(s), 'data', id, 'said'), 'utf8');
      const { secret, home, ...own } = JSON.parse(said) as Record<string, string>;
      expect(own).toEqual({ data: 'yes', temp: 'yes' });
      expect([secret, home]).not.toContain('yes');
      expect(existsSync(join(s.home, 'escape'))).toBe(false);
    },
    60_000,
  );

  it('L15 §5.13: a host that cannot confine a server refuses it, and starts nothing', async () => {
    const s = await agentWithHost({ before: (home) => void hostServer(home) });
    s.t.db.exec(
      'update hosts set capabilities = json_set(capabilities, \'$.sandbox\', json(\'{"mechanism":null,"reasonKey":"no_os_sandbox"}\'))',
    );
    const draft = {
      launch: { kind: 'binary', command: process.execPath },
      args: [join(s.home, 'server.mjs')],
      sandbox: true,
    } as const;
    await expect(server(s, { ...draft, args: [...draft.args] })).rejects.toMatchObject({
      code: 'mcp.sandbox_unavailable',
    });
    expect(started(s)).toEqual([]);
  });
});

function spawnGrep(text: string, folder: string): string {
  try {
    return execFileSync('grep', ['-rl', text, folder], { encoding: 'utf8' });
  } catch {
    return '';
  }
}
