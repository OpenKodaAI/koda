import { expect, it, vi } from 'vitest';
import type { ConnectionCaller } from '@koda/contracts/rpc/connection-service';
import { KodaError } from '../../kernel';
import { caller, other, f } from '../../../../test/fixtures/mcp-oauth/harness';
import { createIntegrationAccounts } from './index';
import { fixture, readFlow } from './fixture';

const token = 'ghp_' + 'a'.repeat(36);
const next = 'ghp_' + 'b'.repeat(36);
const github = { id: 'github', method: 'token' } as const;

function desk() {
  const { deps } = fixture();
  const held = { text: '' };
  const clipboard = vi.fn(async (shape: string) =>
    new RegExp(`^(?:${shape})$`).test(held.text) ? held.text : null,
  );
  const accounts = createIntegrationAccounts({ ...deps, clipboard });
  const take = async (
    input: Parameters<typeof accounts.takeCopied>[0],
    who: ConnectionCaller = caller,
  ) => (await accounts.takeCopied(input, who)).value.found;
  return { accounts, clipboard, held, take };
}
const secrets = () => f.t.db.conn.prepare('SELECT count(*) FROM secrets').pluck().get();

it('L16 §5.1.1: a token copied after the page was opened connects without being answered', async () => {
  const { accounts, held, take } = desk();
  expect(await take({ ...github, begin: true })).toBeNull();
  expect(await take(github)).toBeNull();
  held.text = token;
  const found = await take(github);
  expect(found).toEqual({ field: 'token', secretFormId: expect.stringMatching(/^sfm_/) });
  expect(JSON.stringify(found)).not.toContain(token);
  if (!found || !('secretFormId' in found)) throw new Error('nothing taken');
  const { value } = await accounts.startConnect(
    { ...github, mode: { kind: 'new' }, input: { secretFormId: found.secretFormId } },
    caller,
  );
  const end = await readFlow(accounts, value.flowId);
  expect(end).toMatchObject({ state: 'completed' });
  if (end?.state === 'completed')
    expect((await accounts.nativeContext(end.accountId)).token).toBe(token);
});

it('L16 §5.1.1: never takes what was there before, twice, without a begin or for somebody else', async () => {
  const { held, take, clipboard } = desk();
  held.text = token;
  expect(await take(github)).toBeNull();
  expect(clipboard).not.toHaveBeenCalled();
  await take({ ...github, begin: true });
  expect(await take(github)).toBeNull();
  held.text = next;
  expect(await take(github, other)).toBeNull();
  expect(await take({ id: 'gitlab', method: 'token' })).toBeNull();
  expect(await take(github)).toMatchObject({ field: 'token' });
  // A token that did not work is not tried again each time the window gets the focus.
  expect(await take(github)).toBeNull();
  expect(secrets()).toBe(1);
});

it('L16 §5.1.1: looks for half an hour, and only for the client that is still there', async () => {
  const { accounts, held, take } = desk();
  await take({ ...github, begin: true });
  held.text = token;
  f.t.clock.advance(30 * 60_000);
  expect(await take(github)).toBeNull();
  await take({ ...github, begin: true });
  held.text = next;
  await accounts.cancelClient(caller.clientId);
  expect(await take(github)).toBeNull();
  expect(secrets()).toBe(0);
});

it('L16 §5.1.1: a client ID is no secret and comes back as text', async () => {
  const { held, take } = desk();
  const gmail = { id: 'gmail', method: 'byo-oauth' } as const;
  await take({ ...gmail, begin: true });
  held.text = '123-abc.apps.googleusercontent.com';
  expect(await take(gmail)).toEqual({ field: 'clientId', value: held.text });
  expect(secrets()).toBe(0);
});

it('L16 §5.1.1: two secrets, no shape and no desktop take nothing', async () => {
  const { held, take, clipboard, accounts } = desk();
  held.text = token;
  for (const id of ['whatsapp', 'bitbucket', 'intercom']) {
    await take({ id, method: 'token', begin: true });
    expect(await take({ id, method: 'token' })).toBeNull();
  }
  expect(clipboard).not.toHaveBeenCalled();
  clipboard.mockRejectedValue(new KodaError('core.no_host'));
  await take({ ...github, begin: true });
  expect(await take(github)).toBeNull();
  await expect(
    accounts.takeCopied(github, { ...caller, principal: 'system' }),
  ).rejects.toMatchObject({ code: 'rpc.forbidden' });
});

it('L16 §5.1.1: a text that a locked vault refused counts again', async () => {
  const { held, take } = desk();
  await take({ ...github, begin: true });
  held.text = token;
  const submit = vi
    .spyOn(f.deps.secrets.api, 'submitForm')
    .mockRejectedValueOnce(new KodaError('vault.locked'));
  await expect(take(github)).rejects.toMatchObject({ code: 'vault.locked' });
  expect(await take(github)).toMatchObject({ field: 'token' });
  submit.mockRestore();
});
