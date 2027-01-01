import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import { desktop } from '../../../../test/fixtures/mcp-launch/testing';
import { s8Fixture, writeS8Import, marker } from '../../../../test/fixtures/mcp-launch/s8';
import { createCoveredSigning } from './covered';

async function setup() {
  const h = await s8Fixture(createCoveredSigning);
  onTestFinished(h.close);
  const children = () =>
    h.db.conn.prepare("SELECT ended_at FROM processes WHERE owner='mcp'").all();
  expect(children()).toEqual([]);
  await writeS8Import(h.home);
  const scan = await h.m.scanImports({}, desktop);
  expect(scan).toMatchObject([{ name: 'sample', source: 'claude-user', flags: ['has-secrets'] }]);
  expect(JSON.stringify(scan)).not.toContain(marker);
  async function apply(importSecrets: boolean) {
    const {
      value: [server],
    } = await h.m.applyImport(
      { candidates: scan.map(({ id }) => ({ id, include: true, importSecrets })) },
      desktop,
    );
    if (!server) throw new Error('Missing fixture');
    expect(server).toMatchObject({ enabled: false, origin: 'import', attention: 'consent' });
    expect(JSON.stringify(server)).not.toContain(marker);
    return server;
  }
  return { ...h, children, apply };
}

it('L28 S8, L15 AC 19: malformed and missing values cannot authorize a child', async () => {
  const h = await setup();
  const { id, configHash } = await h.apply(false);
  await expect(h.m.consent({ id, configHash }, desktop)).rejects.toMatchObject({
    code: 'secret.not_found',
  });
  await writeFile(join(h.home, '.claude.json'), '{');
  const invalid = await h.m.scanImports({}, desktop);
  expect(invalid).toMatchObject([{ error: { key: 'mcp.import_parse_failed' } }]);
  await expect(
    h.m.applyImport(
      {
        candidates: invalid.map(({ id }) => ({ id, include: true, importSecrets: false })),
      },
      desktop,
    ),
  ).rejects.toMatchObject({ code: 'mcp.import_parse_failed' });
  await expect(h.discovery.preview(id, desktop)).rejects.toMatchObject({
    code: 'mcp.consent_required',
  });
  expect(h.children()).toEqual([]);
});

it('L28 S8, L15 AC 5, L15 AC 22: a live description change withdraws the signed tool pending another review', async () => {
  const h = await setup();
  const { id, configHash } = await h.apply(true);
  const { discovery, reviews, m, signing, db } = h;
  await expect(discovery.preview(id, desktop)).rejects.toMatchObject({
    code: 'mcp.consent_required',
  });
  await m.consent({ id, configHash }, desktop);
  await expect(m.acquire(id, 'use')).rejects.toMatchObject({ code: 'mcp.not_running' });
  expect(h.children()).toEqual([]);
  const preview = await discovery.preview(id, desktop);
  expect(preview.tools).toMatchObject([
    { name: 'inspect', description: 'First revision', state: 'pending' },
  ]);
  const name = 'mcp__sample__inspect';
  const visible = () => signing.verifyStored('tool_definitions', name);
  expect(visible()).toBe(false);
  await expect(discovery.enable(id, true, '0'.repeat(64), desktop)).rejects.toMatchObject({
    code: 'mcp.hash_stale',
  });
  await discovery.enable(id, true, preview.toolsHash, desktop);
  expect(visible()).toBe(true);
  async function call() {
    const lease = await m.acquire(id, 'use');
    try {
      expect(discovery.current(lease.policy, lease.peer.client)).toBe(true);
      return (await lease.peer.client.callTool({ name: 'inspect', arguments: {} })).content;
    } finally {
      lease.release();
    }
  }
  expect(await call()).toEqual([{ type: 'text', text: 'observed first' }]);
  await expect.poll(() => reviews.list(id).tools[0]?.state, { timeout: 5000 }).toBe('changed');
  const changed = reviews.list(id);
  expect(changed.tools).toMatchObject([
    {
      changedFields: ['description'],
      description: 'Second revision',
      previous: { description: 'First revision' },
    },
  ]);
  expect(changed.toolsHash).not.toBe(preview.toolsHash);
  expect(visible()).toBe(false);
  expect(
    db.conn.prepare('SELECT name FROM tool_definitions WHERE name=?').get(name),
  ).toBeUndefined();
  expect(
    db.conn.prepare("SELECT seq FROM events WHERE name='mcp.tools_changed'").all(),
  ).toHaveLength(1);
  expect(
    db.conn.prepare("SELECT id FROM inbox_items WHERE kind='review' AND read_at IS NULL").all(),
  ).toHaveLength(1);
  const approve = (toolsHash: string) =>
    reviews.review(
      { serverId: id, toolsHash, approve: ['inspect'], reject: [] },
      desktop.principal,
    );
  await expect(approve(preview.toolsHash)).rejects.toMatchObject({ code: 'mcp.hash_stale' });
  expect(visible()).toBe(false);
  await approve(changed.toolsHash);
  expect(visible()).toBe(true);
  expect(await call()).toEqual([{ type: 'text', text: 'observed second' }]);
  expect(h.children()).toMatchObject([{ ended_at: null }]);
  await m.stop({ id }, desktop);
  expect(h.children()).toMatchObject([{ ended_at: expect.any(Number) }]);
  const logs = await readFile(join(h.logs, id + '.log'), 'utf8');
  expect(logs).toContain('s8-ready');
  expect(logs).not.toContain(marker);
});
