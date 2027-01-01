import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { writePublicClient } from '../../scripts/oauth-client';
import { tempDir } from '../../src/core/kernel/testing';
import { describe, expect, it } from 'vitest';
import {
  KODA_CIMD_URL,
  KODA_OAUTH_REDIRECTS,
  oauthClientDocument,
  validateClientDocument,
} from '../../src/contracts/oauth';

describe('public OAuth metadata', () => {
  const fixture = 'https://koda.example.test/oauth/client.json';
  it('L16 AC 20 checks the deployed client id, its exact loopback redirects and the unset state', () => {
    const path = 'site/oauth/client.json';
    const document = existsSync(path)
      ? (JSON.parse(readFileSync(path, 'utf8')) as unknown)
      : undefined;
    expect(validateClientDocument(KODA_CIMD_URL, document)).toBe(true);
    const valid = oauthClientDocument(fixture);
    expect(validateClientDocument(fixture, JSON.parse(JSON.stringify(valid)) as unknown)).toBe(
      true,
    );
    expect(validateClientDocument(undefined, valid)).toBe(false);
    expect(validateClientDocument(fixture, undefined)).toBe(false);
    expect(
      validateClientDocument(fixture, {
        ...valid,
        client_id: 'https://other.example.test/oauth/client.json',
      }),
    ).toBe(false);
    expect(validateClientDocument(fixture, { ...valid, client_secret: 'bad-field' })).toBe(false);
    expect(KODA_OAUTH_REDIRECTS).toEqual(
      [47613, 47614, 47615].map((p) => 'http://127.0.0.1:' + p + '/oauth/callback'),
    );
    for (const redirect of [
      'https://external.example.test/',
      'http://127.0.0.1:47613/other',
      'http://localhost:47613/oauth/callback',
      KODA_OAUTH_REDIRECTS[1],
    ]) {
      expect(
        validateClientDocument(fixture, {
          ...valid,
          redirect_uris: [redirect, ...KODA_OAUTH_REDIRECTS.slice(1)],
        }),
      ).toBe(false);
    }
  });
  it('L16 AC 20 generates a reviewed client once and leaves missing configuration unpublished', async ({
    onTestFinished,
  }) => {
    const dir = tempDir();
    onTestFinished(dir.cleanup);
    const file = join(dir.path, 'site/oauth/client.json');
    expect(await writePublicClient(dir.path, undefined)).toBe('unconfigured');
    expect(await writePublicClient(dir.path, 'http://koda.example.test/oauth/client.json')).toBe(
      'invalid',
    );
    expect(existsSync(join(dir.path, 'site'))).toBe(false);
    expect(await writePublicClient(dir.path, fixture)).toBe('created');
    const original = readFileSync(file, 'utf8');
    expect(JSON.parse(original)).toEqual(oauthClientDocument(fixture));
    expect(validateClientDocument(fixture, JSON.parse(original) as unknown)).toBe(true);
    const next = 'https://next.example.test/oauth/client.json';
    await expect(writePublicClient(dir.path, next)).rejects.toMatchObject({ code: 'EEXIST' });
    expect(readFileSync(file, 'utf8')).toBe(original);
  });
  it('L16 AC 20 validates CLI arguments through a linked checkout', ({ onTestFinished }) => {
    const dir = tempDir();
    onTestFinished(dir.cleanup);
    const link = join(dir.path, 'checkout');
    symlinkSync(process.cwd(), link, 'junction');
    const result = spawnSync(
      process.execPath,
      ['--experimental-strip-types', join(link, 'scripts/oauth-client.ts'), '--unexpected'],
      { env: {}, encoding: 'utf8' },
    );
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('This command accepts no arguments.');
  });
  it('rejects malformed project configuration before generating a client document', () => {
    for (const bad of [
      'http://koda.example.test/oauth/client.json',
      'https://example.test/client.json',
      'https://example.test/oauth/client.json?x',
      'https://127.0.0.1/oauth/client.json',
      'https://x@example.test/oauth/client.json',
    ]) {
      expect(() => oauthClientDocument(bad)).toThrow();
    }
  });
});
