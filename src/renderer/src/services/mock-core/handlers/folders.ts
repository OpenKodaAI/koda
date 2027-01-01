import { fail, optionalKey, result, str } from '../kernel';
import { MOCK_SETTINGS_ENV } from '../settings-defaults';
import { paginate } from './lists';
import type { MockHandlers } from './types';

const SYSTEM = /^\/(etc|usr|System|Library|private\/etc|bin|sbin)(\/|$)/;

function folder(path: string) {
  if (!path.startsWith('/')) fail('fs.not_found');
  const parts: string[] = [];
  for (const part of path.normalize('NFC').split('/')) {
    if (part === '..') parts.pop();
    else if (part && part !== '.') parts.push(part);
  }
  return '/' + parts.join('/');
}

export const folderHandlers: MockHandlers = {
  'folders.list': (_input, ctx) => ({
    items: [...ctx.state.trustedFolders.values()].sort((a, b) => a.path.localeCompare(b.path)),
  }),
  'folders.trust': (input, ctx) =>
    ctx.kernel.once(optionalKey(input), 'folders.trust', () => {
      const path = folder(str(input, 'path'));
      const home = String(MOCK_SETTINGS_ENV.homeDir);
      if (path === '/' || path === home || home.startsWith(path + '/') || SYSTEM.test(path))
        fail('folder.forbidden');
      if (ctx.state.vault.state !== 'unlocked') fail('vault.unavailable');
      ctx.state.trustedFolders.set(path, { path, grantedAt: ctx.kernel.iso() });
      const value = { path, configFiles: [] };
      ctx.state.audit('folder.trusted', null, null, value);
      return result(value, ctx.kernel.change('vault', path));
    }),
  'folders.untrust': (input, ctx) =>
    ctx.kernel.once(optionalKey(input), 'folders.untrust', () => {
      const path = folder(str(input, 'path'));
      if (ctx.state.trustedFolders.delete(path)) {
        ctx.state.audit('folder.untrusted', null, null, { path });
        ctx.kernel.change('vault', path, 'delete');
      }
      return result({ ok: true }, ctx.kernel.head);
    }),
  'audit.list': (input, ctx) => {
    const from = typeof input.from === 'string' ? Date.parse(input.from) : -Infinity;
    const to = typeof input.to === 'string' ? Date.parse(input.to) : Infinity;
    if (from > to) fail('rpc.invalid_input');
    const rows = ctx.state.auditLog.filter(
      ({ at }) => Date.parse(at) >= from && Date.parse(at) <= to,
    );
    return paginate(rows, input, 100, 100);
  },
};
