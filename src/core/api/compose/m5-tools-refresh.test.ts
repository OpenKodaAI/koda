import { realpath } from 'node:fs/promises';
import { Client } from '@modelcontextprotocol/client';
import { expect, it, onTestFinished, vi } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { desktopFixture } from './m4-fixture';
import * as composition from './tools';

const desktop = desktopFixture(() => startFakeProviderServer([...defaultRoutes]));
const name = 'mcp__widget__inspect';

async function peer() {
  const boot = vi.spyOn(composition, 'createTools');
  onTestFinished(() => {
    vi.restoreAllMocks();
  });
  const t = await desktop();
  const redactor = boot.mock.calls[0]?.[1].secrets.redactor;
  if (!redactor) throw new Error('Missing Core redactor');
  const { mcp, tools } = t.client;
  const {
    value: { id, configHash },
  } = await mcp.createServer({
    name: 'widget',
    transport: 'stdio',
    scope: { kind: 'workspace' },
    launch: { kind: 'binary', command: process.execPath },
    args: [await realpath('test/fixtures/mcp-launch/s8-app.mjs')],
    cwd: t.home,
  });
  await mcp.consent({ id, configHash });
  const preview = async () => (await mcp.previewTools({ id })).value;
  const first = await preview();
  await mcp.setEnabled({ id, enabled: true, toolsHash: first.toolsHash });
  async function refresh() {
    await mcp.stop({ id });
    await mcp.start({ id });
    return mcp.listTools({ serverId: id });
  }
  return { mcp, tools, id, redactor, refresh };
}

it.each([
  ['disabled', 'removed'],
  ['risk', 'removed'],
  ['disabled', 'changed'],
  ['risk', 'changed'],
] as const)(
  'L15 AC 39 / L08 AC 18: preserve signed %s when a tool is %s and returns',
  async (kind, state) => {
    const { tools, refresh } = await peer();
    const edit = kind === 'disabled' ? { enabled: false } : { classes: ['publish' as const] };
    const { value } = await tools.setOverride({ name, ...edit });
    if (kind === 'disabled') expect(value.enabled).toBe(false);
    else expect(value.effectiveClasses).toContain('publish');
    const replacement = {
      name: 'inspect',
      description: 'Changed',
      inputSchema: { type: 'object' as const },
    };
    vi.spyOn(Client.prototype, 'listTools').mockResolvedValueOnce({
      tools: state === 'removed' ? [] : [replacement],
    });
    const middle = await refresh();
    expect(middle.tools.map((t) => t.state)).toEqual(state === 'removed' ? [] : ['changed']);
    const returned = (await refresh()).tools.find((t) => t.name === 'inspect');
    expect(returned?.state).toBe('approved');
    if (kind === 'disabled') expect(returned?.enabled).toBe(false);
    else expect((await tools.get({ name })).effectiveClasses).toContain('publish');
  },
);

it.each(['resource', 'image', 'audio'] as const)(
  'L15 §5.13.1 R752: inspect decoded prompt %s before RPC delivery',
  async (type) => {
    const { id, redactor, mcp } = await peer();
    const marker = 'synthetic-prompt-marker';
    redactor.prime('prompt-test', [marker]);
    const prompt = vi.spyOn(Client.prototype, 'getPrompt');
    async function read(data: string) {
      const content =
        type === 'resource'
          ? { type, resource: { uri: 'file:///a', blob: data } }
          : { type, mimeType: type === 'audio' ? 'audio/wav' : 'image/png', data };
      prompt.mockResolvedValueOnce({ messages: [{ role: 'user', content }] });
      return mcp.getPrompt({ serverId: id, name: 'test', args: {} }).then(
        () => 'accepted',
        (error: unknown) => error,
      );
    }
    expect(await read(Buffer.from('clean').toString('base64'))).toBe('accepted');
    const encoded = Buffer.from('x' + marker + 'trailing').toString('base64');
    expect(redactor.containsSecret(encoded)).toBe(false);
    const result = await read(encoded);
    expect(result).toMatchObject({ code: 'mcp.invalid_config' });
    expect(await read('%%%')).toMatchObject({ code: 'mcp.invalid_config' });
  },
);
