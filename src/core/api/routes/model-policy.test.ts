import { refusedHere } from '../../../../test/fixtures/parked-call';
import { afterEach, describe, expect, it } from 'vitest';
import { toKodaError } from '@koda/contracts/errors';
import type { Principal } from '@koda/contracts/principal';
import { createEventStore } from '../../db';
import {
  createModelPolicy,
  type DirectoryModel,
  type ModelPolicyModule,
  type PolicyDirectory,
} from '../../model-policy';
import { createInProcessClient } from '../client';
import { modelPolicyFacade } from '../compose/model-policy';
import type { ModelPolicyFacade } from './model-policy';
import { openTestCore } from '../testing';

/** The five `providers.*` procedures of package C through the composed Core and the interceptor. */

const DEVICE: Principal = 'device:dev_01JF0000000000000000000000';
const OPENAI = 'prv_01JF000000000000000000000A';
const ANTHROPIC = 'prv_01JF000000000000000000000C';
const GPT = `${OPENAI}:gpt-5`;
const MINI = `${OPENAI}:gpt-5-mini`;
const OPUS = `${ANTHROPIC}:opus`;

let t: ReturnType<typeof openTestCore> | undefined;
afterEach(() => t?.close());

async function failure(call: Promise<unknown>) {
  try {
    await call;
  } catch (error) {
    return toKodaError(error);
  }
  throw new Error('expected a failure');
}

/** Two connected API-key connections with three chat models (package B's directory, faked). */
function directory(): PolicyDirectory {
  const models = new Map<string, DirectoryModel>(
    [GPT, MINI, OPUS].map((id) => [
      id,
      {
        id,
        connectionId: id.slice(0, id.indexOf(':')),
        kind: 'chat',
        tier: 'flagship',
        runtime: 'native',
        enabled: true,
        available: true,
      },
    ]),
  );
  const connections = [OPENAI, ANTHROPIC].map((id) => ({
    id,
    status: 'connected' as const,
    defaultCredentialId: null,
    source: 'api' as const,
  }));
  return {
    connections: () => connections,
    connection: (id) => connections.find((c) => c.id === id),
    model: (id) => models.get(id),
    models: (id) => [...models.values()].filter((m) => m.connectionId === id),
    credential: () => undefined,
  };
}

/**
 * A Core whose model-policy has providers' directory: the facade and the access loader are built
 * over the opened Core's database, after `openTestCore` (compose has no directory before B lands).
 */
function coreWithDirectory() {
  const built: { module?: ModelPolicyModule } = {};
  const get = () => {
    if (!built.module) throw new Error('model-policy not built');
    return built.module;
  };
  const facade: ModelPolicyFacade = {
    defaults: (i, c) => modelPolicyFacade(get()).defaults(i, c),
    modelUsage: (i, c) => modelPolicyFacade(get()).modelUsage(i, c),
    setDefault: (i, c) => modelPolicyFacade(get()).setDefault(i, c),
    setFallback: (i, c) => modelPolicyFacade(get()).setFallback(i, c),
    setDefaultEffort: (i, c) => modelPolicyFacade(get()).setDefaultEffort(i, c),
  };
  t = openTestCore({}, undefined, {
    facades: { modelPolicy: facade },
    guards: {
      scopes: { scopesOf: () => ['read', 'manage'] },
      accessLoader: {
        load: (path, input) =>
          Promise.resolve(
            path === 'providers.setDefault' ? get().accessLoader.load(input) : undefined,
          ),
      },
    },
  });
  const { db, feed, ports } = t.core;
  built.module = createModelPolicy({
    db,
    feed,
    events: createEventStore({ db, clock: ports.clock, ids: ports.ids }),
    clock: ports.clock,
    directory: directory(),
    agents: { get: () => undefined, referencing: () => [] },
  });
  return { local: createInProcessClient(t.core), device: createInProcessClient(t.core, DEVICE) };
}

