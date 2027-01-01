import { mkdirSync, realpathSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { tempDir } from '../../kernel/testing';
import { mcpBase } from './m5-storage-paths';

/** Koda did not start for a person whose home folder is behind a link (R5271). */
it('L15 §2.4: finds the folder of the MCP servers behind a link to the home folder or to the data of apps', ({
  onTestFinished,
}) => {
  const dir = tempDir();
  onTestFinished(dir.cleanup);
  const real = realpathSync.native(dir.path);
  mkdirSync(join(real, 'disk', 'Library'), { recursive: true });
  const home = join(dir.path, 'home');
  symlinkSync(join(real, 'disk'), home, 'junction');

  const apps = join(real, 'disk', 'Library', 'Application Support', 'Koda MCP');
  expect(mcpBase(home, 'darwin', {})).toBe(apps);
  expect(mcpBase('/', 'linux', { XDG_DATA_HOME: home })).toBe(join(real, 'disk', 'koda-mcp'));
  expect(mcpBase('/', 'win32', { LOCALAPPDATA: home })).toBe(join(real, 'disk', 'Koda MCP'));
  expect(() => mcpBase(undefined, 'linux', {})).toThrow('storage.dir_unavailable');
});
