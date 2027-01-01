import { afterEach, describe, expect, it } from 'vitest';
import { toKodaError } from '@koda/contracts/errors';
import type { Principal } from '@koda/contracts/principal';
import { refusedHere } from '../../../../test/fixtures/parked-call';
import { createEventStore } from '../../db';
import { migratedTestDb, type MigratedTestDb } from '../../db/testing';
import { createInProcessClient, openTestCore } from '../../api/testing';
import { fakeAgentDirectory, recordingBus, recordingJobs } from '../testing';
import { createConversations } from './service';

/**
 * `conversations.update` from a paired device through the router and interceptor (L06 §3.2,
 * L04 §7): a model change that is a crossing hop waits for a `remote_call` approval (L24
 * §3.4) and writes nothing after a no; one within the connection applies at once.
 */

const DEVICE: Principal = 'device:dev_01JF0000000000000000000000';
const OPENAI = 'prv_01JF000000000000000000000A';
const OLLAMA = 'prv_01JF000000000000000000000B';

let db: MigratedTestDb | undefined;
let core: ReturnType<typeof openTestCore> | undefined;
afterEach(() => {
  core?.close();
  db?.close();
  core = undefined;
  db = undefined;
});

function setup() {
  db = migratedTestDb();
  const directory = fakeAgentDirectory(db.db, db.ids);
  const events = createEventStore({ db: db.db, clock: db.clock, ids: db.ids });
  const engine = createConversations({
    ...db,
    events,
    directory,
    jobs: recordingJobs(),
    bus: recordingBus(),
  }).service;
  core = openTestCore({}, undefined, {
    facades: { conversations: engine },
    guards: {
      scopes: { scopesOf: () => ['read', 'chat', 'manage'] },
      accessLoader: {
        load: (path, input) =>
          Promise.resolve(
            path === 'conversations.update'
              ? engine.updateAccessRow((input as { id: string }).id)
              : undefined,
          ),
      },
    },
  });
  return {
    directory,
    engine,
    local: createInProcessClient(core.core, 'local-desktop', 'desktop-1'),
    phone: createInProcessClient(core.core, DEVICE),
  };
}

async function code(call: Promise<unknown>): Promise<string> {
  try {
    await call;
    return 'ok';
  } catch (error) {
    return toKodaError(error).code;
  }
}

describe('conversations.update model crossing from a device (L06 §3.2, L04 §7)', () => {
  it('moving a conversation on a local model to a billed provider needs the desktop; the same connection does not', async () => {
    const { directory, engine, local, phone } = setup();
    const ada = directory.add('Ada');
    directory.setModel(ada, OLLAMA, `${OLLAMA}:llama3`);
    const id = (await local.conversations.create({ kind: 'dm', agentIds: [ada] })).value.id;

    // The hostile input: send this conversation to another (billed) provider without approval.
    const path = 'conversations.update';
    const billed = { id, modelId: `${OPENAI}:gpt-5`, providerConnectionId: OPENAI };
    await refusedHere(local, path, phone.conversations.update(billed));
    await refusedHere(
      local,
      path,
      phone.conversations.update({ id, providerConnectionId: OPENAI }),
    );
    expect(engine.get(id)).toMatchObject({ modelId: null, providerConnectionId: null, rev: 1 });

    expect(await code(phone.conversations.update({ id, modelId: `${OLLAMA}:qwen3` }))).toBe('ok');
    expect(engine.get(id)?.modelId).toBe(`${OLLAMA}:qwen3`);
    // The desktop may make the crossing change.
    expect(
      await code(
        local.conversations.update({
          id,
          modelId: `${OPENAI}:gpt-5`,
          providerConnectionId: OPENAI,
        }),
      ),
    ).toBe('ok');
  });
});
