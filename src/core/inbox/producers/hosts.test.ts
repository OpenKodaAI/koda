import { afterEach, beforeEach, expect, it } from 'vitest';
import { createEventCursors, createEventStore, type JsonValue } from '../../db';
import { migratedTestDb, type MigratedTestDb } from '../../db/testing';
import { createNeedsYou, type NeedsYouService } from '../needs-you';
import { fakeSources, nid, type FakeSources } from '../needs-you/testing';
import type { InboxService } from '../ports';
import { createInbox } from '../service';

const HOST = nid('hst', 1);

let t: MigratedTestDb;
let sources: FakeSources;
let inbox: InboxService;
let consumers: NeedsYouService;

beforeEach(() => {
  t = migratedTestDb();
  sources = fakeSources();
  inbox = createInbox({ ...t, bus: { emit: () => {} } });
  inbox.attachNeedsYou();
  consumers = createNeedsYou({
    ...t,
    cursors: createEventCursors(t),
    inbox,
    sources,
    bus: { emit: () => {} },
    warn: (message, fields) => expect.fail(`${message} ${JSON.stringify(fields)}`),
    onFeedAppended: (handler) => t.bus.on('feed.appended', () => handler()),
  });
  consumers.start();
});
afterEach(() => {
  consumers.stop();
  inbox.stop();
  t.close();
});

function record(name: string, more: Record<string, JsonValue> = {}): void {
  const events = createEventStore(t);
  // Only an event about a conversation does not name the host.
  const payload = name === 'host.mirror_state_changed' ? more : { hostId: HOST, ...more };
  t.db.write((tx) => {
    events.append(tx, { name, principal: 'system', payload });
    t.feed.append(tx, [{ topic: 'hosts', entityId: HOST, op: 'upsert' }]);
  });
}
const items = () =>
  inbox
    .list({ filter: 'all', showRead: true })
    .items.map(({ kind, title, href, read, count }) => ({ kind, title, href, read, count }));

const offline = {
  kind: 'failed',
  title: { key: 'inbox.host_offline', params: { host: 'mac-mini' } },
  href: '/settings/hosts',
};

it('L25 §5.2: a lost host is one item until it is back', () => {
  record('host.disconnected', { reason: 'lost' });
  record('host.disconnected', { reason: 'lost' });
  expect(items()).toEqual([expect.objectContaining({ ...offline, read: false, count: 2 })]);
  record('host.connected');
  expect(items()).toEqual([expect.objectContaining({ ...offline, read: true })]);
});

it('L25 §5.2: a host that Koda or the user let go asks for nothing', () => {
  for (const reason of ['unused', 'edited', 'disconnect', 'shutdown'])
    record('host.disconnected', { reason });
  sources.host = () => ({ name: 'mac-mini', archived: true, cleanupPending: true });
  record('host.disconnected', { reason: 'lost' });
  sources.host = () => undefined;
  record('host.key_mismatch');
  expect(items()).toEqual([]);
});

it('L25 §5.2: another key takes the place of the item about the same host', () => {
  record('host.key_mismatch');
  expect(items()).toMatchObject([
    {
      kind: 'failed',
      title: { key: 'inbox.host_key_mismatch' },
      href: '/settings/hosts',
      read: false,
    },
  ]);
});

it('L25 §5.2: what Koda left on an archived host stays until it is gone', () => {
  record('host.archived', { cleanup: 'done' });
  expect(items()).toEqual([]);
  const left = (cleanupPending: boolean) => {
    sources.host = () => ({ name: 'mac-mini', archived: true, cleanupPending });
  };
  left(true);
  record('host.archived', { cleanup: 'pending' });
  record('host.connected');
  expect(items()).toMatchObject([
    {
      kind: 'notice',
      title: { key: 'inbox.host_cleanup_owed' },
      href: '/settings/hosts',
      read: false,
    },
  ]);
  left(false);
  record('host.connected');
  expect(items()).toMatchObject([{ read: true }]);
});

it('L25 §5.2: what a host used against its run is one item for each host', () => {
  const flagged = (reason: string) =>
    record('usage.mirror_flagged', { runId: nid('run', 1), usageEventId: nid('use', 1), reason });
  flagged('model_not_in_bundle');
  const item = { kind: 'failed', href: '/reports', read: false };
  const params = { host: 'mac-mini', model: 'Model A' };
  expect(items()).toEqual([
    { ...item, count: 1, title: { key: 'inbox.usage_mirror_flagged.model_not_in_bundle', params } },
  ]);
  flagged('cost_mismatch');
  expect(items()).toEqual([
    { ...item, count: 2, title: { key: 'inbox.usage_mirror_flagged.cost_mismatch', params } },
  ]);
  sources.usedModel = () => undefined;
  flagged('model_not_in_bundle');
  expect(items()).toMatchObject([{ count: 2 }]);
});

