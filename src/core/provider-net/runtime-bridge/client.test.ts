import { Buffer } from 'node:buffer';
import { createServer } from 'node:http';
import { onTestFinished, it, expect, vi } from 'vitest';
import { testKernel } from '../../kernel/testing';
import { sendRuntimeRequest } from './client';
import { encode, proof } from './proof';

async function scriptedPeer(mode: 'stall' | 'bad-proof' | 'unsigned' | 'wrong-mac') {
  const { ids, clock } = testKernel();
  const identity = { processId: ids.ulid(), key: Buffer.alloc(32, 2) };
  const pair = { nonceC: Buffer.alloc(32, 3), nonceS: Buffer.alloc(32, 4) };
  const paths: string[] = [];
  const peer = createServer((req, res) => {
    paths.push(req.url ?? '');
    req.resume();
    if (mode === 'stall') return;
    if (req.url === '/challenge') {
      const proofS = mode === 'bad-proof' ? 'unverified' : proof(identity, pair, 'server');
      res.end(JSON.stringify({ proofS, nonceS: pair.nonceS.toString('base64url') }));
      return;
    }
    if (mode === 'wrong-mac') res.setHeader('X-Koda-Auth', 'invalid');
    res.end('{}');
  });
  await new Promise<void>((resolve) => peer.listen(0, '127.0.0.1', resolve));
  onTestFinished(() => {
    peer.closeAllConnections();
    peer.close();
  });
  const address = peer.address();
  if (!address || typeof address === 'string') throw new Error('missing test listener');
  const result = sendRuntimeRequest(
    { clock, endpoint: { port: address.port }, random: () => pair.nonceC, token: encode(identity) },
    '/pre-tool-use',
    Buffer.from('{}'),
  );
  return { result, paths, clock };
}
it.each(['bad-proof', 'unsigned', 'wrong-mac'] as const)(
  'L05 AC 36 rejects %s and sends no body until server proof',
  async (mode) => {
    const { result, paths } = await scriptedPeer(mode);
    await expect(result).rejects.toThrow(/runtime.hook_unreachable/);
    expect(paths).toEqual(
      mode === 'bad-proof' ? ['/challenge'] : ['/challenge', '/proof', '/pre-tool-use'],
    );
  },
);
it('L05 AC 41 denies when a peer does not start answering within 10 s', async () => {
  const { result, paths, clock } = await scriptedPeer('stall');
  await vi.waitFor(() => expect(paths).toEqual(['/challenge']));
  const rejected = expect(result).rejects.toThrow(/runtime.hook_unreachable/);
  clock.advance(10_000);
  await rejected;
});
