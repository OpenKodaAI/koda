import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SECURE_FORM_TTL_MS } from '@koda/contracts/entities/vault';
import { migratedTestDb, type MigratedTestDb } from '../db/testing';
import type { Secrets } from './create-secrets';
import { secretsHarness } from './test-harness';

const P = 'local-desktop' as const;
const CODE = '481 516 2342';

let t: MigratedTestDb;
let s: Secrets;
beforeEach(() => {
  t = migratedTestDb();
  // The vault was never set up: a question needs none.
  s = secretsHarness(t);
});
afterEach(() => {
  s.close();
  t.close();
});

const ask = () =>
  s.questions.ask({
    clientId: 'window-1',
    target: { kind: 'host', id: 'hst_a' },
    purposeKey: 'secure_form.purpose.host_question',
    fields: [
      { name: 'answer1', label: 'Password:', echo: false },
      { name: 'answer2', label: 'Code:', echo: true },
    ],
  });
const submit = (requestId: ReturnType<typeof ask>['id'], clientId = 'window-1') =>
  s.api.submitForm({ requestId, values: { answer2: CODE } }, P, clientId);

describe('L03 §5.4: a question whose answer is not kept', () => {
  it('gives the answer to the asker, once, and writes it nowhere', async () => {
    const question = ask();
    await expect(submit(question.id, 'window-2')).rejects.toMatchObject({
      code: 'secure_form.not_found',
    });
    expect(await submit(question.id)).toMatchObject({ value: { refs: {} } });
    // An answer that was left empty is absent. What it means is for the asker to say.
    expect(await question.answer).toEqual({ answer2: CODE });
    await expect(submit(question.id)).rejects.toMatchObject({ code: 'secure_form.answered' });
    expect(t.db.conn.prepare('select count(*) from secrets').pluck().get()).toBe(0);
    const row = JSON.stringify(t.db.conn.prepare('select * from secure_forms').all());
    expect(row).not.toContain(CODE);
  });

  it('ends when the person closes it, the asker leaves or its time passes', async () => {
    const closed = ask();
    await s.api.cancelForm({ requestId: closed.id }, P, 'window-1');
    expect(await closed.answer).toBeUndefined();

    const left = ask();
    left.withdraw();
    left.withdraw();
    expect(await left.answer).toBeUndefined();
    await expect(submit(left.id)).rejects.toMatchObject({ code: 'secure_form.answered' });

    const late = ask();
    t.clock.advance(SECURE_FORM_TTL_MS + 1);
    await expect(submit(late.id)).rejects.toMatchObject({ code: 'secure_form.expired' });
    expect(await late.answer).toBeUndefined();
  });

  it('is no vault form after a restart, and no owner can claim it', async () => {
    const question = ask();
    s.close();
    expect(await question.answer).toBeUndefined();
    s = secretsHarness(t);
    await expect(submit(question.id)).rejects.toMatchObject({ code: 'secure_form.not_found' });
    expect(() =>
      t.db.write((tx) => s.store.claimForm(tx, question.id, { ownerKind: 'host', ownerId: 'h' })),
    ).toThrow('secure_form.not_found');
  });
});
