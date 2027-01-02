import { execFile } from 'node:child_process';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { expect, it, vi } from 'vitest';
import { AGENT_CLI_KINDS, AGENT_CLIS } from '@koda/contracts/providers/agent-clis';
import { migratedTestDb } from '../../db/testing';
import { caller } from './fixture';
import { installFixture } from './install-fixture';
import { registry } from './registry';

const current = installFixture(migratedTestDb);
const script = resolve('test/fixtures/vendor-cli.ts');
const unix = it.skipIf(process.platform === 'win32');

type Vendor = 'antigravity' | 'grok' | 'vibe' | 'kimi' | 'qwen' | 'minimax' | 'opencode';
/** Where the vendor's own installer puts the program, from the home folder. */
const PLACES: Record<Vendor, string> = {
  antigravity: '.local/bin',
  grok: '.grok/bin',
  vibe: '.local/bin',
  kimi: '.kimi-code/bin',
  qwen: '.local/bin',
  minimax: '.minimax-code/bin',
  opencode: '.opencode/bin',
};
const VERSIONS: Record<Vendor, string> = {
  antigravity: '1.6.2',
  grok: '1.0.122',
  vibe: '3.2.10',
  kimi: '2.9.1',
  qwen: '0.36.0',
  minimax: '0.9.4',
  opencode: '2.7.0',
};
const MODELS: Record<Vendor, { slug: string; name?: string; efforts: string[] }[]> = {
  antigravity: [
    { slug: 'gemini-4-neon', name: 'Gemini 4 Neon', efforts: ['low', 'medium', 'high', 'xhigh'] },
    {
      slug: 'gemini-4-carbon',
      name: 'Gemini 4 Carbon',
      efforts: ['low', 'medium', 'high', 'xhigh'],
    },
  ],
  grok: [
    { slug: 'grok-build', efforts: [] },
    { slug: 'grok-4.5', efforts: [] },
  ],
  vibe: [
    { slug: 'devstral-3', efforts: ['low', 'medium', 'high'] },
    { slug: 'devstral-small', efforts: ['low', 'medium', 'high'] },
  ],
  kimi: [
    // Its thinking is on or off, which is no level of Koda.
    { slug: 'kimi-code/k3', name: 'K3', efforts: [] },
    { slug: 'kimi-code/k3-fast', name: 'K3 Fast', efforts: [] },
  ],
  qwen: [
    { slug: 'qwen3-coder-plus(openai)', name: 'Qwen3 Coder Plus', efforts: [] },
    {
      slug: '$runtime|openai|qwen3-coder-plus(openai)',
      name: '[Runtime] Qwen3 Coder Plus',
      efforts: [],
    },
  ],
  minimax: [
    { slug: 'minimax/MiniMax-M4', name: 'MiniMax-M4', efforts: [] },
    { slug: 'minimax/MiniMax-M3#thinking', name: 'MiniMax-M3 (thinking)', efforts: [] },
  ],
  opencode: [
    {
      slug: 'opencode/big-pickle',
      name: 'OpenCode Zen/Big Pickle',
      efforts: ['low', 'medium', 'high'],
    },
  ],
};

function install(kind: Vendor, home: string) {
  const path = join(home, PLACES[kind], registry[kind].binary ?? '');
  mkdirSync(dirname(path), { recursive: true });
  const node = `'${process.execPath}' --disable-warning=ExperimentalWarning --experimental-strip-types`;
  writeFileSync(path, `#!/bin/sh\nexec ${node} '${script}' ${kind} "$@"\n`);
  chmodSync(path, 0o700);
  return path;
}

it('L05 §2.1 R5912: every program of the table has its record, one provider and one switch', () => {
  expect(Object.keys(registry).sort()).toEqual([...AGENT_CLI_KINDS, 'acp'].sort());
  const clis = Object.values(AGENT_CLIS);
  expect(new Set(clis.map(({ brand }) => brand)).size).toBe(clis.length);
  expect(new Set(clis.map(({ flag }) => flag)).size).toBe(clis.length);
  for (const kind of AGENT_CLI_KINDS) {
    const { installCommand, login, binary, oneShot } = registry[kind];
    expect(Object.keys(installCommand).sort(), kind).toEqual(['darwin', 'linux', 'win32']);
    expect([login, binary], kind).not.toContain(null);
    // A raw prompt would use the plan as a model endpoint, which the terms exclude (ADR 0003).
    expect(oneShot, kind).toBe(false);
  }
});

it.skipIf(process.platform === 'win32').each(Object.keys(PLACES) as Vendor[])(
  'L05 AC 45 R5912: %s is found where its installer puts it, signed in from Koda, and lists its models',
  async (kind) => {
    const { dir, installs, terminal } = current();
    const { service, providers } = installs;
    const published = vi.fn();
    providers.bind(published);
    const path = install(kind, dir.path);

    const [found] = (await service.detect({ kind }, caller)).value;
    const ready = { kind, installed: true, supported: true, version: VERSIONS[kind] };
    expect(found).toMatchObject({ ...ready, installable: true, loginAvailable: true });
    // Nothing of the vendor's program runs for a login before the person accepts the disclosure.
    const add = () => service.addLogin({ runtime: kind, isolated: true }, caller);
    await expect(add()).rejects.toMatchObject({ code: 'runtime.disclosure_required' });
    await service.setFlag({ kind, enabled: true, disclosureVersion: 1 }, caller);

    const { credentialId } = (await add()).value;
    const status = async () =>
      (await service.list({}, caller)).find((entry) => entry.kind === kind)?.credentials[0]?.status;
    expect(await status()).toBe('signed-out');
    await expect(installs.prepare(credentialId, null)).rejects.toMatchObject({
      code: 'provider.cli_signed_out',
    });

    await service.signIn({ credentialId }, caller);
    const command = terminal.mock.calls[0]?.[0];
    expect(command?.argv).toEqual([path, ...(registry[kind].login ?? [])]);
    await promisify(execFile)(path, command?.argv.slice(1), { env: command?.env });
    expect((await service.probe({ credentialId }, caller)).value).toMatchObject({
      signedIn: true,
      models: MODELS[kind].length,
    });
    expect(await status()).toBe('ok');
    const listing = published.mock.lastCall?.[2] as (typeof MODELS)[Vendor];
    expect(listing.map(({ slug, name, efforts }) => ({ slug, name, efforts }))).toEqual(
      MODELS[kind].map(({ slug, name, efforts }) => ({ slug, name, efforts })),
    );

    const capabilities = await service.capabilities({ credentialId }, caller);
    expect(capabilities).toMatchObject({ steer: 'queue', oneShot: false, resume: true });
    expect(capabilities.permissionModes.includes('ask')).toBe(kind !== 'minimax');
  },
);

unix(
  'L05 §2.6 R5912: two vendors that speak ACP keep their own logins at the same time',
  async () => {
    const { dir, installs, t } = current();
    const { service } = installs;
    for (const kind of ['grok', 'kimi'] as const) {
      install(kind, dir.path);
      await service.detect({ kind }, caller);
      await service.setFlag({ kind, enabled: true, disclosureVersion: 1 }, caller);
      await service.addLogin({ runtime: kind, isolated: false }, caller);
    }
    const own = t.db.conn
      .prepare('select installation from provider_credentials where config_dir is null')
      .pluck();
    expect(own.all().sort()).toEqual(['grok', 'kimi']);
    await expect(
      service.addLogin({ runtime: 'kimi', isolated: false }, caller),
    ).rejects.toMatchObject({ code: 'runtime.system_login_exists' });
  },
);
