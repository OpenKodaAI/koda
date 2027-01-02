import * as z from 'zod';
import { IntegrationIdSchema } from './entities/agent-parts';
import { IntegrationCategorySchema, IntegrationKindSchema } from './entities/integrations';
import { ToolClassSchema } from './entities/tool';

const label = z.string().trim().min(1).max(256);
const text = z.string().trim().min(1).max(4096);
const list = z.array(label).max(256);
const publicUrl = z.url({ protocol: /^https$/ }).refine((raw) => {
  const parsed = new URL(raw);
  return !parsed.username && !parsed.password && !parsed.hash;
});
const localUrl = z.url({ protocol: /^http$/ }).refine((raw) => {
  const parsed = new URL(raw);
  return (
    !parsed.username &&
    !parsed.password &&
    !parsed.hash &&
    ['127.0.0.1', '[::1]', 'localhost'].includes(parsed.hostname)
  );
});
const guideUrl = publicUrl.optional();
const scopeList = list.optional();
const extraParams = z.record(label, text).optional();
const oauth = {
  scopes: scopeList,
  guideUrl,
  extraParams,
  issuer: publicUrl.optional(),
  revokeUrl: publicUrl.optional(),
};
const clientId = label.optional();
/**
 * How a person gets an app of their own at the vendor, as short steps (L16 §5.2.1). `text` names a
 * string of the renderer, `link` opens the page of the vendor, and `copy` is what the step needs.
 */
const setup = z
  .array(
    z.strictObject({
      text: z.string().regex(/^[a-z][A-Za-z]*\.[a-z][A-Za-z]*$/),
      link: publicUrl.optional(),
      copy: z.enum(['redirects', 'redirect', 'scopes', 'manifest']).optional(),
    }),
  )
  .min(1)
  .max(6)
  .optional();
/** The vendor takes no `127.0.0.1` for an app of a person, so the browser comes back by this name. */
const redirectHost = z.literal('localhost').optional();
const secretField = z.string().regex(/^[A-Za-z_][A-Za-z_0-9]{0,127}$/);
const header = z.string().regex(/^[A-Za-z0-9-]{1,128}$/);
const standardAuth = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('oauth-mcp'),
    ...oauth,
    clientId,
    /** The vendor admits only a client that publishes its metadata, or one that it reviewed. */
    registration: z.literal('cimd').optional(),
  }),
  z.strictObject({
    type: z.literal('device'),
    ...oauth,
    clientId,
    setup,
    deviceUrl: publicUrl,
    tokenUrl: publicUrl,
  }),
  z.strictObject({
    type: z.literal('oauth-pkce'),
    ...oauth,
    clientId,
    redirectHost,
    authorizeUrl: publicUrl,
    tokenUrl: publicUrl,
  }),
  z.strictObject({
    type: z.literal('byo-oauth'),
    ...oauth,
    guideUrl: publicUrl,
    manifest: text.optional(),
    authorizeUrl: publicUrl.optional(),
    tokenUrl: publicUrl.optional(),
    confidential: z.boolean().optional(),
    redirectHost,
    setup,
  }),
  z.strictObject({
    type: z.literal('token'),
    header,
    extraHeaders: z.record(header, secretField).optional(),
    prefix: z.string().max(64),
    guideUrl,
    scopes: scopeList,
  }),
  z.strictObject({ type: z.literal('secret-url'), guideUrl }),
  z.strictObject({
    type: z.literal('connection-string'),
    envKey: secretField.optional(),
    guideUrl,
  }),
  z.strictObject({ type: z.literal('cli'), binary: z.enum(['gh', 'glab']), guideUrl }),
  z.strictObject({ type: z.literal('none'), guideUrl }),
  z.strictObject({
    type: z.literal('authorize-token'),
    ...oauth,
    authorizeUrl: publicUrl,
    keyOwner: z.enum(['koda', 'byo']),
    clientId,
    setup,
  }),
  z.strictObject({
    type: z.literal('client-credentials'),
    ...oauth,
    tokenUrl: publicUrl,
    fields: z.array(secretField).min(1),
  }),
]);

const telegramToken = z.strictObject({
  type: z.literal('token'),
  transport: z.literal('telegram-path'),
  guideUrl,
  scopes: scopeList,
});
export const IntegrationAuthMethodSchema = z.union([standardAuth, telegramToken]);