describe('model-policy over RPC (composed Core, providers not yet composed)', () => {
  it('serves and advertises the five procedures; defaults answer from the seeded row', async () => {
    t = openTestCore();
    const local = createInProcessClient(t.core);
    const { hello } = await local.system.boot({});
    for (const path of [
      'defaults',
      'modelUsage',
      'setDefault',
      'setFallback',
      'setDefaultEffort',
    ]) {
      expect(hello.capabilities).toContain(`providers.${path}@0.3`);
    }
    expect(await local.providers.defaults({})).toEqual({
      chat: null,
      coding: null,
      fast: null,
      title: null,
      fallback: { modelId: null, enabled: true, allowCrossing: false },
      effort: 'medium',
    });
    const effort = await local.providers.setDefaultEffort({ effort: 'high' });
    expect(effort.value.effort).toBe('high');
    expect(effort.changeSeq).toBeGreaterThan(0);
    const fallback = await local.providers.setFallback({
      modelId: null,
      enabled: false,
      allowCrossing: true,
    });
    expect(fallback.value.fallback).toEqual({ modelId: null, enabled: false, allowCrossing: true });
    // No model is known before providers is composed.
    expect((await failure(local.providers.setDefault({ role: 'chat', modelId: GPT }))).code).toBe(
      'model.unavailable',
    );
    expect((await failure(local.providers.modelUsage({ modelId: GPT }))).code).toBe(
      'provider.model_not_found',
    );
    // `null` clears only `fast`/`title` (contract refinement).
    expect((await failure(local.providers.setDefault({ role: 'chat', modelId: null }))).code).toBe(
      'rpc.invalid_input',
    );
    expect((await local.providers.setDefault({ role: 'title', modelId: null })).value.title).toBe(
      null,
    );
  });

  it('a device may change the effort but not the fallback (local-only consent)', async () => {
    t = openTestCore({}, undefined, { guards: { scopes: { scopesOf: () => ['read', 'manage'] } } });
    const device = createInProcessClient(t.core, DEVICE);
    expect((await device.providers.setDefaultEffort({ effort: 'low' })).value.effort).toBe('low');
    const error = await failure(device.providers.setFallback({ modelId: null, enabled: true }));
    expect(error).toMatchObject({
      code: 'rpc.forbidden',
      messageRef: { params: { reason: 'local_only' } },
    });
  });
});

describe('providers.setDefault access from a device (L04 §3, §7)', () => {
  it('L04 AC 38 (unit half): setDefault for title from a device is rpc.forbidden', async () => {
    const { local, device } = coreWithDirectory();
    const error = await failure(device.providers.setDefault({ role: 'title', modelId: GPT }));
    expect(error).toMatchObject({
      code: 'rpc.forbidden',
      messageRef: { params: { reason: 'local_only' } },
    });
    expect((await local.providers.setDefault({ role: 'title', modelId: GPT })).value.title).toBe(
      GPT,
    );
  });

  it('L04 AC 41 (classification half): chat to another connection waits for approval and writes nothing; within the connection it applies at once', async () => {
    const { local, device } = coreWithDirectory();
    await local.providers.setDefault({ role: 'chat', modelId: GPT });
    const path = 'providers.setDefault';
    await refusedHere(local, path, device.providers.setDefault({ role: 'chat', modelId: OPUS }));
    expect((await local.providers.defaults({})).chat).toBe(GPT);
    const same = await device.providers.setDefault({ role: 'chat', modelId: MINI });
    expect(same.value.chat).toBe(MINI);
    // No stored coding default: the hop is measured from what coding resolves to now, the chat
    // default (L04 §3), so going to another connection still waits for approval.
    await refusedHere(local, path, device.providers.setDefault({ role: 'coding', modelId: OPUS }));
    expect((await device.providers.setDefault({ role: 'coding', modelId: GPT })).value.coding).toBe(
      GPT,
    );
  });
});
