import { describe, it, expect, afterAll, TestRunner } from 'vitest';
import { LEGS, type ContractBackend } from './transport';
import { serverCases, unavailableServer, mockServer } from './m5-servers';
import { realPeer } from './m5-peer';
import { accountCases, mockAccount } from './m5-accounts';
import { answered, coverageRows, m5, type ContractMeta, type RunCase } from './matrix';
import { ContractViolation } from './validating-client';
import { mockApp, mockQuestion } from './m5-simulation';

for (const leg of LEGS) {
  describe.skipIf(!leg.enabled)('M5 connections on ' + leg.name, () => {
    let registered = 0;
    const cases: RunCase[] = [];
    afterAll(() => {
      if (cases.length !== registered) return;
      const rows = coverageRows(m5, cases);
      const missing = rows.filter((row) => !answered(row[leg.name])).map((row) => row.path);
      expect(missing).toEqual([]);
      if (leg.name === 'mock') {
        // `act` needs the card of a service, which an agent makes: `m5-service-cards.test.ts` and
        // `ServiceBlock.test.tsx` click one.
        expect(rows.filter((row) => row.mock.validated === 0).map((row) => row.path)).toEqual([
          'integrations.act',
          'integrations.authorizeHost',
          'integrations.confirmHostGrantRevoked',
          'integrations.revokeHostGrant',
        ]);
      }
    });
    function scenario(name: string, run: (backend: ContractBackend) => Promise<void>) {
      registered++;
      it(
        name,
        async () => {
          const backend = await leg.factory('team');
          try {
            await backend.client.vault.setup({
              method: 'passphrase',
              passphrase: 'contract fixture only',
            });
            await run(backend);
            const info: ContractMeta = TestRunner.getCurrentTest()?.meta ?? {};
            cases.push({ file: 'm5-connections', state: 'passed', calls: info.rpcCalls ?? [] });
          } finally {
            await backend.close();
          }
        },
        30000,
      );
    }
    scenario('L30 AC 2 checks MCP consent, stale configuration, feed and deletion', serverCases);
    scenario('L30 AC 2 rejects missing MCP targets before dispatch', unavailableServer);
    scenario('L30 AC 2 covers catalogue reads and refuses unknown account writes', accountCases);
    scenario(
      'L16 AC 23 rejects an unexpected token input before dispatch',
      async ({ client, calls }) => {
        const input = { token: 'fixture' };
        const before = calls.length;
        await expect(
          client.integrations.startConnect({
            id: 'github',
            mode: { kind: 'new' },
            method: 'token',
            input: { ...input, region: 'us' },
          }),
        ).rejects.toBeInstanceOf(ContractViolation);
        expect(calls).toHaveLength(before);
      },
    );
    if (leg.name === 'mock') {
      scenario('L15 AC 16 waits for one valid answer to a live MCP form', mockQuestion);
      scenario('L15 AC 17 reads only through an active reviewed frame and one gesture', mockApp);
      scenario(
        'L15 AC 22 approves only the held fixture preview and exercises offline reads',
        mockServer,
      );
      scenario(
        'L16 AC 8 links a default account on read and removes every membership on off',
        mockAccount,
      );
    } else {
      scenario('L30 AC 2 and L15 AC 22 import, restart and review a live SDK peer', realPeer);
    }
  });
}