const classes = z.array(ToolClassSchema).max(9);
const native = z.strictObject({
  apiHosts: list.min(1),
  tools: z.array(z.strictObject({ name: label, scope: label, classes })).max(256),
});
const connector = z.enum([
  'github',
  'gitlab',
  'bitbucket',
  'telegram',
  'discord',
  'whatsapp',
  'google',
  'postgres',
  'trello',
  'dropbox',
  'microsoft',
  'zoom',
  'shopify',
  'vercel',
  'intercom-rest',
]);
const mcp = z.strictObject({
  url: z.union([publicUrl, localUrl]).optional(),
  servers: z.array(publicUrl).max(32).optional(),
  launch: z
    .union([
      z.strictObject({ kind: z.literal('system'), name: z.literal('docker'), args: list }),
      z.strictObject({
        kind: z.enum(['npm', 'pypi', 'binary']),
        name: label,
        version: label,
        integrity: label,
        args: list,
        envKey: secretField.optional(),
      }),
    ])
    .optional(),
  toolPrefix: list.optional(),
});
const identity = z.union([
  z.enum(['native', 'ask']),
  z.strictObject({
    tool: label,
    map: z
      .strictObject({
        id: label,
        name: label.optional(),
        handle: label.optional(),
        avatar: label.optional(),
      })
      .optional(),
  }),
]);
const scope = z.strictObject({
  id: label,
  label,
  description: text,
  risky: z.boolean().optional(),
  access: z.enum(['read', 'write']),
  oauthScopes: scopeList,
  tools: list,
  riskClasses: classes.optional(),
  defaultEnabled: z.boolean(),
});
const previewFlag = z.strictObject({ arg: label, value: z.json() });
const policy = z.strictObject({
  match: label,
  classes: classes.optional(),
  readOnly: z.boolean().optional(),
  taints: z.boolean().optional(),
  recipientArgs: list.optional(),
  replyTool: z.boolean().optional(),
  createdIdPath: label.optional(),
  suppressPreview: previewFlag.extend({ also: z.array(previewFlag).max(8).optional() }).optional(),
});
const region = z.strictObject({
  id: label,
  label,
  mcpUrl: publicUrl.optional(),
  apiBase: publicUrl,
});
const entry = z.strictObject({
  id: IntegrationIdSchema,
  name: label,
  brand: label,
  category: IntegrationCategorySchema,
  description: text,
  recommended: z.boolean().optional(),
  kind: IntegrationKindSchema,
  connector: connector.optional(),
  native: native.optional(),
  link: z.strictObject({ target: z.literal('automations.webhookTrigger') }).optional(),
  events: z.strictObject({ source: label, credential: z.enum(['account', 'api']) }).optional(),
  regions: z.array(region).min(1).max(50).optional(),
  mcp: mcp.optional(),
  auth: z.array(IntegrationAuthMethodSchema).max(32),
  identity,
  scopes: z.array(scope).max(256),
  toolPolicy: z.array(policy).max(512).optional(),
  skills: list.optional(),
  multiAccount: z.boolean(),
  gate: z.literal('m5-verify').optional(),
  delivery: z.enum(['m5', 'm6', 'm7']),
  verification: z.enum(['verified', 'failed', 'unverified']).optional(),
  verifiedMethod: z.int().nonnegative().optional(),
  evidence: z
    .string()
    .regex(/^(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+\.(?:md|json)$/)
    .optional(),
});

type Entry = z.infer<typeof entry>;
function validTarget(row: Entry): boolean {
  if (row.kind === 'link')
    return !!row.link && !row.connector && !row.mcp && !row.native && !row.auth.length;
  if (row.link || !row.auth.length) return false;
  if (row.kind === 'native' || row.kind === 'bridge') return !!row.connector && !!row.native;
  if (!row.mcp) return false;
  if (row.kind === 'remote-mcp')
    return !!row.mcp.url && publicUrl.safeParse(row.mcp.url).success && !row.mcp.launch;
  return !row.multiAccount && Boolean(row.mcp.launch || localUrl.safeParse(row.mcp.url).success);
}
function unique(rows: readonly { id: string }[]) {
  return new Set(rows.map((item) => item.id)).size === rows.length;
}
function validTokenBinding(row: Entry) {
  return row.auth.every((method) => {
    if (method.type !== 'token') return true;
    if ('transport' in method)
      return row.id === 'telegram' && row.connector === 'telegram' && row.kind === 'bridge';
    if (!method.extraHeaders) return true;
    const seen = new Set([
      method.header.toLowerCase(),
      'host',
      'authorization',
      'cookie',
      'connection',
      'content-length',
      'transfer-encoding',
      'proxy-authorization',
    ]);
    return Object.keys(method.extraHeaders).every((key) => {
      const lower = key.toLowerCase();
      if (seen.has(lower)) return false;
      seen.add(lower);
      return true;
    });
  });
}
export const IntegrationEntrySchema = entry
  .refine(validTokenBinding, { message: 'Invalid credential binding' })
  .refine(
    (row) =>
      row.verifiedMethod === undefined ||
      (row.verification === 'verified' && row.verifiedMethod < row.auth.length),
    { message: 'Invalid preferred authentication method' },
  )
  .refine(validTarget, { message: 'Invalid connector target' })
  .refine((value) => unique(value.scopes) && unique(value.regions ?? []), {
    message: 'Duplicate scope or region',
  })
  .refine(
    (value) =>
      !value.native ||
      value.native.tools.every((tool) => value.scopes.some((s) => s.id === tool.scope)),
    { message: 'Unknown native tool scope' },
  );
export const IntegrationCatalogueSchema = z.strictObject({
  version: z.int().positive(),
  entries: z.array(IntegrationEntrySchema).min(1).max(100).refine(unique),
});
export type IntegrationCatalogue = z.infer<typeof IntegrationCatalogueSchema>;
export type IntegrationEntry = z.infer<typeof IntegrationEntrySchema>;
export type IntegrationAuthMethod = z.infer<typeof IntegrationAuthMethodSchema>;
export type IntegrationToolPolicy = z.infer<typeof policy>;
