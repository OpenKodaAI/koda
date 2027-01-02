import { describe, expect, it } from 'vitest';
import { meta } from '@koda/contracts/rpc';
import { connectionMeta } from '@koda/contracts/connection-meta';
import { CONTRACT_VERSION } from '@koda/contracts/version';
import { PHONE_ONLY, m6 } from './matrix';
import { LEGS } from './transport';

// L28 §5.4. Both test builds include the three test hooks.

/** The mock Core is no phone. Everything else is served by both. */
const MISSING: Record<string, (path: string) => boolean> = {
  mock: (path) => PHONE_ONLY.test(path),
};
const SERVED: Record<string, number> = { mock: 648, real: 654 };
const connections = new Set(Object.keys(connectionMeta));
for (const leg of LEGS) {
  const missing = MISSING[leg.name];
  const expected = Object.entries(meta)
    .filter(([path]) => !missing?.(path))
    .map(([path, { since }]) => `${path}@${since}`)
    .sort();

  describe.skipIf(!leg.enabled)(`Connection capabilities on the ${leg.name} Core`, () => {
    it('L30 AC 2: advertises every implemented procedure at its contract version', async () => {
      const backend = await leg.factory('empty');
      try {
        const hello = await backend.client.system.hello({
          contractVersion: CONTRACT_VERSION,
          client: { kind: 'dev', version: '1' },
        });
        expect(Object.keys(meta)).toHaveLength(654);
        expect(expected).toHaveLength(SERVED[leg.name] ?? 0);
        expect(m6.size).toBe(89);
        // `code.startGit` came later than the rest of the module (R5887).
        expect(
          Object.entries(meta)
            .filter(([, m]) => m.since === '0.7')
            .map(([name]) => name)
            .sort(),
        ).toEqual([...m6].filter((path) => path !== 'code.startGit').sort());
        expect(connections.size).toBe(57);
        expect(
          Object.entries(meta)
            .filter(([, m]) => m.since === '0.6')
            .map(([name]) => name)
            .sort(),
          // These came later (L16 §5.1.1, §5.14).
        ).toEqual(
          [...connections]
            .filter((path) => path !== 'integrations.takeCopied' && path !== 'integrations.act')
            .sort(),
        );
        expect([...hello.capabilities].sort()).toEqual(expected);
      } finally {
        await backend.close();
      }
    }, 30_000);
  });
}
