import * as z from 'zod';
import type { ProbeRunner } from '../processes';
import { KodaError } from '../kernel';
import type { TailnetFront } from './ports';

/** The name of this computer in the tailnet, over the user's own Tailscale (L24 §5.1). */

const TIMEOUT_MS = 10_000;
const MAX_BYTES = 4 * 1024 * 1024;
const HTTPS = '443';
/** Where the installers put the program when it is not on the path. */
const PLACES: Partial<Record<NodeJS.Platform, readonly string[]>> = {
  darwin: ['/Applications/Tailscale.app/Contents/MacOS/Tailscale'],
  win32: ['C:\\Program Files\\Tailscale\\tailscale.exe'],
};

export type TailscaleProblem =
  | 'missing'
  | 'signed_out'
  | 'https_disabled'
  /** Something else of the user has the address already. */
  | 'in_use'
  /** Funnel would make the address public. */
  | 'funnel'
  | 'failed';
const problem = (reason: TailscaleProblem) =>
  new KodaError('remote.tailscale_unavailable', { params: { reason } });

const Status = z.object({
  BackendState: z.string(),
  Self: z.object({ DNSName: z.string().max(260) }).nullish(),
  CertDomains: z.array(z.string()).nullish(),
});
const Serve = z.object({
  Web: z
    .record(
      z.string(),
      z.object({ Handlers: z.record(z.string(), z.object({ Proxy: z.string().optional() })) }),
    )
    .nullish(),
  TCP: z.record(z.string(), z.object({ HTTPS: z.boolean().optional() })).nullish(),
  AllowFunnel: z.record(z.string(), z.boolean()).nullish(),
});
const NAME = /^(?:[a-z0-9-]{1,63}\.)+ts\.net$/;

export function createTailnet(deps: {
  runner: ProbeRunner;
  platform: NodeJS.Platform;
}): TailnetFront {
  /** What this process added. It is the only thing that it removes. */
  let added: { host: string; target: string } | undefined;

  async function run(args: readonly string[]): Promise<string> {
    for (const command of ['tailscale', ...(PLACES[deps.platform] ?? [])]) {
      const { exitCode, stdout, notFound } = await deps.runner.run(
        command,
        args,
        TIMEOUT_MS,
        MAX_BYTES,
      );
      if (notFound) continue;
      if (exitCode !== 0) throw problem('failed');
      return stdout;
    }
    throw problem('missing');
  }
  async function read<T>(schema: z.ZodType<T>, args: readonly string[]): Promise<T> {
    const text = await run(args);
    try {
      return schema.parse(JSON.parse(text.trim() === '' ? '{}' : text));
    } catch {
      throw problem('failed');
    }
  }
  async function nameOf(): Promise<string> {
    const status = await read(Status, ['status', '--json']);
    if (status.BackendState !== 'Running') throw problem('signed_out');
    const name = status.Self?.DNSName.replace(/\.$/, '').toLowerCase() ?? '';
    if (!NAME.test(name) || !status.CertDomains?.includes(name)) throw problem('https_disabled');
    return name;
  }
  async function served(host: string) {
    const { Web, TCP, AllowFunnel } = await read(Serve, ['serve', 'status', '--json']);
    const handlers = Web?.[host]?.Handlers;
    const port = TCP?.[HTTPS];
    return {
      taken: port !== undefined && port.HTTPS !== true,
      root: handlers?.['/'],
      funnel: AllowFunnel?.[host] === true,
    };
  }

  return {
    async up(port) {
      const name = await nameOf();
      const host = `${name}:${HTTPS}`;
      const target = `http://127.0.0.1:${port.toString()}`;
      const { taken, root, funnel } = await served(host);
      if (funnel) throw problem('funnel');
      // The same mapping can be there from a Core that ended without a goodbye.
      if (taken || (root && root.Proxy !== target)) throw problem('in_use');
      added = { host, target };
      await run(['serve', '--bg', `--https=${HTTPS}`, '--set-path=/', target]);
      return `https://${name}`;
    },
    async check() {
      if (!added) return;
      // Whoever turned it on cannot be asked, and a Tailscale that does not answer lets nobody in.
      const now = await served(added.host).catch(() => undefined);
      if (now?.funnel) throw problem('funnel');
    },
    async down() {
      const mine = added;
      added = undefined;
      if (!mine) return;
      const { root } = await served(mine.host);
      // The user can have put something else there since.
      if (root?.Proxy !== mine.target) return;
      await run(['serve', `--https=${HTTPS}`, '--set-path=/', 'off']);
    },
  };
}
