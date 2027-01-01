import { describe, expect, it } from 'vitest';
import { toDraft } from './mcp';
import { readServer } from './mcp-paste';

const args = (text: string) => readServer(text)?.args.map((row) => row.text);

describe('readServer (L15 §9): what a server page says to copy', () => {
  it('reads a link and names the server after its site', () => {
    expect(readServer(' https://mcp.linear.app/mcp ')).toMatchObject({
      transport: 'http',
      url: 'https://mcp.linear.app/mcp',
      name: 'linear',
    });
    expect(readServer('http://localhost:3000/mcp')).toMatchObject({ name: 'localhost' });
  });

  it('reads npx and uvx as packages, with their version', () => {
    const files = 'npx -y @modelcontextprotocol/server-filesystem@1.2.0 "/Users/me/My Work"';
    expect(readServer(files)).toMatchObject({
      kind: 'npm',
      command: '@modelcontextprotocol/server-filesystem',
      version: '1.2.0',
      name: 'filesystem',
    });
    expect(args(files)).toEqual(['/Users/me/My Work']);
    expect(readServer('npx @playwright/mcp@latest')).toMatchObject({ version: '' });
    expect(readServer('uvx mcp-server-git==0.6 --repository .')).toMatchObject({
      kind: 'pypi',
      command: 'mcp-server-git',
      version: '0.6',
      name: 'git',
    });
  });

  it('reads docker run: the image, its tag, its variables and what comes after it', () => {
    const text = 'docker run -i --rm -e GITHUB_TOKEN ghcr.io/github/github-mcp-server:v1 stdio';
    expect(readServer(text)).toMatchObject({
      kind: 'oci',
      command: 'ghcr.io/github/github-mcp-server',
      version: 'v1',
      name: 'github',
      env: [{ id: 0, key: 'GITHUB_TOKEN', set: false }],
    });
    expect(args(text)).toEqual(['stdio']);
  });

  it('reads any other command as a program', () => {
    expect(readServer('/usr/local/bin/acme-mcp --port 1')).toMatchObject({
      kind: 'binary',
      command: '/usr/local/bin/acme-mcp',
      name: 'acme',
    });
  });

  it('reads the JSON of another app and leaves every secret value out', () => {
    const json = JSON.stringify({
      mcpServers: {
        Notion: { command: 'npx', args: ['-y', 'notion-mcp'], env: { KEY: 'CANARY' } },
      },
    });
    const draft = readServer(json);
    expect(draft).toMatchObject({ name: 'notion', kind: 'npm', command: 'notion-mcp' });
    expect(draft?.env).toEqual([{ id: 0, key: 'KEY', set: false }]);
    expect(JSON.stringify(draft)).not.toContain('CANARY');
    const remote = '"acme": { "url": "https://acme.dev/mcp", "headers": { "X-Key": "CANARY" } },';
    expect(readServer(remote)).toMatchObject({
      name: 'acme',
      transport: 'http',
      authKind: 'headers',
      headers: [{ id: 0, key: 'X-Key', set: false }],
    });
  });

  it('does not guess at what it cannot read', () => {
    for (const text of ['', '{ broken', '{}', '--flag', 'docker run --rm'])
      expect(readServer(text)).toBeUndefined();
  });

  it('gives a draft the Core takes', () => {
    const draft = readServer('npx -y tool@1.0.0 --flag');
    expect(draft && toDraft(draft, {})).toMatchObject({
      launch: { kind: 'npm', name: 'tool', version: '1.0.0' },
      args: ['--flag'],
    });
  });
});
