import { expect } from 'vitest';
import { toKodaError, type KodaError } from '@koda/contracts/errors';
import type { KodaClient } from '@koda/contracts/rpc';

/** What a device gets when the person at this computer says no to its call (L24 §3.4). */
export async function refusedHere(
  local: KodaClient,
  path: string,
  work: Promise<unknown>,
): Promise<KodaError> {
  const ended = work.then(() => {
    throw new Error('the call ran');
  }, toKodaError);
  const waiting = async () =>
    (await local.approvals.list({ state: 'pending' })).items.find(
      ({ kind, target }) => kind === 'remote_call' && target === path,
    );
  await expect.poll(waiting, { timeout: 10_000 }).toBeDefined();
  const one = await waiting();
  if (one) await local.approvals.answer({ approvalId: one.id, answer: 'deny' });
  const error = await ended;
  expect(error).toMatchObject({ code: 'remote.call_denied' });
  return error;
}
