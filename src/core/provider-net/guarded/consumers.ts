/**
 * The per-consumer limits of `net.guardedFetch` (L03 §5.11 consumer table). The address rules are
 * the same for every consumer (`address.ts`); what differs is listed here and nowhere else.
 */

export type GuardedConsumer =
  | 'link-preview'
  | 'image-proxy'
  | 'block-resolve'
  | 'web-fetch'
  | 'knowledge-link'
  | 'mcp-oauth'
  | 'push'
  | 'model-download'
  | 'catalogue';

export interface ConsumerPolicy {
  /** Ports a URL may name (the default port of its scheme when it names none). */
  ports: readonly number[];
  /** `https` only (no `http` hop at all). */
  httpsOnly: boolean;
  /** Redirect hops followed; each hop is re-checked. */
  redirects: number;
  connectMs: number;
  totalMs: number;
  /** Decoded body cap (a caller may ask for less, never more). */
  maxBytes: number;
  userAgent: string;
  accept: string;
  /** Every hop must also match `media_allowlist` (L03 §5.10). */
  mediaAllowlist: boolean;
  /** Content types the response may have (`null` = any); compared without parameters. */
  contentTypes: readonly string[] | null;
}

const MIB = 1024 * 1024;
const KIB = 1024;
const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif'];
const HTML_ACCEPT = 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.8';

const preview = {
  ports: [80, 443],
  httpsOnly: false,
  redirects: 3,
  connectMs: 3_000,
  totalMs: 8_000,
  maxBytes: MIB,
  userAgent: 'Koda-Preview/1',
  accept: HTML_ACCEPT,
  mediaAllowlist: false,
  contentTypes: null,
} as const satisfies ConsumerPolicy;

export const CONSUMERS: Readonly<Record<GuardedConsumer, ConsumerPolicy>> = {
  'link-preview': preview,
  'image-proxy': {
    ...preview,
    maxBytes: 10 * MIB,
    accept: IMAGE_TYPES.join(','),
    mediaAllowlist: true,
    contentTypes: IMAGE_TYPES,
  },
  'block-resolve': { ...preview, mediaAllowlist: true },
  'web-fetch': {
    ports: [80, 443, 8080, 8443],
    httpsOnly: false,
    redirects: 5,
    connectMs: 5_000,
    totalMs: 30_000,
    maxBytes: 10 * MIB,
    userAgent: 'Koda-Agent/1',
    accept: HTML_ACCEPT,
    mediaAllowlist: false,
    contentTypes: null,
  },
  'knowledge-link': {
    ports: [80, 443],
    httpsOnly: false,
    redirects: 5,
    connectMs: 5_000,
    totalMs: 30_000,
    maxBytes: 10 * MIB,
    userAgent: 'Koda-Knowledge/1',
    accept: HTML_ACCEPT,
    mediaAllowlist: false,
    contentTypes: null,
  },
  'mcp-oauth': {
    ports: [443],
    httpsOnly: true,
    redirects: 0,
    connectMs: 5_000,
    totalMs: 15_000,
    maxBytes: 256 * KIB,
    userAgent: 'Koda-MCP/1',
    accept: 'application/json',
    mediaAllowlist: false,
    contentTypes: null,
  },
  push: {
    ports: [443],
    httpsOnly: true,
    redirects: 0,
    connectMs: 5_000,
    totalMs: 10_000,
    maxBytes: 4 * KIB,
    userAgent: 'Koda-Push/1',
    accept: '*/*',
    mediaAllowlist: false,
    contentTypes: null,
  },
  'model-download': {
    ports: [443],
    httpsOnly: true,
    redirects: 3,
    connectMs: 10_000,
    totalMs: 120_000,
    maxBytes: 128 * MIB,
    userAgent: 'Koda-Models/1',
    accept: 'application/octet-stream,application/json,*/*',
    mediaAllowlist: false,
    contentTypes: null,
  },
  catalogue: {
    ports: [443],
    httpsOnly: true,
    redirects: 0,
    connectMs: 5_000,
    totalMs: 15_000,
    maxBytes: 25 * 1_000_000,
    userAgent: 'Koda-Catalogue/1',
    accept: 'application/json',
    mediaAllowlist: false,
    contentTypes: ['application/json'],
  },
};
