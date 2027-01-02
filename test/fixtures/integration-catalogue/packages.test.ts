import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { packagesOf, wrongWith, type Get } from '../../../scripts/check-integration-packages.ts';

const bundled: unknown = JSON.parse(readFileSync('resources/catalogue/integrations.json', 'utf8'));
const archive = Buffer.from('the archive');
const npm = {
  ...{ kind: 'npm' as const, name: 'a-server', version: '1.2.3' },
  integrity: `sha512-${createHash('sha512').update(archive).digest('base64')}`,
};
const pypi = {
  ...{ kind: 'pypi' as const, name: 'b-server', version: '4.5.6' },
  integrity: `sha256:${createHash('sha256').update(archive).digest('hex')}`,
};
const registry =
  (answers: Record<string, unknown>): Get =>
  (url) => {
    const answer = answers[url];
    if (answer === undefined) return Promise.reject(new Error(`asked for ${url}`));
    return Promise.resolve(Buffer.isBuffer(answer) ? answer : Buffer.from(JSON.stringify(answer)));
  };

it('L16 AC 14: every package of the catalogue has an exact version and a hash', () => {
  expect(packagesOf(bundled).map(({ kind, name }) => `${kind} ${name}`)).toEqual([
    'npm mongodb-mcp-server',
    'pypi redis-mcp-server',
    'pypi mcp-for-blender',
  ]);
  const open = { entries: [{ mcp: { launch: { ...npm, integrity: undefined } } }] };
  expect(() => packagesOf(open)).toThrow(/integrity/);
});

it('L16 AC 14: hashes the archive itself, and takes it only from the registry', async () => {
  const tarball = 'https://registry.npmjs.org/a-server/-/a-server-1.2.3.tgz';
  const page = 'https://registry.npmjs.org/a-server/1.2.3';
  const asked = (at: string, bytes = archive) =>
    // The registry repeats the hash of the catalogue whatever it sends.
    registry({ [page]: { dist: { tarball: at, integrity: npm.integrity } }, [at]: bytes });
  expect(await wrongWith(npm, asked(tarball))).toBeNull();
  expect(await wrongWith(npm, asked(tarball, Buffer.from('other')))).toMatch(
    /^has the hash sha512-/,
  );
  expect(await wrongWith(npm, asked('https://elsewhere.test/a.tgz'))).toMatch(/no archive/);

  const wheel = 'https://files.pythonhosted.org/packages/b_server-4.5.6-py3-none-any.whl';
  const list = {
    urls: [
      { url: 'https://files.pythonhosted.org/packages/b_server.tar.gz', packagetype: 'sdist' },
      { url: wheel, packagetype: 'bdist_wheel' },
    ],
  };
  const python = registry({ 'https://pypi.org/pypi/b-server/4.5.6/json': list, [wheel]: archive });
  expect(await wrongWith(pypi, python)).toBeNull();
});
