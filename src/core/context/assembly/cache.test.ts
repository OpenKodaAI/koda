import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migratedTestDb, seedSession, type MigratedTestDb } from '../../db/testing';
import { createContext } from '../index';
import type { AssembledTurn, ContextRun, PromptMessage } from '../ports';
import { fakeRun, fakeWorld, testProfile, type FakeWorld } from '../testing';
import { MAX_BREAKPOINTS, cacheFamilyOf, placeCache } from './cache';

/**
 * L07 §5.9 per adapter: the same session assembled for an `explicit` (Anthropic), an `automatic`
 * (OpenAI, Google implicit) and a `none` profile. The section order is the same for each (AC 3);
 * only the cache parameters differ.
 */

function cacheMarks(messages: readonly PromptMessage[], namespace = 'anthropic') {
  return messages.flatMap((m, index) => {
    const options = m.providerOptions?.[namespace];
    return options ? [{ index, role: m.role, cacheControl: options['cacheControl'] }] : [];
  });
}

const strip = (messages: readonly PromptMessage[]) =>
  messages.map((m) => {
    const { providerOptions: _p, ...rest } = m;
    return rest;
  });

describe('prompt caching (L07 §5.9)', () => {
  let t: MigratedTestDb;
  let world: FakeWorld;
  let seed: ReturnType<typeof seedSession>;
  beforeEach(() => {
    t = migratedTestDb();
    seed = seedSession(t.db, t.ids);
    world = fakeWorld(seed);
    world.handoff.summary = 'summary of the predecessor';
    world.env.projectInstructions = { file: 'AGENTS.md', text: 'Rules.' };
  });
  afterEach(() => t.close());

  async function assembleFor(brand: string, profile = testProfile()): Promise<AssembledTurn> {
    world.profile.current = profile;
    const ctx = createContext({
      db: t.db,
      clock: t.clock,
      conversations: { get: () => undefined },
    });
    const older = fakeRun(t.ids, seed, { providerBrand: brand });
    const run: ContextRun = fakeRun(t.ids, seed, { providerBrand: brand });
    world.history.splice(0, world.history.length);
    world.history.push(
      {
        kind: 'user',
        messageId: 'msg_01JM0CK0000000000000000001',
        triggeredRunId: older.runId,
        text: 'first question',
        authorLabel: null,
        deliveredBy: null,
        status: 'complete',
        branch: 'current',
      },
      {
        kind: 'assistant',
        messageId: 'msg_01JM0CK0000000000000000002',
        runId: older.runId,
        text: 'first answer',
        reasoning: { text: 'thinking…', providerBrand: 'anthropic' },
        toolCalls: [],
        status: 'complete',
        branch: 'current',
      },
      {
        kind: 'user',
        messageId: 'msg_01JM0CK0000000000000000003',
        triggeredRunId: run.runId,
        text: 'second question',
        authorLabel: null,
        deliveredBy: null,
        status: 'complete',
        branch: 'current',
      },
    );
    world.runs.set(run.runId, run);
    return ctx.assembler(world.ports).assemble(run.runId, t.ids.next('stp'));
  }

  it('L07 AC 25: with an Anthropic fake, BP1 carries TTL 1h when the profile lists it, and at most 4 breakpoints are sent', async () => {
    const turn = await assembleFor('anthropic');
    const marks = cacheMarks(turn.request.messages);
    expect(turn.request.breakpoints).toBe(4);
    expect(marks).toHaveLength(4);
    const systemCount = turn.request.messages.filter((m) => m.role === 'system').length;
    // BP1 on the last system message (sections 1–9), BP2 on the preamble, BP3 on the previous
    // turn's last message, BP4 on the last message.
    expect(marks.map((m) => m.index)).toEqual([
      systemCount - 1,
      systemCount,
      turn.request.messages.length - 2,
      turn.request.messages.length - 1,
    ]);
    expect(marks.map((m) => m.cacheControl)).toEqual([
      { type: 'ephemeral', ttl: '1h' },
      { type: 'ephemeral', ttl: '5m' },
      { type: 'ephemeral', ttl: '5m' },
      { type: 'ephemeral', ttl: '5m' },
    ]);
    expect(turn.request.providerOptions).toEqual({});

    const short = await assembleFor('anthropic', testProfile({ cacheTtls: ['5m'] }));
    expect(cacheMarks(short.request.messages)[0]?.cacheControl).toEqual({
      type: 'ephemeral',
      ttl: '5m',
    });
  });

  it('L07 AC 25: never more than 4 breakpoints, whatever the placement asks', () => {
    const messages: PromptMessage[] = Array.from({ length: 8 }, () => ({
      role: 'system',
      content: 'x',
    }));
    const result = placeCache({
      messages,
      placement: { bp1: 1, bp2: 2, bp3: 3 },
      profile: { promptCaching: 'explicit', cacheTtls: ['5m'] },
      providerBrand: 'anthropic',
      agentId: 'agt_1',
      prefixHash: 'f'.repeat(64),
    });
    expect(result.breakpoints).toBeLessThanOrEqual(MAX_BREAKPOINTS);
    expect(cacheMarks(result.messages)).toHaveLength(4);
    // Coinciding marks collapse into one.
    const same = placeCache({
      messages: messages.slice(0, 2),
      placement: { bp1: 1, bp2: -1, bp3: -1 },
      profile: { promptCaching: 'explicit', cacheTtls: ['5m', '1h'] },
      providerBrand: 'anthropic',
      agentId: 'agt_1',
      prefixHash: 'f'.repeat(64),
    });
    expect(same.breakpoints).toBe(1);
    expect(cacheMarks(same.messages)[0]?.cacheControl).toEqual({ type: 'ephemeral', ttl: '1h' });
  });

  it('L07 AC 3: each adapter gets the §5.1 order; OpenAI gets a prompt cache key, Google and none get no cache parameters', async () => {
    const anthropic = await assembleFor('anthropic');
    const openai = await assembleFor(
      'openai',
      testProfile({ promptCaching: 'automatic', cacheTtls: [] }),
    );
    const google = await assembleFor(
      'google',
      testProfile({ promptCaching: 'automatic', cacheTtls: [] }),
    );
    const none = await assembleFor('custom', testProfile({ promptCaching: 'none', cacheTtls: [] }));

    const roles = (turn: AssembledTurn) => turn.request.messages.map((m) => m.role);
    const expected = ['system', 'system', 'system', 'system', 'user', 'user', 'assistant', 'user'];
    for (const turn of [anthropic, openai, google, none]) expect(roles(turn)).toEqual(expected);

    expect(openai.request.providerOptions).toEqual({
      openai: { promptCacheKey: `${seed.agentId}:${openai.request.prefixHash.slice(0, 16)}` },
    });
    for (const turn of [openai, google, none]) {
      expect(cacheMarks(turn.request.messages)).toEqual([]);
      expect(turn.request.breakpoints).toBe(0);
    }
    expect(google.request.providerOptions).toEqual({});
    expect(none.request.providerOptions).toEqual({});
    // Reasoning from another provider is dropped (L07 §5.1 history conversion).
    expect(JSON.stringify(anthropic.request.messages)).toContain('thinking…');
    expect(JSON.stringify(openai.request.messages)).not.toContain('thinking…');
    // The same bytes apart from cache markers and the dropped reasoning.
    expect(strip(google.request.messages)).toEqual(strip(none.request.messages));
  });

  it('the cache key depends only on sections 1–9', async () => {
    const a = await assembleFor(
      'openai',
      testProfile({ promptCaching: 'automatic', cacheTtls: [] }),
    );
    world.handoff.summary = 'a different preamble';
    const b = await assembleFor(
      'openai',
      testProfile({ promptCaching: 'automatic', cacheTtls: [] }),
    );
    expect(b.request.prefixHash).toBe(a.request.prefixHash);
    world.agent.instructions = 'Different instructions.';
    const c = await assembleFor(
      'openai',
      testProfile({ promptCaching: 'automatic', cacheTtls: [] }),
    );
    expect(c.request.prefixHash).not.toBe(a.request.prefixHash);
  });

  describe('X2: breakpoint placement per provider family', () => {
    it('L07 AC 25: OpenRouter gets the same four breakpoints in its own namespace, none under anthropic', async () => {
      const anthropic = await assembleFor('anthropic');
      const openrouter = await assembleFor('openrouter');
      expect(openrouter.request.breakpoints).toBe(4);
      expect(cacheMarks(openrouter.request.messages)).toEqual([]);
      const marks = cacheMarks(openrouter.request.messages, 'openrouter');
      expect(marks.map((m) => m.index)).toEqual(
        cacheMarks(anthropic.request.messages).map((m) => m.index),
      );
      expect(marks[0]?.cacheControl).toEqual({ type: 'ephemeral', ttl: '1h' });
      expect(openrouter.request.providerOptions).toEqual({});
    });

    it('an explicit profile on a brand whose adapter reads no marker sends none and counts 0', async () => {
      for (const brand of ['mistral', 'custom', 'ollama', 'google', 'xai']) {
        const turn = await assembleFor(brand);
        expect(turn.request.breakpoints).toBe(0);
        expect(JSON.stringify(turn.request.messages)).not.toContain('cacheControl');
        expect(turn.request.providerOptions).toEqual({});
      }
    });

    it('the fake brand stands in for Anthropic; automatic caching keys only OpenAI', () => {
      expect(cacheFamilyOf('fake', 'explicit')).toEqual({
        kind: 'markers',
        namespace: 'anthropic',
      });
      expect(cacheFamilyOf('openai', 'automatic')).toEqual({
        kind: 'cache-key',
        namespace: 'openai',
      });
      for (const brand of ['deepseek', 'google', 'openrouter', 'xai']) {
        expect(cacheFamilyOf(brand, 'automatic')).toEqual({ kind: 'none' });
      }
      expect(cacheFamilyOf('anthropic', 'none')).toEqual({ kind: 'none' });
    });
  });
});
