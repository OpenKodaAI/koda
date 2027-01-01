import { lookup } from 'node:dns/promises';
import { BlockList, connect, isIP, SocketAddress, type Socket } from 'node:net';
import { networkInterfaces } from 'node:os';
import type { EgressDialer } from './ports';

/**
 * The upstream side of an allowed connection. The host is on a list by name, but whoever controls
 * its DNS controls what it resolves to, so every A/AAAA answer is checked and the connection is
 * pinned to a checked address (the L03 SSRF rule, applied to shell egress; `isDeniedAddress`).
 */

const DENIED_V4 = new BlockList();
for (const [net, bits] of [
  ['0.0.0.0', 8], // unspecified
  ['10.0.0.0', 8], // private (RFC 1918)
  ['100.64.0.0', 10], // carrier-grade NAT (Tailscale and other overlays)
  ['127.0.0.0', 8], // loopback (Koda's own ports)
  ['169.254.0.0', 16], // link-local, metadata
  ['172.16.0.0', 12], // private
  ['192.0.0.0', 24], // IETF protocol assignments (192.0.0.192 metadata)
  ['192.168.0.0', 16], // private
  ['198.18.0.0', 15], // benchmarking
  ['224.0.0.0', 4], // multicast
  ['240.0.0.0', 4], // reserved, broadcast
] as const) {
  DENIED_V4.addSubnet(net, bits, 'ipv4');
}
for (const address of ['100.100.100.200', '168.63.129.16']) DENIED_V4.addAddress(address, 'ipv4');

const DENIED_V6 = new BlockList();
for (const [net, bits] of [
  ['::', 128], // unspecified
  ['::1', 128], // loopback
  ['fc00::', 7], // unique local (private)
  ['fe80::', 10], // link-local
  ['ff00::', 8], // multicast
  ['fd00:ec2::', 32], // AWS metadata
  ['2002::', 16], // 6to4: carries an IPv4 address, deprecated
  ['2001::', 32], // Teredo: carries an IPv4 address, deprecated
  ['100::', 64], // discard
] as const) {
  DENIED_V6.addSubnet(net, bits, 'ipv6');
}

/** The IPv4 address an IPv6 answer carries: mapped, compatible or NAT64 (`64:ff9b::/96`). */
function embeddedV4(address: string): string | null {
  const lower = address.toLowerCase();
  const dotted = /^(?:::ffff:|::|64:ff9b::)(\d+\.\d+\.\d+\.\d+)$/.exec(lower);
  if (dotted) return dotted[1] ?? null;
  const hex = /^(?:::ffff:|::|64:ff9b::)([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(lower);
  if (!hex) return null;
  const hi = parseInt(hex[1] ?? '0', 16);
  const lo = parseInt(hex[2] ?? '0', 16);
  return [hi >> 8, hi & 255, lo >> 8, lo & 255].join('.');
}

/** This host's own addresses: a service bound to `0.0.0.0` answers on each of them. */
export function ownAddresses(): Set<string> {
  const out = new Set<string>();
  for (const list of Object.values(networkInterfaces())) {
    for (const entry of list ?? []) out.add(entry.address.toLowerCase().split('%')[0] ?? '');
  }
  return out;
}

/**
 * The L03 SSRF rule applied to shell egress (L09 §5.11; adv-m3 guardrails #11): private,
 * carrier-grade NAT, loopback, link-local, metadata, multicast and reserved ranges are refused,
 * an IPv6 answer that carries an IPv4 address is judged by that address, and so is any address
 * of this host's own interfaces.
 */
export function isDeniedAddress(
  address: string,
  own: ReadonlySet<string> = ownAddresses(),
): boolean {
  const family = isIP(address);
  if (family === 0) return true;
  if (own.has(address.toLowerCase())) return true;
  if (family === 4) return DENIED_V4.check(address, 'ipv4');
  const canonical = new SocketAddress({ address, family: 'ipv6' }).address;
  if (own.has(canonical)) return true;
  const v4 = embeddedV4(canonical);
  if (v4 !== null) return isIP(v4) !== 4 || DENIED_V4.check(v4, 'ipv4') || own.has(v4);
  return DENIED_V6.check(address, 'ipv6');
}

export class DeniedAddressError extends Error {
  constructor() {
    super('resolved to a denied address');
    this.name = 'DeniedAddressError';
  }
}

export function createDialer(): EgressDialer {
  return {
    async connect(host, port) {
      const answers = isIP(host)
        ? [{ address: host }]
        : await lookup(host, { all: true, verbatim: true });
      const own = ownAddresses();
      if (answers.length === 0 || answers.some((a) => isDeniedAddress(a.address, own))) {
        throw new DeniedAddressError();
      }
      const address = answers[0]?.address ?? host;
      return new Promise<Socket>((resolve, reject) => {
        const socket = connect({ host: address, port });
        socket.once('connect', () => resolve(socket));
        socket.once('error', reject);
      });
    },
  };
}
