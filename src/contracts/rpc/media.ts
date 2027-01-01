import { oc } from '@orpc/contract';
import * as z from 'zod';
import { LinkPreviewSchema } from '../entities/message-blocks';
import { MessageIdSchema } from '../entities/session';
import { defineTopics, type ProcedureMeta } from '../procedure-meta';
import { commandInput, commandResult, OkResultSchema } from './feed';

/**
 * Remote images (L03 §3, §5.10): no remote URL is ever loaded by the renderer; a placeholder
 * offers **Load once** (`media.allowOnce`, a token for that one URL, served through
 * `koda-img://proxy/<base64url(url)>?t=<token>`) and **Always load from this host**
 * (`media.addHost`, a host-wide user row of `media_allowlist`). Both are local-only: each widens
 * what the Core fetches.
 */

/** An absolute `http(s)` URL as a block stores it (other schemes fail `net.blocked_scheme`). */
const RemoteUrl = z.string().min(1).max(2_048);

/** `media.allowOnce` — errors: `net.blocked_scheme`, `rpc.invalid_input`. */
export const AllowOnceInputSchema = commandInput({ url: RemoteUrl });
/**
 * The command result every command returns (L00 §4.3): `value.token` is opaque, single URL, valid
 * 10 min (L03 §3); `changeSeq` is the feed head (the token is in memory: nothing is written).
 */
export const AllowOnceOutputSchema = commandResult(
  z.object({ token: z.string().min(16).max(128) }),
);
export const allowOnce = oc.input(AllowOnceInputSchema).output(AllowOnceOutputSchema);

/** `media.addHost` — errors: `rpc.invalid_input`. A lowercase host name (punycode for IDN). */
export const AddHostInputSchema = commandInput({ host: z.string().min(1).max(253) });
export const addHost = oc.input(AddHostInputSchema).output(OkResultSchema);

export const removeHost = oc.input(AddHostInputSchema).output(OkResultSchema);
const MediaHostSchema = z.object({
  host: z.string().min(1).max(253),
  source: z.enum(['default', 'user']),
  pathPrefix: z.string().min(1).max(2048).nullable(),
});
export type MediaHost = z.infer<typeof MediaHostSchema>;
export const listHosts = oc
  .input(z.strictObject({}))
  .output(z.object({ items: z.array(MediaHostSchema) }));

const blockedRedirect = oc
  .input(z.strictObject({ url: RemoteUrl }))
  .output(z.object({ host: z.string().min(1).max(253).nullable() }));

const preview = oc
  .input(commandInput({ url: RemoteUrl, messageId: MessageIdSchema.optional() }))
  .output(commandResult(LinkPreviewSchema));

export const mediaContract = {
  media: { allowOnce, addHost, listHosts, removeHost, blockedRedirect },
  links: { preview },
};

export type AllowOnceInput = z.infer<typeof AllowOnceInputSchema>;
export type AllowOnceOutput = z.infer<typeof AllowOnceOutputSchema>;
export type AddHostInput = z.infer<typeof AddHostInputSchema>;

const local = {
  kind: 'command',
  access: 'local-only',
  since: '0.4',
  maxInputBytes: 4_096,
} as const;

export const mediaMeta = {
  'media.blockedRedirect': { ...local, kind: 'query' },
  'links.preview': { ...local, access: 'remote-allowed', scope: 'chat' },
  'media.allowOnce': local,
  'media.addHost': local,
  'media.removeHost': { ...local, allowedAtCriticalDisk: true },
  'media.listHosts': {
    kind: 'query',
    access: 'remote-allowed',
    scope: 'read',
    since: '0.4',
    topics: defineTopics<unknown>(() => ['vault']),
  },
} as const satisfies Record<string, ProcedureMeta>;
