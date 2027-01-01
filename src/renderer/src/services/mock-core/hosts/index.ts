import { KodaError } from '@koda/contracts/errors';
import { cloneOnHost } from '../code/on-host';
import type { MockContext, MockHandler, MockHandlers } from '../handlers/types';
import { resolveDeferred } from '../inbox/deferred';
import { fail, optionalKey, result, str } from '../kernel';
import type { InputOf } from '../../procedures';
import { coreHandlers } from './host-core';
import { runtimeHandlers } from './host-runtimes';
import { autonomyHandlers, owedView } from './autonomy';
import { create, update } from './edit';
import { forwardHandlers } from './forwards';
import { connect, drop, need } from './link';
import { ALIASES } from './peer';
import { testHost } from './test-run';
import type { MockHost } from './state';
import { metrics } from './streams';
import { detailView, hostView } from './view';
import { peerOf, release, trust } from './way';

/** `hosts.*` (L24b §3.1), as far as the Core serves it. */

const target = (input: Record<string, unknown>, { state }: MockContext) =>
  state.hosts.get(str(input, 'id'));

const answer = (host: MockHost, ctx: MockContext) =>
  result(detailView(host, ctx.state.hosts, ctx.clientId), ctx.state.hosts.changed(host.id));

/** One command for one key, and the host as it is afterwards. */
const command =
  (
    path: string,
    work: (host: MockHost, input: Record<string, unknown>, ctx: MockContext) => void,
  ) =>
  (input: Record<string, unknown>, ctx: MockContext) =>
    ctx.kernel.once(optionalKey(input), path, () => {
      const host = target(input, ctx);
      work(host, input, ctx);
      return answer(host, ctx);
    });

const owed = (host: MockHost, reachable: boolean, ctx: MockContext) => ({
  ...owedView(host, ctx),
  reachable,
});

/** True when nothing of Koda is left there. */
async function clean(host: MockHost, ctx: MockContext): Promise<boolean> {
  if (!host.capabilities) return true;
  host.cleanupPending = true;
  if (host.link.state !== 'online') await connect(ctx, host).catch(() => undefined);
  const online = host.link.state === 'online';
  if (online && host.corePlace !== undefined && host.corePlace !== peerOf(host).key.sha256)
    host.cleanupError = { code: 'host.place_changed' };
  host.cleanupPending = !online || host.cleanupError !== undefined;
  if (!host.cleanupPending) delete host.corePlace;
  return !host.cleanupPending;
}

const archive: MockHandler = async (input, ctx) => {
  const host = target(input, ctx);
  const { hosts, code } = ctx.state;
  const behind = hosts.used().filter((row) => row.jumpHostId === host.id).length;
  const worktrees = [...code.repos.values()].filter((repo) => repo.hostId === host.id).length;
  if (host.kind === 'local' || host.runs + worktrees + behind > 0)
    throw new KodaError('host.in_use', {
      params: { runs: host.runs, worktrees, hosts: behind },
    });
  ctx.state.installs.removeAll(host.id, 'host_archived');
  const done = await clean(host, ctx);
  if (done) ctx.state.installs.forget(host.id);
  host.archivedAt ??= ctx.kernel.iso();
  drop(ctx, host, 'removed');
  const value = { ok: true, cleanup: done ? 'done' : 'pending', owed: owed(host, done, ctx) };
  return result(value, hosts.changed(host.id));
};

const forget: MockHandler = async (input, ctx) => {
  const host = target(input, ctx);
  if (host.runs > 0) fail('host.busy');
  const removed = await clean(host, ctx);
  if (removed) {
    host.core = { state: 'none' };
    ctx.state.installs.forget(host.id);
  }
  const left = owed(host, removed, ctx);
  if (removed) delete host.adminUndo;
  return result(
    { removed, unreachable: !removed && !left.cleanupError, owed: left },
    ctx.state.hosts.changed(host.id),
  );
};

const FOLDERS = ['code', 'code/api', 'code/web', 'Documents', 'Downloads'];

