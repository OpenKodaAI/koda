import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { launchTestDb } from '../../../../test/fixtures/mcp-launch/testing';
import { installPackage, containerInvocation, resolveImage } from './packages';
import { constrainWheel, verifyLock } from './package-pin';
import { sha256Hex } from '../../workspace';

const signal = new AbortController().signal;
const noop = async () => {};
const digest = 'sha256:' + 'a'.repeat(64);

it.skipIf(process.platform === 'win32')(
  'L15 AC 41 resolves an image digest and exposes only env names in docker argv',
  async ({ onTestFinished }) => {
    const t = launchTestDb();
    onTestFinished(t.close);
    const docker = join(t.home, 'docker');
    await writeFile(docker, '#!/bin/sh\necho "$@" >> calls\necho "image@' + digest + '"\n', {
      mode: 0o700,
    });
    const d = { ...t, env: { PATH: t.home } };
    const image = await resolveImage(d, { kind: 'oci', name: 'image', version: 'latest' }, signal);
    expect(image.digest).toBe(digest);
    const argv = containerInvocation(image, ['API_KEY'], [], ['--echo'], t.home);
    await import('./commands').then(({ runHelper }) =>
      runHelper(d, docker, argv, t.root, signal, { API_KEY: 'fixture-value' }),
    );
    const calls = await readFile(join(t.root, 'calls'), 'utf8');
    expect(calls).toContain('--network none');
    expect(calls).toContain('-e API_KEY image@' + digest + ' --echo');
    expect(calls).not.toContain('fixture-value');
  },
);
it.skipIf(process.platform === 'win32')(
  'L15 AC 25 compiles and installs hashed wheels and rejects a modified replay before invoking uv',
  async ({ onTestFinished }) => {
    const t = launchTestDb();
    onTestFinished(t.close);
    const uv = join(t.home, 'uv');
    await writeFile(
      uv,
      '#!/bin/sh\necho "$@" >> calls\nif [ "$2" = compile ]; then echo "example==1.2 --hash=sha256:' +
        'e'.repeat(64) +
        '" > requirements.txt; fi\nif [ "$1" = venv ]; then /bin/mkdir -p .venv/bin; /usr/bin/touch .venv/bin/example; fi\n',
      { mode: 0o700 },
    );
    const deps = {
      ...t,
      transport: { send: vi.fn() },
      runtime: {
        acquire: async () => ({
          command: uv,
          version: '0.11.0',
          source: 'system' as const,
          release: noop,
        }),
      },
    };
    const pkg = { kind: 'pypi', name: 'example', version: '1.2' } as const;
    const review = await installPackage(deps, pkg, 'mcp_test', signal, false);
    const calls = await readFile(join(review.path, 'calls'), 'utf8');
    expect(calls).toContain('--generate-hashes');
    expect(calls).toContain('--require-hashes');
    expect(calls).toContain('--only-binary :all:');
    const lock = review.lock;
    expect(sha256Hex(lock)).toEqual(review.lockHash);
    await expect(
      installPackage(deps, pkg, 'mcp_test', signal, false, {
        lock: Buffer.concat([lock, Buffer.from('!')]),
        lockHash: review.lockHash,
        integrity: review.integrity,
      }),
    ).rejects.toMatchObject({ code: 'mcp.install_failed' });
    expect(await readFile(join(review.path, 'calls'), 'utf8')).toBe(calls);
  },
);
it.skipIf(process.platform === 'win32')(
  'L15 AC 1 pins npm to registry integrity using a private prefix and replays the reviewed lock',
  async ({ onTestFinished }) => {
    const t = launchTestDb();
    onTestFinished(t.close);
    const node = join(t.home, 'node');
    const integrity = 'sha512-' + Buffer.alloc(64, 1).toString('base64');
    const lock = {
      packages: {
        'node_modules/example': {
          version: '1.2.0',
          integrity,
          resolved: 'https://registry.npmjs.org/example/1.2.0.tgz',
        },
      },
    };
    await writeFile(
      node,
      '#!/bin/sh\necho "$@" >> calls\n/bin/mkdir -p node_modules/example\necho \'{"bin":"index.js"}\' > node_modules/example/package.json\n/usr/bin/touch node_modules/example/index.js\necho \'' +
        JSON.stringify(lock) +
        "' > package-lock.json\n",
      { mode: 0o700 },
    );
    const send = vi.fn(async () => Response.json({ version: '1.2.0', dist: { integrity } }));
    const deps = {
      ...t,
      transport: { send },
      runtime: {
        acquire: async () => ({
          command: node,
          version: '22.0.0',
          source: 'system' as const,
          release: noop,
        }),
      },
    };
    const review = await installPackage(
      deps,
      { kind: 'npm', name: 'example' },
      'mcp_test',
      signal,
      false,
    );
    expect(review.launch.version).toBe('1.2.0');
    expect(review.integrity).toBe(integrity);
    expect(await readFile(join(review.path, 'calls'), 'utf8')).toContain('--ignore-scripts');
    const replay = await installPackage(deps, review.launch, 'mcp_test', signal, false, review);
    expect(await readFile(join(replay.path, 'calls'), 'utf8')).toContain('npm-cli.js ci');
    expect(send).toHaveBeenCalledTimes(1);
  },
);

