import { realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { loginCommands } from '../../../../test/fixtures/m6-acp-terminal';
import { POLL } from './m4-fixture';
import { shellQuote } from '../../sandbox';
import {
  acpDesktop,
  closeSession,
  connect,
  peer,
  refused,
  register,
  twoTurns,
} from './m6-acp-client-fixture';

it.skipIf(process.platform === 'win32')(
  'L05 AC 13, L05 AC 19, L05 AC 35: Grok uses its xAI login over ACP for two turns and stops on revocation',
  async () => {
    const app = await acpDesktop();
    const child = peer(app, 'Grok');
    const command = [process.execPath, ...child.args].map(shellQuote).join(' ');
    writeFileSync(
      join(app.home, 'grok'),
      [
        '#!/bin/sh',
        'if [ "$#" = 1 ] && [ "$1" = --version ]; then echo "grok 1.2.3 (6601fc1d2a9d)"; exit 0; fi',
        'if [ "$#" = 2 ] && [ "$1" = agent ] && [ "$2" = stdio ]; then exec ' + command + '; fi',
        'exit 2',
        '',
      ].join('\n'),
      { mode: 0o700 },
    );
    const { providers, runtimes } = app.client;
    const kind = 'grok';
    expect((await runtimes.detect({ kind })).value).toMatchObject([
      {
        kind,
        installed: true,
        supported: true,
        version: '1.2.3',
        flagEnabled: false,
        loginAvailable: true,
      },
    ]);
    const xai = (await providers.list({})).find((row) => row.brand === 'xai');
    if (!xai) throw new Error('Missing built-in xAI connection');
    const custom = await register(app, 'Amber');
    await expect(runtimes.addLogin({ runtime: kind, isolated: true })).rejects.toMatchObject({
      code: 'runtime.disclosure_required',
    });
    await runtimes.setFlag({ kind, enabled: true, disclosureVersion: 1 });
    const chat = await connect(app, child, kind, xai.id);
    expect(await providers.subscriptionOptions({})).toContainEqual(
      expect.objectContaining({
        brand: 'xai',
        runtime: 'acp',
        signedIn: true,
        flagEnabled: true,
      }),
    );
    await runtimes.setFlag({ kind: 'acp', enabled: false });
    await expect(runtimes.addLogin({ runtime: custom.kind, isolated: true })).rejects.toMatchObject(
      { code: 'runtime.disclosure_required' },
    );
    expect(custom.child.lines()).toEqual([]);
    const pid = await twoTurns(chat);
    const launches = loginCommands(app.clock);
    const before = child.lines();
    await runtimes.signIn({ credentialId: chat.credentialId });
    expect(launches).toEqual([[realpathSync(join(app.home, 'grok')), 'login']]);
    await expect
      .poll(child.lines, POLL)
      .toEqual([...before, 'initialize ' + chat.credentialId, 'probe']);
    await runtimes.setFlag({ kind, enabled: false });
    await refused(chat, 'runtime.disclosure_required');
    await closeSession(chat, pid);
  },
);
