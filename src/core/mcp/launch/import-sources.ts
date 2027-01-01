import { constants } from 'node:fs';
import { open, realpath, stat } from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';
import * as z from 'zod';
import { parse } from 'smol-toml';
import {
  McpDraftSchema,
  type McpImportCandidate,
  type McpScope,
} from '@koda/contracts/entities/mcp';
import { sameFileIdentity } from '../../kernel';
import type { McpLauncherDeps } from './ports';
const entries = z.record(z.string(), z.unknown()).default({});
const contents = z.object({
  mcpServers: entries,
  mcp_servers: entries,
  projects: z.record(z.string(), z.object({ mcpServers: entries })).default({}),
});
type Source = McpImportCandidate['source'];
export async function read(file: string, root?: string) {
  // O_NOFOLLOW protects only the final component. A config directory can itself be a link.
  const canonical = root ? await realpath(file) : file;
  if (root) {
    const path = relative(root, canonical);
    if (!path || isAbsolute(path) || path === '..' || path.startsWith('..' + sep)) return;
  }
  const expected = root ? await stat(canonical) : undefined;
  const handle = await open(
    canonical,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const actual = await handle.stat();
    if (expected && (actual.nlink !== 1 || !sameFileIdentity(expected, actual))) return;
    if (!actual.isFile() || actual.size > 1024 * 1024) return;
    const data = Buffer.alloc(actual.size + 1);
    const { bytesRead } = await handle.read(data, 0, data.length, 0);
    if (bytesRead !== actual.size) return;
    const text = data.subarray(0, bytesRead).toString('utf8');
    return contents.parse(file.endsWith('.toml') ? parse(text) : JSON.parse(text));
  } finally {
    await handle.close();
  }
}
export function locations(d: McpLauncherDeps) {
  const projects = d.projects();
  const home = d.home;
  const desktop =
    process.platform === 'darwin'
      ? join(home, 'Library/Application Support')
      : process.platform === 'win32'
        ? (d.env.APPDATA ?? join(home, 'AppData/Roaming'))
        : (d.env.XDG_CONFIG_HOME ?? join(home, '.config'));
  const sources: [Source, string, McpScope][] = [];
  const workspace = { kind: 'workspace' } as const;
  sources.push(
    ['claude-user', join(home, '.claude.json'), workspace],
    ['claude-desktop', join(desktop, 'Claude/claude_desktop_config.json'), workspace],
    ['codex', join(home, '.codex/config.toml'), workspace],
    ['cursor-user', join(home, '.cursor/mcp.json'), workspace],
  );
  const scope = (id: string) => McpDraftSchema.shape.scope.parse({ kind: 'project', id });
  for (const p of projects)
    sources.push(
      ['claude-project', join(p.path, '.mcp.json'), scope(p.id)],
      ['cursor-project', join(p.path, '.cursor/mcp.json'), scope(p.id)],
    );
  return { sources, scope, projects };
}
