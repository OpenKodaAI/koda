import * as z from 'zod';
import { expect, it, vi } from 'vitest';
import { f, redirectFixture } from '../../../../test/fixtures/mcp-oauth/harness';
import { fixture, run, who } from './fixture';
import { createIntegrationAccounts } from './index';

function linear() {
  const { accounts, deps, stage } = fixture();
  const entry = deps.catalogue.get('linear');
  const method = entry.auth.find((item) => item.type === 'oauth-mcp');
  if (!method?.issuer) throw new Error('Missing fixture issuer');
  const transport = redirectFixture(method.issuer);
  stage.mockResolvedValueOnce({ tools: [], identity: who, commit: vi.fn(), close: async () => {} });
  async function connect() {
    const result = await run(accounts, {
      id: entry.id,
      method: 'oauth-mcp',
      mode: { kind: 'new' },
    });
    expect(result?.state).toBe('completed');
  }
  return { accounts, deps, transport, connect };
}

it('L15 AC 12 and L16 AC 37: a locked restart defers overdue OAuth until unlock and rotates once', async () => {
  const { accounts, deps, connect } = linear();
  await connect();
  await accounts.close();
  const next = createIntegrationAccounts(deps);
  let open = false;
  let unlock = () => {};
  const vault = {
    state: (): 'locked' | 'unlocked' => (open ? 'unlocked' : 'locked'),
    onUnlocked: (fn: () => void) => {
      unlock = fn;
      return () => {};
    },
  };
  f.t.clock.advance(3600001);
  next.startHealth({ safeMode: false, vault });
  f.t.clock.advance(0);
  expect(f.as.data.refreshes).toBe(0);
  open = true;
  unlock();
  unlock();
  f.t.clock.advance(0);
  await Promise.all([next.checkIdle(), next.checkIdle()]);
  expect(f.as.data.refreshes).toBe(1);
  await next.close();
});

it('L15 AC 12 and L16 AC 37: a two-minute OAuth grant rotates halfway through each lifetime without a loop', async () => {
  const { accounts, transport, connect } = linear();
  const forward = transport.getMockImplementation();
  if (!forward) throw new Error('Missing fixture transport');
  transport.mockImplementation(async (req, policy) => {
    const result = await forward(req, policy);
    if (new URL(req.url).pathname !== '/token') return result;
    const body = z.record(z.string(), z.unknown()).parse(await result.json());
    return Response.json({ ...body, expires_in: 120 });
  });
  accounts.startHealth({ safeMode: false, vault: f.deps.secrets.vault });
  await connect();
  for (const generation of [0, 1]) {
    f.t.clock.advance(59999);
    await accounts.checkIdle();
    expect(f.as.data.refreshes).toBe(generation);
    f.t.clock.advance(1);
    await accounts.checkIdle();
    expect(f.as.data.refreshes).toBe(generation + 1);
  }
  await accounts.close();
});
