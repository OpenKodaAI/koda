import { describe, expect, it } from 'vitest';
import type { FileToolDeps } from '../files/common';
import { movePathTool } from '../files/tree';
import type { ToolCtx } from '../registry/spec';
import { decisionFactsFor } from './decision-facts';

/** Windows joins a path of this computer with its own separator. */
const slashed = (path: string) => path.replaceAll('\\', '/');

/** A workspace that knows folders (with their names) and files. */
function scopeWith(folders: Record<string, string[]>, hostId: string | null) {
  const files = new Set(
    Object.entries(folders).flatMap(([folder, names]) => names.map((name) => `${folder}/${name}`)),
  );
  return {
    hostId,
    resolvePath: (path: string) => Promise.resolve({ real: `/r/${path}`, inRoots: true }),
    workspace: {
      lstat: (path: string) => {
        const at = slashed(path);
        const kind = Object.hasOwn(folders, at) ? 'dir' : files.has(at) ? 'file' : null;
        return Promise.resolve(kind && { kind });
      },
      readNames: (path: string) => {
        const names = folders[slashed(path)];
        return names ? Promise.resolve(names) : Promise.reject(new Error('no folder'));
      },
    },
  };
}

async function placed(folders: Record<string, string[]>, hostId: string | null = null) {
  const ctx = { scope: scopeWith(folders, hostId) } as unknown as ToolCtx;
  const tool = movePathTool({} as FileToolDeps);
  const input = { from: 'a', to: 'b', overwrite: false };
  return (await decisionFactsFor(tool, input, ['write'], ctx, {} as never)).placed;
}

describe('what a moved folder holds (L09 §5.15)', () => {
  it.each([null, 'hst_1'])(
    'L09 §5.15: guarded names are named at their new place, host %s',
    async (host) => {
      const folders = {
        '/r/a': ['x.ts', '.claude', 'sub', 'node_modules', '.git'],
        '/r/a/.claude': ['settings.json'],
        '/r/a/sub': ['AGENTS.md'],
        '/r/a/node_modules': ['CLAUDE.md'],
        '/r/a/.git': ['config'],
      };
      const facts = await placed(folders, host);
      expect(facts?.capped).toBe(false);
      expect(facts?.paths.map((path) => slashed(path)).sort()).toEqual([
        '/r/b/.claude',
        '/r/b/.claude/settings.json',
        '/r/b/sub/AGENTS.md',
      ]);
    },
  );

  it('L09 §5.15: a file says nothing, and too many entries are said', async () => {
    expect(await placed({ '/r': ['a'] })).toBeUndefined();
    const many = Array.from({ length: 10_001 }, (_, k) => `f${k.toString()}`);
    expect(await placed({ '/r/a': many })).toEqual({ paths: [], capped: true });
  });
});
