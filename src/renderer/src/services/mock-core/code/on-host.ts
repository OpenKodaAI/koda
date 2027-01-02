import type { InputOf } from '../../procedures';
import type { MockContext } from '../handlers/types';
import { connect } from '../hosts/link';
import type { MockHost } from '../hosts/state';
import { fail } from '../kernel';
import { cloneInfo, enrol } from './enrol';

/** What a person can type for a folder of a host; a grant of this computer is none (R4856). */
const FOLDER = /^(?:[/~]|[A-Za-z]:[\\/])/;

/** The host, connected as the first project on it needs. */
async function ready(ctx: MockContext, hostId: string): Promise<MockHost> {
  const host = ctx.state.hosts.get(hostId);
  if (host.kind === 'local' || host.archivedAt) fail('host.not_found');
  if (host.link.state !== 'online') await connect(ctx, host).catch(() => fail('host.offline'));
  return host;
}

/** The folders of a host here that are no repository. */
const PLAIN = new Set(['Documents', 'Downloads']);

function place(host: MockHost, path: string) {
  const home = host.capabilities?.folders?.home ?? '/home/dev';
  const realpath = path.replace(/^~/, home).replace(/(.)[\\/]+$/, '$1');
  const folder = realpath.split(/[\\/]/).at(-1) ?? '';
  if (!folder || /^[A-Za-z]:$/.test(folder)) fail('code.path_denied');
  if (realpath === home) fail('folder.forbidden');
  return { hostId: host.id, realpath, folder, files: [], git: !PLAIN.has(folder) };
}

/** `code.addProject` for a folder that is on a host. */
export async function addOnHost(hostId: string, path: string, ctx: MockContext) {
  if (!FOLDER.test(path)) fail('code.path_denied');
  const at = place(await ready(ctx, hostId), path);
  return enrol(ctx, { name: at.folder, host: 'local', owner: 'local' }, at);
}

/** `code.cloneOnHost` (L24b §3.1). The address is refused before the host hears of it. */
export async function cloneOnHost(i: InputOf<'code.cloneOnHost'>, ctx: MockContext) {
  const named = cloneInfo(i.url);
  if (i.dir !== undefined && !FOLDER.test(i.dir)) fail('code.path_denied');
  const at = place(await ready(ctx, i.hostId), `${i.dir ?? '~/koda'}/${named.name}`);
  return enrol(ctx, named, at);
}
