import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { KodaError } from '../kernel';
import { LOCAL, agentsHarness, validForm, type AgentsHarness } from './testing';

/**
 * Names and folders chosen before an `await` are chosen again under the write lock (L10 §5.1,
 * §5.2, §5.5): concurrent calls never share a folder, and a repeated `createTeam` stays idempotent.
 */

let h: AgentsHarness;
afterEach(() => h.close());

async function codeOf(call: Promise<unknown>): Promise<string> {
  try {
    await call;
    return 'ok';
  } catch (error) {
    return error instanceof KodaError ? error.code : String(error);
  }
}

describe('concurrent agent writes', () => {
  it('two concurrent creates with the same slug get different folders', async () => {
    h = agentsHarness();
    const [a, b] = await Promise.all([
      h.service.create({ form: validForm({ name: 'Data Bot' }) }, LOCAL),
      h.service.create({ form: validForm({ name: 'Data-Bot' }) }, LOCAL),
    ]);
    const root = join(h.home, 'Koda', 'agents');
    expect([a.value.storage.outputDir, b.value.storage.outputDir].sort()).toEqual([
      join(root, 'data-bot'),
      join(root, 'data-bot-2'),
    ]);
  });

  it('two concurrent duplicates get different names and folders', async () => {
    h = agentsHarness();
    const { value: source } = await h.service.create({ form: validForm({ name: 'Rune' }) }, LOCAL);
    const [a, b] = await Promise.all([
      h.service.duplicate({ id: source.id }, LOCAL),
      h.service.duplicate({ id: source.id }, LOCAL),
    ]);
    expect([a.value.name, b.value.name].sort()).toEqual(['Rune copy', 'Rune copy 2']);
    expect(a.value.storage.outputDir).not.toBe(b.value.storage.outputDir);
  });

  it('a repeated createTeam of one run while the first is in flight is idempotent', async () => {
    h = agentsHarness();
    const input = {
      starters: [{ id: 'lead' as const, name: 'Nova', role: 'Lead' }],
      idempotencyKey: '01JF0000000000000000000AAD',
    };
    const [a, b] = await Promise.all([
      h.service.createTeam(input, LOCAL),
      h.service.createTeam(input, LOCAL),
    ]);
    expect(b.value.map((x) => x.id)).toEqual(a.value.map((x) => x.id));
    expect(
      (await h.service.list({ state: 'active', limit: 200 }, 'local-desktop')).items,
    ).toHaveLength(1);
  });

  it('two concurrent updates to the same output folder: the second is refused', async () => {
    h = agentsHarness();
    const { value: a } = await h.service.create({ form: validForm({ name: 'Ada' }) }, LOCAL);
    const { value: b } = await h.service.create({ form: validForm({ name: 'Bob' }) }, LOCAL);
    const patch = { storage: { outputDir: '~/Koda/shared' } };
    const codes = await Promise.all([
      codeOf(h.service.update({ id: a.id, rev: 1, patch }, LOCAL)),
      codeOf(h.service.update({ id: b.id, rev: 1, patch }, LOCAL)),
    ]);
    expect(codes.sort()).toEqual(['ok', 'storage.invalid_dir']);
  });
});
