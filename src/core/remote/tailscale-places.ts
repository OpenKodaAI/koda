import * as z from 'zod';
import type { ServeConfig, TailscaleProblem, TailscaleStatus } from './tailscale-cli';

/** What the answers of Tailscale mean for Koda (L24 §5.1). Pure. */

/** The mapping that Koda made last, kept over restarts. `target` is null once it was taken away. */
export const TailnetRecordSchema = z.object({
  name: z.string().max(260),
  port: z.int().min(1).max(65_535),
  target: z.string().max(260).nullable(),
});
export type TailnetRecord = z.infer<typeof TailnetRecordSchema>;

/** A tailnet takes any port. Of these, Funnel can open the first two, and it is looked for at all. */
export const SERVE_PORTS = [443, 8_443, 9_443, 10_443, 11_443] as const;

const NAME = /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9]$/;
const OFF: Partial<Record<string, TailscaleProblem>> = {
  NeedsLogin: 'signed_out',
  NeedsMachineAuth: 'needs_approval',
  Stopped: 'stopped',
  Starting: 'starting',
  NoState: 'starting',
};

/** `serve --bg` came with 1.52. A version that cannot be read is tried. */
function outdated(version: string | undefined): boolean {
  const [, major, minor] = /^(\d+)\.(\d+)\b/.exec(version ?? '') ?? [];
  if (major === undefined || minor === undefined) return false;
  return Number(major) < 1 || (major === '1' && Number(minor) < 52);
}

/** The name of this computer, and what the person has to do before it is an address. */
type Named =
  | { name: string; why?: undefined }
  | { name: string; why: 'https_disabled' }
  | { name?: undefined; why: TailscaleProblem };
export function nameIn(status: TailscaleStatus): Named {
  if (status.BackendState !== 'Running') return { why: OFF[status.BackendState] ?? 'failed' };
  if (outdated(status.Version)) return { why: 'outdated' };
  const name = status.Self?.DNSName.replace(/\.$/, '').toLowerCase() ?? '';
  if (!NAME.test(name)) return { why: 'https_disabled' };
  // The names that have certificates. Of them all, a phone believes only these.
  const sure = status.CertDomains?.some((domain) => domain.toLowerCase() === name) ?? false;
  return sure ? { name } : { name, why: 'https_disabled' };
}

export const hostOf = (name: string, port: number) => `${name}:${port.toString()}`;
export const originOf = (name: string, port: number) =>
  port === 443 ? `https://${name}` : `https://${hostOf(name, port)}`;
export const targetOf = (port: number) => `http://127.0.0.1:${port.toString()}`;

export const proxyAt = (config: ServeConfig, host: string) =>
  config.Web?.[host]?.Handlers?.['/']?.Proxy;
export const isPublic = (config: ServeConfig, host: string) =>
  config.AllowFunnel?.[host] === true ||
  Object.values(config.Foreground ?? {}).some(({ AllowFunnel }) => AllowFunnel?.[host] === true);

interface Own {
  name: string;
  target: string;
  record: TailnetRecord | undefined;
}
/** Made by Koda: it leads to this listener, or it is exactly what was written down before. */
function isOurs(host: string, proxy: string | undefined, { target, record }: Own): boolean {
  if (proxy === undefined) return false;
  if (proxy === target) return true;
  return record?.target === proxy && host === hostOf(record.name, record.port);
}

/**
 * Whether anything of the user is at this port. Another path counts too: one address is one origin, so
 * that page could read the keys of the phone, and the service worker of Koda would answer for it (R5902).
 */
function takenAt(port: number, config: ServeConfig, own: Own): boolean {
  const at = port.toString();
  const tcp = config.TCP?.[at];
  if (tcp && tcp.HTTPS !== true) return true;
  if (Object.values(config.Foreground ?? {}).some(({ TCP }) => TCP?.[at])) return true;
  // What is left of an earlier name of this computer answers nobody.
  const host = hostOf(own.name, port);
  return Object.entries(config.Web?.[host]?.Handlers ?? {}).some(
    ([path, handler]) => path !== '/' || !isOurs(host, handler?.Proxy, own),
  );
}

/** The port of last time comes first, because it is a part of the address that the phones know. */
export function portFor(config: ServeConfig, own: Own): number | TailscaleProblem {
  const ports = new Set([...(own.record ? [own.record.port] : []), ...SERVE_PORTS]);
  for (const port of ports) {
    if (takenAt(port, config, own)) continue;
    const host = hostOf(own.name, port);
    if (!isPublic(config, host)) return port;
    // Somebody opened the address of Koda itself, and has to hear of it.
    if (proxyAt(config, host) !== undefined) return 'funnel';
  }
  return 'in_use';
}
