import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { EffortLevel } from '@koda/contracts/entities/model';
import { modelLevels } from '../../../../test/fixtures/m12-model-levels';
import { migratedTestDb, type MigratedTestDb } from '../../db/testing';

/**
 * The levels of the models on sale, from the list of the vendor or the program to what the screens
 * and a call read (L04 §5.6, read at the vendors on 2027-01-02). The catalogue is the bundled one.
 */

const FIVE: EffortLevel[] = ['low', 'medium', 'high', 'xhigh', 'max'];
const NO_XHIGH: EffortLevel[] = ['low', 'medium', 'high', 'max'];
const OFF = (levels: EffortLevel[]): EffortLevel[] => ['none', ...levels];

let t: MigratedTestDb;
let models: ReturnType<typeof modelLevels>;
beforeEach(() => {
  t = migratedTestDb();
  models = modelLevels(t);
});
afterEach(async () => {
  await models.close();
  t.close();
});

const listed = (table: Record<string, EffortLevel[]>, defaultEffort: EffortLevel | null = null) =>
  Object.entries(table).map(([slug, efforts]) => ({
    ...{ slug, efforts },
    defaultEffort: efforts.length ? defaultEffort : null,
  }));
const names = (table: object) => Object.keys(table).map((slug) => ({ slug }));

describe('the levels of Claude (L04 §5.6)', () => {
  it('L04 AC 9 with an API key: each model takes what its API takes, and sends exactly that', async () => {
    const table: Record<string, EffortLevel[]> = {
      'claude-fable-5-2': FIVE,
      'claude-opus-5-6': FIVE,
      'claude-opus-5-5': FIVE,
      'claude-opus-5': OFF(FIVE),
      'claude-opus-4-8': OFF(FIVE),
      'claude-opus-4-7': OFF(FIVE),
      'claude-opus-4-6': OFF(NO_XHIGH),
      'claude-opus-4-5': OFF(['low', 'medium', 'high']),
      'claude-sonnet-5-6': FIVE,
      'claude-sonnet-5-5': FIVE,
      'claude-sonnet-5': OFF(FIVE),
      'claude-sonnet-4-6': OFF(NO_XHIGH),
      'claude-haiku-5-5': OFF(FIVE),
      'claude-haiku-4-5': OFF(NO_XHIGH),
    };
    const api = await models.withKey('anthropic', names(table));
    for (const [slug, levels] of Object.entries(table))
      expect(api.levels(slug), slug).toEqual(levels);

    const adaptive = (effort: string) => ({
      anthropic: { effort, thinking: { type: 'adaptive' } },
    });
    const budget = (budgetTokens: number) => ({
      anthropic: { thinking: { type: 'enabled', budgetTokens } },
    });
    for (const level of FIVE)
      expect(api.native('claude-opus-5-6', level).providerOptions).toEqual(adaptive(level));
    expect(api.native('claude-opus-4-6', 'xhigh').providerOptions).toEqual(adaptive('high'));
    // These two think with a budget only, and refuse `adaptive`.
    expect(api.native('claude-opus-4-5', 'high').providerOptions).toEqual(budget(24_000));
    expect(api.native('claude-haiku-4-5', 'low').providerOptions).toEqual(budget(4_096));
    // The level above `max` belongs to another program.
    expect(api.native('claude-opus-5-6', 'ultra')).toMatchObject({ effective: 'max' });
  });

  it('a model that the catalogue does not know has the levels that the vendor lists', async () => {
    const api = await models.withKey('anthropic', [
      { slug: 'claude-next-9', efforts: ['low', 'high'], contextWindow: 1_000_000 },
      { slug: 'claude-plain-9', efforts: [] },
    ]);
    expect(api.levels('claude-next-9')).toEqual(['low', 'high']);
    expect(api.stored('claude-next-9').contextWindow).toBe(1_000_000);
    expect(api.native('claude-next-9', 'high').providerOptions).toEqual({
      anthropic: { effort: 'high', thinking: { type: 'adaptive' } },
    });
    expect(api.levels('claude-plain-9')).toEqual([]);
  });

  it('and the rule of its version when the vendor says nothing', async () => {
    const table: Record<string, EffortLevel[]> = {
      'claude-opus-7': FIVE,
      'claude-sonnet-6-1': FIVE,
      'claude-haiku-6-20270301': FIVE,
      'claude-opus-4-9': FIVE,
      'claude-haiku-4-6': NO_XHIGH,
      'claude-haiku-4-20250101': [],
      'claude-3-5-sonnet-20241022': [],
      'not-a-claude': [],
    };
    const api = await models.withKey('anthropic', names(table));
    for (const [slug, levels] of Object.entries(table))
      expect(api.levels(slug), slug).toEqual(levels);
  });

  it('L05 AC 14 through Claude Code: the levels are those that it lists, passed on by name', async () => {
    const table = {
      opus: FIVE,
      sonnet: FIVE,
      fable: FIVE,
      haiku: FIVE,
      'claude-opus-4-6': NO_XHIGH,
    };
    const cli = await models.withProgram('anthropic', 'claude-cli', listed(table));
    for (const [slug, levels] of Object.entries(table)) {
      expect(cli.levels(slug), slug).toEqual(levels);
      for (const level of levels) expect(cli.native(slug, level).cli).toBe(level);
      expect(cli.stored(slug).defaultEffort).toBe('medium');
    }
    expect(cli.native('opus', 'max').providerOptions).toEqual({});
  });

  it('a Claude Code that does not say keeps the control, and a model without levels has none', async () => {
    const silent = (slug: string) => ({ slug, efforts: null, defaultEffort: null });
    const cli = await models.withProgram('anthropic', 'claude-cli', [
      ...['opus', 'sonnet', 'haiku', 'claude-sonnet-4-6', 'claude-3-haiku'].map(silent),
      ...listed({ 'claude-haiku-4-5': [] }),
    ]);
    for (const slug of ['opus', 'sonnet', 'haiku']) expect(cli.levels(slug), slug).toEqual(FIVE);
    expect(cli.levels('claude-sonnet-4-6')).toEqual(NO_XHIGH);
    expect(cli.levels('claude-3-haiku')).toEqual([]);
    expect(cli.levels('claude-haiku-4-5')).toEqual([]);
  });

  it('a connection that was synced before gains the levels at its next sync', async () => {
    const before = listed({ opus: [] });
    const cli = await models.withProgram('anthropic', 'claude-cli', before);
    expect(cli.levels('opus')).toEqual([]);
    cli.state.listing = listed({ opus: FIVE });
    expect((await cli.sync()).value).toMatchObject({ added: 0, updated: 1 });
    expect(cli.levels('opus')).toEqual(FIVE);
  });
});