it('L25 §5.2: an order that a host did not take for a day is an item until it did', () => {
  const automationId = nid('aut', 1);
  const install = (from: string, to: string, waiting?: string) =>
    record('host.automation_install_changed', {
      ...{ automationId, from, to },
      ...(waiting === undefined ? {} : { waiting }),
    });
  install('installed', 'installing');
  expect(items()).toEqual([]);
  install('installing', 'installing', 'pause');
  const params = { host: 'mac-mini', automation: 'Watch the build' };
  expect(items()).toMatchObject([
    {
      ...{ kind: 'failed', href: `/automations/${automationId}`, read: false },
      title: { key: 'inbox.host_install_waiting.pause', params },
    },
  ]);
  install('installing', 'installed');
  expect(items()).toMatchObject([{ read: true }]);

  // A routine has no page of its own.
  record('host.automation_install_changed', {
    ...{ automationId: nid('rtn', 1), from: 'uninstall_owed', to: 'uninstall_owed' },
    waiting: 'uninstall',
  });
  expect(items()[0]).toMatchObject({ href: `/agents/${nid('agt', 1)}` });
});

it('L18 §6: an automation that its host lost is told, and stays told after it is there again', () => {
  const automationId = nid('aut', 1);
  const install = { automationId, from: 'installing', to: 'installing' };
  record('host.automation_install_changed', { ...install, lost: true });
  record('host.automation_install_changed', { ...install, to: 'installed' });
  expect(items()).toMatchObject([
    {
      ...{ kind: 'notice', href: `/automations/${automationId}`, read: false },
      title: {
        key: 'inbox.host_install_lost',
        params: { host: 'mac-mini', automation: 'Watch the build' },
      },
    },
  ]);
});

it('L25 §5.2: what a host did alone is told when it is back', () => {
  sources.hadStopped = () => false;
  record('host.connected');
  expect(items()).toEqual([]);
  sources.hadStopped = () => true;
  record('host.connected');
  record('host.vault_orphan_deleted', { at: '2026-01-02T00:00:00.000Z' });
  const synced = (oldCount: number) =>
    record('automation.host_runs_synced', { automationIds: [], runCount: 9, oldCount });
  synced(0);
  synced(4);
  const host = 'mac-mini';
  const settings = { kind: 'notice', href: '/settings/hosts' };
  expect(items()).toMatchObject([
    { ...settings, title: { key: 'inbox.host_autonomy_resumed', params: { host } } },
    { ...settings, title: { key: 'inbox.host_vault_orphan_deleted', params: { host } } },
    {
      ...{ kind: 'notice', href: '/automations' },
      title: { key: 'inbox.host_runs_synced', params: { host, count: 4 } },
    },
  ]);
});

it('L25 §5.2: an account that the host can no longer use is one item until it can', () => {
  const grant = (status: string) =>
    record('integration.host_grant_changed', {
      ...{ accountId: nid('acc', 1), grantId: nid('ihg', 1), status, actor: 'system' },
    });
  grant('active');
  expect(items()).toEqual([]);
  grant('needs_reauthorize');
  expect(items()).toMatchObject([
    {
      ...{ kind: 'failed', read: false },
      href: `/integrations?integration=github&account=${nid('acc', 1)}`,
      title: { key: 'inbox.host_grant_reauthorize', params: { host: 'mac-mini' } },
    },
  ]);
  grant('revoked');
  expect(items()).toMatchObject([{ read: true }]);
});

it('L25 §5.2: a conversation that a host cut is an item, and one that the user cut is not', () => {
  const cut = (reason: string) =>
    record('host.mirror_state_changed', {
      ...{ sessionId: nid('ses', 1), from: 'live', to: 'detached', reason },
    });
  for (const reason of ['namespace_reset', 'host_removed', 'mode_changed']) cut(reason);
  expect(items()).toEqual([]);
  cut('foreign_id');
  expect(items()).toMatchObject([
    {
      ...{ kind: 'failed', href: `/chat/${nid('cnv', 1)}` },
      title: { key: 'inbox.mirror_detached', params: { host: 'mac-mini' } },
    },
  ]);
});