const browse: MockHandler = async (input, ctx) => {
  const host = target(input, ctx);
  await need(ctx, host);
  const home = host.capabilities?.folders?.home ?? '/home/dev';
  const path = str(input, 'path')
    .replace(/^~/, home)
    .replaceAll('\\', '/')
    .replace(/(.)\/+$/, '$1');
  const known = [home.replaceAll('\\', '/')].flatMap((root) => [
    ...root.split('/').map((_, at, parts) => parts.slice(0, at + 1).join('/') || '/'),
    ...FOLDERS.map((folder) => `${root}/${folder}`),
  ]);
  if (!known.includes(path)) fail('host.path_denied');
  const inside = path === '/' ? '/' : `${path}/`;
  const names = known
    .filter((one) => one !== path && one.startsWith(inside))
    .map((one) => one.slice(inside.length).split('/')[0] ?? '');
  const entries = [...new Set(names)].sort().map((name) => ({ name, kind: 'dir' }));
  return { entries, truncated: false };
};

export const hostHandlers: MockHandlers = {
  'hosts.list': (input, { state, kernel }) =>
    [...state.hosts.rows.values()]
      .filter(({ archivedAt }) => input.includeArchived === true || !archivedAt)
      .filter(({ hidden }) => input.includeHidden === true || !hidden)
      .map((host) => hostView(host, kernel)),
  'hosts.get': (input, ctx) => detailView(target(input, ctx), ctx.state.hosts, ctx.clientId),
  'hosts.sshConfigAliases': () => ALIASES,
  'hosts.create': (input, ctx) =>
    ctx.kernel.once(optionalKey(input), 'hosts.create', () =>
      answer(create(ctx, (input as InputOf<'hosts.create'>).host), ctx),
    ),
  'hosts.update': command('hosts.update', (host, input, ctx) =>
    update(ctx, host, input as InputOf<'hosts.update'>),
  ),
  'hosts.archive': archive,
  'hosts.forget': forget,
  'hosts.test': async (input, ctx) =>
    result(await testHost(ctx, (input as InputOf<'hosts.test'>).target), ctx.kernel.head),
  'hosts.trustKey': command('hosts.trustKey', (host, input, ctx) => {
    const { state, via } = host.link;
    trust(host, input.sha256, ctx.kernel.iso());
    // The state of a host behind another one is not its own.
    if (via) return;
    release(ctx.state.hosts, host);
    if (state !== 'awaiting_trust' && state !== 'blocked') return;
    host.link.state = 'idle';
    void connect(ctx, host).catch(() => undefined);
  }),
  'hosts.confirmProxyCommand': command('hosts.confirmProxyCommand', (host, input, ctx) => {
    if (!host.proxyCommand || host.proxyCommand.sha256 !== input.sha256)
      fail('host.proxy_command_unconfirmed');
    host.proxyCommand.confirmed = true;
    drop(ctx, host, 'edited');
    release(ctx.state.hosts, host);
  }),
  'hosts.connect': async (input, ctx) => {
    const host = target(input, ctx);
    if (host.kind === 'ssh') await connect(ctx, host, host);
    return answer(host, ctx);
  },
  'hosts.disconnect': command('hosts.disconnect', (host, _input, ctx) =>
    drop(ctx, host, 'disconnect'),
  ),
  'hosts.probe': async (input, ctx) => {
    const host = target(input, ctx);
    if (host.kind === 'local') fail('host.not_found');
    await need(ctx, host);
    const { capabilities } = host;
    if (!capabilities) fail('host.offline');
    host.capabilities = { ...capabilities, probedAt: ctx.kernel.iso() };
    return result(host.capabilities, ctx.state.hosts.changed(host.id));
  },
  'hosts.reattachMirror': (input, ctx) =>
    ctx.kernel.once(optionalKey(input), 'hosts.reattachMirror', () => {
      const sessionId = ctx.sim.mirrors.reattach(str(input, 'conversationId'));
      return result({ sessionId }, ctx.kernel.head);
    }),
  ...coreHandlers,
  ...runtimeHandlers,
  'hosts.resolveDeferred': (input, ctx) =>
    ctx.kernel.once(optionalKey(input), 'hosts.resolveDeferred', () => resolveDeferred(input, ctx)),
  'hosts.metrics': metrics,
  'hosts.browse': browse,
  'code.cloneOnHost': (input, ctx) =>
    ctx.kernel.once(optionalKey(input), 'code.cloneOnHost', () =>
      cloneOnHost(input as InputOf<'code.cloneOnHost'>, ctx),
    ),
  ...forwardHandlers,
  ...autonomyHandlers,
};
