import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createEventStore } from '../../db';
import { migratedTestDb, type MigratedTestDb } from '../../db/testing';
import { KodaError } from '../../kernel';
import type { ModelCheck } from '../ports';
import { fakeAgentDirectory, recordingBus, recordingJobs } from '../testing';
import { createConversations } from './service';

/** `conversations.update` and L04's `ModelCheck` (L06 §3 error row, L04 §6 `model.unavailable`). */

const OPENAI = 'prv_01JF000000000000000000000A';
const ANTHROPIC = 'prv_01JF000000000000000000000C';
const GPT = `${OPENAI}:gpt-5`;
const GONE = `${OPENAI}:gpt-4`;

let t: MigratedTestDb;
let checked: [string, string | null][];
let engine: ReturnType<typeof createConversations>['service'];
let directory: ReturnType<typeof fakeAgentDirectory>;

/** Serves GPT on OpenAI only; knows the OpenAI and Anthropic connections. */
const models: ModelCheck = {
  isAvailable(modelId, connectionId) {
    checked.push([modelId, connectionId]);
    return modelId === GPT && (connectionId === null || connectionId === OPENAI);
  },
  hasConnection: (connectionId) => connectionId === OPENAI || connectionId === ANTHROPIC,
};
const UNKNOWN = 'prv_01JF000000000000000000000Z';

function open(withCheck: boolean) {
  directory = fakeAgentDirectory(t.db, t.ids);
  const events = createEventStore({ db: t.db, clock: t.clock, ids: t.ids });
  const deps = { ...t, events, directory, jobs: recordingJobs(), bus: recordingBus() };
  engine = createConversations(withCheck ? { ...deps, models } : deps).service;
}

beforeEach(() => {
  t = migratedTestDb();
  checked = [];
});
afterEach(() => t.close());

function refused(fn: () => unknown): KodaError {
  try {
    fn();
  } catch (error) {
    if (error instanceof KodaError) return error;
    throw error;
  }
  throw new Error('expected model.unavailable');
}

describe('conversations.update model.unavailable (L06 §3)', () => {
  it('refuses a model L04 cannot serve and writes nothing; a servable one is stored', () => {
    open(true);
    const dm = engine.openDm(directory.add('Ada')).conversation;
    const error = refused(() => engine.update({ id: dm.id, modelId: GONE }, 'local-desktop'));
    expect(error.code).toBe('model.unavailable');
    expect(engine.get(dm.id)).toMatchObject({ modelId: null, rev: 1 });

    const wrongConnection = refused(() =>
      engine.update({ id: dm.id, modelId: GPT, providerConnectionId: ANTHROPIC }, 'local-desktop'),
    );
    expect(wrongConnection.code).toBe('model.unavailable');

    const ok = engine.update(
      { id: dm.id, modelId: GPT, providerConnectionId: OPENAI },
      'local-desktop',
    );
    expect(ok.value).toMatchObject({ modelId: GPT, providerConnectionId: OPENAI });
    // Repeating the stored model is no change and asks nothing; clearing resets to the lead's.
    const asked = checked.length;
    engine.update({ id: dm.id, modelId: GPT }, 'local-desktop');
    expect(checked).toHaveLength(asked);
    expect(engine.update({ id: dm.id, modelId: null }, 'local-desktop').value.modelId).toBeNull();
    expect(checked).toHaveLength(asked);
  });

  it('a connection change alone is checked against the stored model', () => {
    open(true);
    const dm = engine.openDm(directory.add('Ada')).conversation;
    engine.update({ id: dm.id, modelId: GPT }, 'local-desktop');
    const error = refused(() =>
      engine.update({ id: dm.id, providerConnectionId: ANTHROPIC }, 'local-desktop'),
    );
    expect(error.code).toBe('model.unavailable');
    expect(checked.at(-1)).toEqual([GPT, ANTHROPIC]);
  });

  it('a connection change with no model in force must name a connection L04 knows', () => {
    open(true);
    const dm = engine.openDm(directory.add('Ada')).conversation;
    const error = refused(() =>
      engine.update({ id: dm.id, providerConnectionId: UNKNOWN }, 'local-desktop'),
    );
    expect(error.code).toBe('model.unavailable');
    expect(engine.get(dm.id)).toMatchObject({ providerConnectionId: null, rev: 1 });
    const ok = engine.update({ id: dm.id, providerConnectionId: ANTHROPIC }, 'local-desktop');
    expect(ok.value.providerConnectionId).toBe(ANTHROPIC);
    expect(
      engine.update({ id: dm.id, providerConnectionId: null }, 'local-desktop').value,
    ).toMatchObject({ providerConnectionId: null });
  });

  it('the access row names the connection of the model in force and of the lead agent', () => {
    open(true);
    const ada = directory.add('Ada');
    directory.setModel(ada, ANTHROPIC, `${ANTHROPIC}:opus`);
    const dm = engine.openDm(ada).conversation;
    expect(engine.updateAccessRow(dm.id)).toMatchObject({
      modelConnectionId: ANTHROPIC,
      inheritedModelConnectionId: ANTHROPIC,
    });
    engine.update({ id: dm.id, modelId: GPT }, 'local-desktop');
    expect(engine.updateAccessRow(dm.id)).toMatchObject({
      modelConnectionId: OPENAI,
      inheritedModelConnectionId: ANTHROPIC,
    });
    directory.setModel(ada, null, null);
    engine.update({ id: dm.id, modelId: null }, 'local-desktop');
    expect(engine.updateAccessRow(dm.id)).toMatchObject({
      modelConnectionId: null,
      inheritedModelConnectionId: null,
    });
  });

  it('without L04 composed nothing is checked (the M1 behaviour)', () => {
    open(false);
    const dm = engine.openDm(directory.add('Ada')).conversation;
    expect(engine.update({ id: dm.id, modelId: GONE }, 'local-desktop').value.modelId).toBe(GONE);
  });
});
