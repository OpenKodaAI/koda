import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { harness } from '../../../../test/fixtures/mcp-launch/harness';
import { desktop } from '../../../../test/fixtures/mcp-launch/testing';
import { checkMcpEnvironment } from './m5-platform';

const integrity = 'sha512-' + Buffer.alloc(64, 1).toString('base64');
const entry = {
  version: '1.2.0',
  integrity,
  resolved: 'https://registry.npmjs.org/example/1.2.0.tgz',
};
const npmLock = { packages: { 'node_modules/example': entry, 'node_modules/other': entry } };
const helper = [
  '#!/bin/sh',
  'if [ "$1" = "--version" ] || [ "$2" = "--version" ]; then echo 22.0.0; exit 0; fi',
  'test "$HOME" = "$PWD" || exit 2',
  'case "$1" in',
  '*npm-cli.js)',
  '/bin/mkdir -p node_modules/example',
  'echo \'{"bin":{"alpha":"a.js","beta":"b.js"}}\' > node_modules/example/package.json',
  '/usr/bin/touch node_modules/example/a.js node_modules/example/b.js',
  "echo '" + JSON.stringify(npmLock) + "' > package-lock.json;;",
  'pip) if [ "$2" = compile ]; then',
  "echo 'example==1.2.0 --hash=sha256:" + 'e'.repeat(64) + "' > requirements.txt",
  "echo 'other==1.2.0 --hash=sha256:" + 'f'.repeat(64) + "' >> requirements.txt",
  'fi;;',
  'venv) /bin/mkdir -p .venv/bin; /usr/bin/touch .venv/bin/alpha .venv/bin/beta;;',
  'esac',
  '',
].join('\n');

for (const kind of ['npm', 'pypi'] as const) {
  it.skipIf(process.platform === 'win32')(
    'L15 §5.1: review ' + kind + ' with the production environment policy',
    async ({ onTestFinished }) => {
      const h = await harness();
      onTestFinished(h.cleanup);
      h.env.PATH = h.home;
      await writeFile(join(h.home, kind === 'npm' ? 'node' : 'uv'), helper, { mode: 0o700 });
      const spawn = h.mcpSpawner.spawn.bind(h.mcpSpawner);
      const helpers: string[] = [];
      vi.spyOn(h.mcpSpawner, 'spawn').mockImplementation(async (req) => {
        if (!req.args.includes('--version')) helpers.push(req.command);
        checkMcpEnvironment(req, process.platform);
        return spawn(req);
      });
      h.transport.send.mockImplementation(async () =>
        Response.json({ version: entry.version, dist: { integrity } }),
      );
      const launch = { kind, name: 'example', version: entry.version, bin: 'alpha' };
      const { value } = await h.m.testDraft({ draft: { ...h.draft, launch, args: [] } }, desktop);
      expect(value).toMatchObject({
        needsConsent: true,
        consentSummary: { lockHash: expect.any(String) },
      });
      expect(helpers).toHaveLength(kind === 'npm' ? 1 : 3);
      expect(h.peers).toHaveLength(0);
      const second = await h.m.testDraft(
        { draft: { ...h.draft, launch: { ...launch, bin: 'beta' }, args: [] } },
        desktop,
      );
      const beta = second.value;
      if (!('consentSummary' in value) || !('consentSummary' in beta))
        throw new Error('Missing package reviews');
      expect(beta.consentSummary.lockHash).toBe(value.consentSummary.lockHash);
      expect(beta.configHash).not.toEqual(value.configHash);

      expect(value.consentSummary.endpoint).not.toEqual(beta.consentSummary.endpoint);
      const prefix = kind === 'npm' ? 'npm:example@1.2.0' : 'uvx example==1.2.0';
      expect(value.consentSummary.endpoint).toContain(prefix);
      expect(value.consentSummary.endpoint).toContain('alpha');
      expect(beta.consentSummary.endpoint).toContain('beta');
      expect(value.consentSummary.lockedDependencies).toBe(1);
      expect(beta.consentSummary.lockedDependencies).toBe(1);
      const saved = await h.m.createServer({ ...h.draft, launch, args: [] }, desktop);
      const { id, configHash } = saved.value;
      const details = () => h.m.getServer({ id }, desktop);
      expect((await details()).consentSummary).toMatchObject({ lockedDependencies: 1 });
      await h.m.consent({ id, configHash }, desktop);
      h.db.conn.prepare('UPDATE mcp_servers SET lock_dependency_count=0 WHERE id=?').run(id);
      expect(details).toThrow(expect.objectContaining({ code: 'mcp.hash_stale' }));
    },
  );
}