describe('the levels of GPT (L04 §5.6)', () => {
  const ULTRA: EffortLevel[] = [...FIVE, 'ultra'];

  it('L04 AC 9 with an API key: each model takes what its API takes, and never ultra', async () => {
    const table: Record<string, EffortLevel[]> = {
      'gpt-6.3-astra': FIVE,
      'gpt-6.2-astra': FIVE,
      'gpt-6.2-sol': FIVE,
      'gpt-6.1-sol': FIVE,
      'gpt-6.1-terra': OFF(FIVE),
      'gpt-6-astra': FIVE,
      'gpt-6-sol': OFF(FIVE),
      'gpt-6-luna': OFF(FIVE),
      'gpt-5.6-sol': OFF(FIVE),
      'gpt-5.5': OFF(['low', 'medium', 'high', 'xhigh']),
    };
    const api = await models.withKey('openai', names(table));
    for (const [slug, levels] of Object.entries(table)) {
      expect(api.levels(slug), slug).toEqual(levels);
      for (const level of levels)
        expect(api.native(slug, level).providerOptions).toEqual({
          openai: { reasoningEffort: level },
        });
      const top = levels.at(-1);
      expect(api.native(slug, 'ultra')).toMatchObject({ effective: top, adjusted: true });
      expect(api.resolve(slug, 'ultra')).toBe(top);
    }
  });

  it('L05 AC 14 through Codex: ultra is there where Codex lists it, also for a model the API has', async () => {
    const table: Record<string, EffortLevel[]> = {
      'gpt-6.3-astra': ULTRA,
      'gpt-6.2-astra': ULTRA,
      'gpt-6.2-sol': ULTRA,
      'gpt-6.1-sol': ULTRA,
      'gpt-6.1-terra': ULTRA,
      'gpt-6-astra': ULTRA,
      'gpt-6-sol': ULTRA,
      'gpt-5.6-sol': ULTRA,
      'gpt-5.6-terra': ULTRA,
      'gpt-6-luna': FIVE,
      'gpt-5.6-luna': FIVE,
      'gpt-5.5': ['low', 'medium', 'high', 'xhigh'],
      'gpt-later': ULTRA,
    };
    const cli = await models.withProgram('openai', 'codex', listed(table, 'low'));
    for (const [slug, levels] of Object.entries(table)) {
      expect(cli.levels(slug), slug).toEqual(levels);
      for (const level of levels) expect(cli.native(slug, level).cli).toBe(level);
      expect(cli.stored(slug).defaultEffort).toBe('low');
    }
    expect(cli.resolve('gpt-6.2-sol', 'ultra')).toBe('ultra');
    expect(cli.resolve('gpt-5.5', 'ultra')).toBe('xhigh');
  });

  it('no other level ever turns into ultra, which starts helpers by itself', async () => {
    const cli = await models.withProgram(
      'openai',
      'codex',
      listed({ x: ['low', 'high', 'ultra'] }, 'low'),
    );
    expect(cli.resolve('x', 'max')).toBe('high');
    expect(cli.resolve('x', 'ultra')).toBe('ultra');
  });
});
