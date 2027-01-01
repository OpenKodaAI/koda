import { expect, it, onTestFinished } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { openFrameChat } from './m5-bridge-testing';
import { POLL, turn } from './m4-fixture';

async function expired() {
  const server = await startFakeProviderServer([...defaultRoutes]);
  onTestFinished(() => server.close());
  const t = await openFrameChat(server.url, true);
  const name = 'widget__read';
  let askFirst = true;
  const def = t.dynamic.lookup(name);
  if (!def) throw new Error('Missing dynamic operation');
  def.integration = () => ({
    classes: askFirst ? ['write'] : ['read'],
    grant: { access: 'write', askFirst, replyInPlace: false },
  });
  t.execute.mockResolvedValue({ text: 'saved' });
  await t.client.test.fakeModel.load({
    connectionId: t.primary.providerId,
    script: { turns: [turn([{ toolCall: { name, args: {} } }]), turn([{ text: 'done' }])] },
  });
  const status = await t.send();
  await expect.poll(status, POLL).toBe('waiting_approval');
  const approvalId = t.pending();
  if (!approvalId) throw new Error('Missing initial approval');
  t.clock.advance(86_401_000);
  await expect.poll(status, POLL).toBe('held');
  expect(t.execute).not.toHaveBeenCalled();
  const retry = async (relax = false, beforeAnswer?: () => void) => {
    askFirst = !relax;
    await t.client.approvals.retry({ approvalId });
    const fresh = t.pending();
    if (!relax && (!fresh || fresh === approvalId)) throw new Error('Missing retry approval');
    beforeAnswer?.();
    if (fresh) await t.client.approvals.answer({ approvalId: fresh, answer: 'allow-once' });
    await expect
      .poll(() => {
        t.clock.advance(0);
        return status();
      }, POLL)
      .toBe('completed');
  };
  return { ...t, retry };
}

it.each(['changed account', 'missing binding'] as const)(
  'L06 AC 68 / L08 §5.3: Retry refuses a %s',
  async (change) => {
    const t = await expired();
    if (change === 'changed account') t.target.accountId = t.k.ids.next('acc');
    else t.db.prepare('delete from tool_call_sealed_args').run();
    await t.retry(true);
    expect(t.execute).not.toHaveBeenCalled();
    expect(
      t.db.prepare('select error_code from tool_calls order by rowid desc limit 1').pluck().get(),
    ).toBe('mcp.tool_changed');
  },
);

it('L06 AC 68 / L08 §5.3: Allow once on a fresh Retry reaches the same dynamic account exactly once', async () => {
  const t = await expired();
  await t.retry();
  expect(t.execute).toHaveBeenCalledTimes(1);
  expect(t.execute.mock.calls[0]?.[1]).toEqual(t.target);
});

it('L09 AC 7: a current denial defeats a one-shot Retry approval', async () => {
  const t = await expired();
  await t.retry(false, () => {
    const def = t.dynamic.lookup('widget__read');
    if (!def) throw new Error('Missing dynamic operation');
    def.integration = () => null;
  });
  expect(t.execute).not.toHaveBeenCalled();
  expect(
    t.db.prepare('select error_code from tool_calls order by rowid desc limit 1').pluck().get(),
  ).toBe('guardrail.denied');
});
