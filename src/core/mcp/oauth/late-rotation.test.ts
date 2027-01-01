import { expect, it, vi } from 'vitest';
import { complete, count, f } from '../../../../test/fixtures/mcp-oauth/harness';

it('L15 AC 13: removal denies dispatch immediately and revokes a late rotated pair refresh first', async () => {
  await complete();
  const observed: string[] = [];
  const send = f.deps.net.send.bind(f.deps.net);
  vi.spyOn(f.deps.net, 'send').mockImplementation(async (req, policy) => {
    if (new URL(req.url).pathname === '/revoke') {
      const form = new URLSearchParams(await req.clone().text());
      if (form.get('token') === 'synthetic-refresh-1') observed.push('refresh');
      if (form.get('token') === 'synthetic-access-1') observed.push('access');
    }
    return send(req, policy);
  });
  let release = () => {};
  f.as.data.pause = new Promise<void>((resolve) => {
    release = resolve;
  });
  const refresh = f.auth.refresh(f.target, await f.auth.headers(f.target)).catch(() => null);
  await vi.waitFor(() => expect(f.as.data.refreshes).toBe(1));
  const removal = f.auth.revoke(f.target.owner);
  try {
    await expect(f.auth.headers(f.target)).rejects.toMatchObject({ code: 'mcp.auth_required' });
    await removal;
    expect(count()).toBe(0);
  } finally {
    release();
  }
  expect(await refresh).toBeNull();
  expect(count()).toBe(0);
  expect(observed).toEqual(['refresh', 'access']);
});

it('L15 AC 13: a superseded refresh cannot revoke the new sign-in’s token family', async () => {
  await complete();
  let release = () => {};
  f.as.data.pause = new Promise<void>((resolve) => {
    release = resolve;
  });
  const refresh = f.auth.refresh(f.target, await f.auth.headers(f.target)).catch(() => null);
  try {
    await vi.waitFor(() => expect(f.as.data.refreshes).toBe(1));
    await complete();
  } finally {
    release();
  }
  expect(await refresh).toBeNull();
  expect(count()).toBe(1);
  expect((await f.auth.headers(f.target)).has('authorization')).toBe(true);
  expect(f.as.data.revokes).toBe(0);
});
