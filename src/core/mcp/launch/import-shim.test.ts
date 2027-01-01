import { writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { expect, it, onTestFinished, vi } from 'vitest';
import { harness } from '../../../../test/fixtures/mcp-launch/harness';
import { desktop } from '../../../../test/fixtures/mcp-launch/testing';
import * as review from './review';

it.each([false, true])(
  'L15 AC 37: Windows shim keeps private positions with importSecrets=%s',
  async (importSecrets) => {
    const h = await harness();
    onTestFinished(h.cleanup);
    const command = join(h.home, 'sample.cmd');
    const marker = 'Western shore';
    const source = { mcpServers: { sample: { command, args: [marker, 'public'] } } };
    await writeFile(join(h.home, '.claude.json'), JSON.stringify(source));
    await writeFile(command, '@"%_prog%" "%dp0%\\server.cjs" %*\r\n', { mode: 0o700 });
    h.env.PATH = dirname(process.execPath);
    if (process.platform !== 'win32') {
      const shim = vi.spyOn(review, 'resolveBinary').mockImplementationOnce(async (_cmd, args) => ({
        command: process.execPath,
        args: [h.script, ...args],
      }));
      onTestFinished(() => shim.mockRestore());
    }
    const [item] = await h.m.scanImports({}, desktop);
    const {
      value: [server],
    } = await h.m.applyImport(
      { candidates: [{ id: item!.id, include: true, importSecrets, secretArgs: [0] }] },
      desktop,
    );
    const id = server!.id;
    const details = await h.m.getServer({ id }, desktop);
    const saved = h.db.conn.prepare('select * from mcp_servers where id=?').get(id);
    expect(JSON.stringify([server, details, saved]).includes(marker)).toBe(false);
    expect(details.config).toMatchObject({ secretArgs: [1], args: [h.script, '•••', 'public'] });
    expect(server!.consentSummary?.files).toMatchObject([{ path: h.script }]);
    const missing = server!.consentSummary?.statements.some(
      (s) => s.key === 'mcp.consent.missing_value',
    );
    expect(missing).toBe(!importSecrets);
  },
);
