import { afterEach, describe, expect, it } from 'vitest';
import { toKodaError } from '@koda/contracts/errors';
import type { DeviceScope } from '@koda/contracts/procedure-meta';
import type { Principal } from '@koda/contracts/principal';
import type { Id } from '@koda/contracts/ids';
import { createEventStore, type Db } from '../../db';
import { migratedTestDb, type MigratedTestDb } from '../../db/testing';
import { createConversations, noJobs, type DirectoryAgent } from '../../engine';
import type { IdGenerator } from '../../kernel';
import { createInProcessClient } from '../client';
import type { RpcGuards } from '../ports';
import { openTestCore } from '../testing';

/**
 * `conversations.*` through the router and interceptor. The test Core's own engine has no agent
 * directory yet (P4), so these tests serve the procedures from an engine on its own temp database
 * with a fake directory, injected as the facade.
 */

const DEVICE: Principal = 'device:dev_01JF0000000000000000000000';

/** P4's `AgentDirectory`, faked: an `agents` row (the conversations FK needs it) per agent. */
function fakeDirectory(db: Db, ids: IdGenerator) {
  const agents = new Map<string, DirectoryAgent>();
  return {
    get: (id: string) => agents.get(id),
    add(name: string, permissionMode: DirectoryAgent['permissionMode'] = 'ask'): Id<'agt'> {
      const id = ids.next('agt');
      db.write((tx) =>
        tx.conn
          .prepare(
            `insert into agents (id, name, name_key, role, mascot_seed, mascot_shape, mascot_hue,
               output_dir, perm_mode, sort_key, created_at, updated_at)
             values (?, ?, ?, 'Writer', 's', 'bean', 'fog', '/out', ?, ?, 0, 0)`,
          )
          .run(id, name, name.toLowerCase(), permissionMode, agents.size + 1),
      );
      agents.set(id, { id, name, permissionMode });
      return id;
    },
  };
}

let db: MigratedTestDb | undefined;
let core: ReturnType<typeof openTestCore> | undefined;
afterEach(() => {
  core?.close();
  db?.close();
});

function setup(scopes: DeviceScope[] = ['read', 'chat']) {
  db = migratedTestDb();
  const directory = fakeDirectory(db.db, db.ids);
  const events = createEventStore({ db: db.db, clock: db.clock, ids: db.ids });
  const engine = createConversations({
    ...db,
    events,
    directory,
    jobs: noJobs,
    bus: { emit: () => undefined },
  }).service;
  const guards: Partial<RpcGuards> = {
    scopes: { scopesOf: () => scopes },
    // What P1's access loader does for this path: the owner's stored row (L01 §3.2).
    accessLoader: {
      load: (path, input) =>
        Promise.resolve(
          path === 'conversations.update'
            ? engine.updateAccessRow((input as { id: string }).id)
            : undefined,
        ),
    },
  };
  const opened = openTestCore({}, undefined, { facades: { conversations: engine }, guards });
  core = opened;
  const local = createInProcessClient(opened.core, 'local-desktop', 'desktop-1');
  return { directory, local, client: (p: Principal) => createInProcessClient(opened.core, p) };
}

async function code(call: Promise<unknown>): Promise<string> {
  try {
    await call;
    return 'ok';
  } catch (error) {
    return toKodaError(error).code;
  }
}

describe('conversations.* over RPC (L06 §3)', () => {
  it('serves create, get, list and the status commands', async () => {
    const { directory, local } = setup();
    const ada = directory.add('Ada');
    const created = await local.conversations.create({ kind: 'dm', agentIds: [ada] });
    const id = created.value.id;
    await expect(local.conversations.get({ id })).resolves.toEqual({
      conversation: created.value,
      runs: [],
    });
    expect((await local.conversations.list({})).items.map((c) => c.id)).toEqual([id]);
    expect(await code(local.conversations.create({ kind: 'channel', agentIds: [ada] }))).toBe(
      'conversation.kind_unsupported',
    );
    expect(await code(local.conversations.finish({ id }))).toBe('conversation.kind_unsupported');
    expect((await local.conversations.archive({ id })).value.status).toBe('archived');
    expect((await local.conversations.reopen({ id })).value.status).toBe('active');
    expect(await code(local.conversations.update({ id }))).toBe('rpc.invalid_input');
    expect(await code(local.conversations.update({ id, autoCompact: 0.42 }))).toBe(
      'rpc.invalid_input',
    );
    await expect(local.conversations.delete({ id })).resolves.toMatchObject({
      value: { ok: true },
    });
    expect(await code(local.conversations.get({ id }))).toBe('conversation.not_found');
  });

  it('L06 AC 26: markRead from one client clears the count for all', async () => {
    const { directory, local, client } = setup();
    const id = (await local.conversations.create({ kind: 'dm', agentIds: [directory.add('A')] }))
      .value.id;
    const phone = client(DEVICE);
    await phone.conversations.markUnread({ id });
    expect((await local.conversations.get({ id })).conversation.unread).toBe(1);
    await expect(local.conversations.markRead({ id })).resolves.toMatchObject({
      value: { unread: 0 },
    });
    expect((await phone.conversations.get({ id })).conversation.unread).toBe(0);
    expect((await phone.conversations.list({})).items[0]?.unread).toBe(0);
  });

  it('L06 AC 31: a device gets rpc.forbidden for delete and for raising permissionMode', async () => {
    const { directory, local, client } = setup(['read', 'chat', 'manage']);
    const id = (
      await local.conversations.create({ kind: 'dm', agentIds: [directory.add('Ada', 'ask')] })
    ).value.id;
    const phone = client(DEVICE);
    expect(await code(phone.conversations.delete({ id }))).toBe('rpc.forbidden');
    expect(await code(phone.conversations.update({ id, permissionMode: 'full-access' }))).toBe(
      'rpc.forbidden',
    );
    // Narrowing, keeping the mode, or touching other fields stays allowed.
    expect(await code(phone.conversations.update({ id, permissionMode: 'plan' }))).toBe('ok');
    expect(await code(phone.conversations.update({ id, title: 'From the phone' }))).toBe('ok');
    // Resetting to the lead's wider mode is a raise too.
    expect(await code(phone.conversations.update({ id, permissionMode: null }))).toBe(
      'rpc.forbidden',
    );
    expect(await code(local.conversations.update({ id, permissionMode: 'full-access' }))).toBe(
      'ok',
    );
    expect(await code(local.conversations.delete({ id }))).toBe('ok');
  });
});