it('L15 AC 1 invalidates a cached installation when a transitive file changes', async ({
  onTestFinished,
}) => {
  const h = launchTestDb();
  onTestFinished(h.close);
  const { fingerprint } = await import('./installation');
  const path = join(h.home, 'installed');
  const { mkdir } = await import('node:fs/promises');
  await mkdir(join(path, 'dependency'), { recursive: true });
  const leaf = join(path, 'dependency', 'run.js');
  await writeFile(leaf, 'before');
  const hash = await fingerprint(path);
  await writeFile(leaf, 'after');
  expect(await fingerprint(path)).not.toEqual(hash);
});

it('L15 §5.2 restricts generated hashes to the reviewed catalogue wheel', () => {
  const pkg = { kind: 'pypi' as const, name: 'example', version: '1.0.0' };
  const wheel = 'sha256:' + 'a'.repeat(64);
  const source = 'sha256:' + 'b'.repeat(64);
  const lock = Buffer.from(
    'example==1.0.0 --hash=' + wheel + ' --hash=' + source + '\nother==1.0.0 --hash=' + source,
  );
  expect(constrainWheel(pkg, lock, wheel).toString()).toEqual(
    'example==1.0.0 --hash=' + wheel + '\nother==1.0.0 --hash=' + source,
  );
  expect(() => constrainWheel(pkg, lock, 'sha256:' + 'c'.repeat(64))).toThrow();
  expect(() => constrainWheel({ ...pkg, name: 'other' }, lock, wheel)).toThrow();
});

it('L15 §5.2 counts locked packages outside the selected entry, excluding the npm project root', () => {
  const top = {
    version: '1.2.0',
    integrity: 'example',
    resolved: 'https://registry.npmjs.org/example',
  };
  const pkg = { kind: 'npm' as const, name: 'example', version: top.version };
  for (const root of [{}, { '': { version: '0.0.0' } }]) {
    const packages = { ...root, 'node_modules/example': top };
    expect(verifyLock(pkg, Buffer.from(JSON.stringify({ packages })), top.integrity)).toBe(0);
  }
  const wheel = { kind: 'pypi' as const, name: 'Example_Pkg', version: top.version };
  const hash = ' --hash=sha256:' + 'a'.repeat(64);
  const selected = 'example-pkg==1.2.0' + hash;
  expect(verifyLock(wheel, Buffer.from(selected), '')).toBe(0);
  expect(
    verifyLock({ ...wheel, version: '1.2.0RC1' }, Buffer.from('example-pkg==1.2.0rc1' + hash), ''),
  ).toBe(0);
  expect(verifyLock(wheel, Buffer.from(selected + '\n# generated\nother==2' + hash), '')).toBe(1);
  expect(() => verifyLock(wheel, Buffer.from('other==1.2.0' + hash), '')).toThrow();
});
