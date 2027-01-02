import { shopifyTools } from './shopify';
import { graphCalendarTools } from './graph-calendar';
import { graphFileTools } from './graph-files';
import { graphMailTools } from './graph-mail';
import { graphTeamsTools } from './graph-teams';
import { calendarTools } from './calendar';
import { youtubeTools } from './youtube';
import { gmailTools } from './gmail';
import { discordTools, telegramTools, whatsappTools } from './chat';
import { zoomTools } from './producer';
import { revoke } from './revoke';
import { dropboxTools, driveTools, trelloTools } from './vendor-tools';
import { browse, snapshot, readFile } from './snapshot';
import { bitbucketTools, vercelTools, intercomTools } from './mixed';
import { KodaError } from '../../kernel';
import { githubTools } from './github';
import { gitlabTools, pushBranch } from './gitlab';
import type { Handlers } from './operation';
import { binding, unavailable } from './auth';
import { identity, probe } from './identity';
import type { NativeConnectors, NativeContext, NativeDeps } from './ports';
import { guarded } from './request';
export { authorize as authorizeNative } from './auth';
export { WHATSAPP_API } from './chat';
export type * from './ports';
export { nativeRequestTimeoutMs, fileLimit as nativeFileLimit } from './request';
function implementationsFor(deps: NativeDeps) {
  const implementations = new Map<string, Handlers>([
    ['shopify', shopifyTools],
    ['bitbucket', bitbucketTools],
    ['intercom', intercomTools],
    ['vercel', vercelTools],
    ['dropbox', dropboxTools],
    ['google-drive', driveTools],
    ['trello', trelloTools],
    ['google-calendar', calendarTools],
    ['youtube', youtubeTools],
    ['discord', discordTools],
    ['telegram', telegramTools],
    ['whatsapp', whatsappTools],
    ['gmail', gmailTools],
    ['zoom', zoomTools],
    [
      'microsoft',
      { ...graphFileTools, ...graphMailTools, ...graphCalendarTools, ...graphTeamsTools },
    ],
    ['github', githubTools],
    [
      'gitlab',
      deps.scopedPush || deps.pushBranch
        ? { ...gitlabTools, push_branch: pushBranch }
        : gitlabTools,
    ],
  ]);
  return implementations;
}
export function createNativeConnectors(deps: NativeDeps): NativeConnectors {
  const implementations = implementationsFor(deps);
  const closed = new AbortController();
  const identify = (ctx: NativeContext) =>
    guarded(deps, ctx, closed.signal, (c) => {
      if (c.id === 'gitlab' && binding(deps, ctx).method.type === 'token') return probe(c);
      return identity(c);
    });
  return {
    definitions(id) {
      const handlers = implementations.get(id);
      return (deps.catalogue.get(id).native?.tools ?? []).flatMap((t) => {
        const handler = handlers?.[t.name];
        if (!handler?.input) return [];
        const classes =
          deps.scopedPush && id === 'gitlab' && t.name === 'push_branch'
            ? [...new Set([...t.classes, 'publish' as const, 'network' as const])]
            : t.classes;
        return [{ ...t, classes, input: handler.input }];
      });
    },
    async execute(ctx, name, args) {
      const handlers = implementations.get(ctx.integrationId);
      const tool = handlers && Object.hasOwn(handlers, name) ? handlers[name] : undefined;
      if (
        !tool ||
        !deps.catalogue.get(ctx.integrationId).native?.tools.some((t) => t.name === name)
      )
        throw new KodaError('tool.not_found');
      const run = tool.prepare(args);
      ctx.claim?.(name, args);
      try {
        return await guarded(deps, ctx, closed.signal, run);
      } finally {
        ctx.dispose?.();
      }
    },
    browse(ctx, input) {
      return guarded(deps, ctx, closed.signal, (c) => browse(c, ctx, input));
    },
    changes(ctx, selected, cursor, signal) {
      return guarded(deps, ctx, AbortSignal.any([signal, closed.signal]), (c) =>
        snapshot(c, ctx, selected, cursor),
      );
    },
    readFile(ctx, id, mime, signal) {
      return guarded(deps, ctx, AbortSignal.any([signal, closed.signal]), (c) =>
        readFile(c, id, mime),
      );
    },
    identity: identify,
    async probeApi(ctx) {
      if (binding(deps, ctx).method.type !== 'token') return unavailable();
      return guarded(deps, ctx, closed.signal, probe);
    },
    async test(ctx) {
      await identify(ctx);
    },
    async revoke(ctx) {
      const { method } = binding(deps, ctx);
      if (
        ['google-drive', 'trello', 'dropbox', 'gmail', 'google-calendar', 'youtube'].includes(
          ctx.integrationId,
        ) &&
        !(ctx.integrationId === 'youtube' && method.type === 'token')
      )
        return guarded(deps, ctx, closed.signal, (c) => revoke(c, ctx));
      return method.type === 'cli' ? 'cli' : 'manual';
    },
    close() {
      closed.abort();
    },
  };
}
