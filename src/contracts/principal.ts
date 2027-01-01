/**
 * Who is asking (L00 §4.2). Assigned by the Core from the channel, never from input. The union is
 * final as of contract 0.2: `pairing`, `webhook:<rtn_id>` and `host:<namespace>` exist from M1 even
 * though no M1 channel produces them.
 *
 * | Principal          | Meaning                                                                    |
 * | ------------------ | -------------------------------------------------------------------------- |
 * | `local-desktop`    | the renderer of this app on this machine (also dev attach, L01 §5.13)      |
 * | `device:<dev_id>`  | a paired remote client (L24)                                               |
 * | `host:<hst_id>`    | another Core talking to this one (remote host link, L24b)                  |
 * | `host:<namespace>` | on a host Core: the desktop Core of that namespace (L24b §3.2)             |
 * | `webhook:<aut_id>` | an inbound webhook delivery to an automation; `webhook:<rtn_id>` a routine |
 * | `pairing`          | a device mid-pairing; only procedures whose meta names it (L01 §5.9)       |
 * | `system`           | the Core itself, and main's bridge-internal client (L01 §3.6)              |
 * | `agent:<agt_id>`   | an agent acting through a tool, within a run (in-process only)             |
 */
export type Principal =
  | 'local-desktop'
  | 'system'
  | 'pairing'
  | `device:${string}`
  | `host:${string}`
  | `webhook:${string}`
  | `agent:${string}`;

export type PrincipalKind =
  'local-desktop' | 'system' | 'pairing' | 'device' | 'host' | 'webhook' | 'agent';

/** Kinds that reach the Core over a remote channel (audit of `client.connected`, L01 §3.5). */
export const REMOTE_PRINCIPAL_KINDS: readonly PrincipalKind[] = ['device', 'host', 'pairing'];

export function principalKind(principal: Principal): PrincipalKind {
  const cut = principal.indexOf(':');
  if (cut < 0) return principal as 'local-desktop' | 'system' | 'pairing';
  return principal.slice(0, cut) as PrincipalKind;
}

export function isRemotePrincipal(principal: Principal): boolean {
  return REMOTE_PRINCIPAL_KINDS.includes(principalKind(principal));
}
