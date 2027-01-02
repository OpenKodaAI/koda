import * as z from 'zod';
import { McpDraftSchema, type McpServerDraft } from '@koda/contracts/entities/mcp';
import { SecretRefSchema } from '@koda/contracts/entities/vault';
import type { WriteTx } from '../../db';
import { KodaError } from '../../kernel';
import {
  isNeverPassed,
  type SecretRedactor,
  type SecretsApi,
  type SecretStore,
} from '../../secrets';
import { invalid } from './review';

export interface Credentials {
  forms: Pick<SecretsApi, 'createForm' | 'submitForm'>;
  redactor: SecretRedactor;
  secrets: SecretStore;
}
const ref = SecretRefSchema.nullable();
export const configSchema = McpDraftSchema.omit({ urlFormId: true }).extend({
  args: z.array(z.union([z.string(), z.strictObject({ ref })])).max(512),
  env: z
    .array(z.strictObject({ key: z.string().regex(/^[a-zA-Z_][A-Za-z0-9_]{0,254}$/), ref }))
    .max(128),
  headers: z.array(z.strictObject({ name: z.string(), ref })).max(64),
  urlRef: ref,
  urlMissing: z.boolean(),
  authKind: McpDraftSchema.shape.authKind.unwrap().default('none'),
  concurrency: z.int().min(1).max(32).default(8),
  callTimeoutMs: McpDraftSchema.shape.callTimeoutMs.unwrap().default(120000),
  idleStopMs: McpDraftSchema.shape.idleStopMs.unwrap().default(900000),
  sandbox: z.boolean().default(false),
  runInstallScripts: z.boolean().default(false),
  autoAcceptToolChanges: z.boolean().default(false),
  appOrigins: z.array(z.string()).default([]),
  sandboxHosts: z.array(z.string()).default([]),
});
export type Config = z.output<typeof configSchema>;
export type Prepared = { config: Config; claim(tx: WriteTx, id: string): void };
export interface ImportedValues {
  env?: Record<string, string>;
  headers?: Record<string, string>;
  drop?: boolean;
  secretArgs?: number[];
}
import { endpointUrl, privateArg, privateUrl } from './privacy';
export { endpointUrl } from './privacy';
function validateNames(names: string[]) {
  if (new Set(names.map((n) => n.toUpperCase())).size !== names.length) invalid();
}
function checkTransport(c: Config) {
  if (c.transport === 'stdio') {
    if (!c.launch || c.url || c.headers.length || c.authKind !== 'none') invalid();
  } else if (
    !c.url ||
    c.launch ||
    c.args.length ||
    c.env.length ||
    c.hostId ||
    c.sandbox ||
    (c.authKind === 'headers') !== Boolean(c.headers.length)
  )
    invalid();
}
export function checkConfig(c: Config) {
  validateNames(c.env.map((e) => e.key));
  validateNames(c.headers.map((h) => h.name));
  if (
    c.env.some(
      (e) =>
        isNeverPassed(e.key.toUpperCase()) || /^(KODA_|__proto__$|TMPDIR$|TEMP$|TMP$)/i.test(e.key),
    )
  )
    invalid();
  if (
    c.headers.some((h) =>
      /^(host|connection|content-length|transfer-encoding|proxy-.*|cookie|upgrade)$/i.test(h.name),
    )
  )
    invalid();
  checkTransport(c);
  if (c.appOrigins.some((origin) => endpointUrl(origin).origin !== origin)) invalid();
  if (c.sandboxHosts.some((name) => !/^[a-zA-Z0-9.-]+$/.test(name))) invalid();
}
async function createForm(d: Credentials, value: string) {
  const form = await d.forms.createForm(
    {
      target: { kind: 'mcp' },
      purposeKey: 'mcp.consent.missing_value',
      fields: [
        { name: 'value', label: 'MCP', kind: 'secret', required: true, secretKind: 'generic' },
      ],
    },
    'local-desktop',
  );
  const { requestId } = form.value;
  await d.forms.submitForm({ requestId, value }, 'local-desktop');
  return requestId;
}
type Stage = (form?: string, value?: string) => Promise<Config['urlRef']>;
async function prepareArgs(
  d: Credentials,
  input: McpServerDraft,
  stage: Stage,
  values: ImportedValues,
  prior?: Config,
) {
  const args: Config['args'] = [];
  for (const [i, arg] of (input.args ?? []).entries()) {
    const old = prior?.args[i];
    if (typeof arg !== 'string')
      args.push({
        ref: arg.secretFormId
          ? await stage(arg.secretFormId)
          : typeof old === 'object'
            ? old.ref
            : null,
      });
    else if (values.secretArgs?.includes(i) || privateArg(input.args ?? [], i, d.redactor))
      args.push({ ref: await stage(undefined, arg) });
    else args.push(arg);
  }
  return args;
}
async function prepareUrl(
  d: Credentials,
  input: McpServerDraft,
  urlFormId: string | undefined,
  stage: Stage,
  prior?: Config,
) {
  let urlRef = await stage(urlFormId);
  let url = urlRef ? d.secrets.resolve(urlRef) : input.url;
  let urlMissing = false;
  if (url) {
    const parsed = endpointUrl(url);
    if (urlRef || privateUrl(parsed, d.redactor)) {
      urlRef ??= await stage(undefined, url);
      url = parsed.origin;
      urlMissing = !urlRef;
    } else url = parsed.href;
  } else if (prior?.url) {
    url = prior.url;
    urlMissing = prior.urlMissing;
    urlRef = prior.urlRef;
  }
  return { url, urlRef, urlMissing };
}
export async function prepareFields(
  d: Credentials,
  draft: McpServerDraft,
  values: ImportedValues = {},
  prior?: Config,
): Promise<Prepared> {
  const forms = new Set<string>();
  async function stage(form?: string, value?: string) {
    const id = form ?? (value && !values.drop ? await createForm(d, value) : undefined);
    if (!id) return null;
    const refs = Object.values(d.secrets.peekForm(id));
    if (refs.length !== 1 || forms.has(id)) invalid();
    forms.add(id);
    return refs[0] ?? invalid();
  }
  const { urlFormId, ...input } = draft;
  const args = await prepareArgs(d, input, stage, values, prior);
  const env = await Promise.all(
    (input.env ?? []).map(async ({ key, secretFormId }) => ({
      key,
      ref:
        (await stage(secretFormId, values.env?.[key])) ??
        prior?.env.find((e) => e.key === key)?.ref ??
        null,
    })),
  );
  const headers = await Promise.all(
    (input.headers ?? []).map(async ({ name, secretFormId }) => ({
      name,
      ref:
        (await stage(secretFormId, values.headers?.[name])) ??
        prior?.headers.find((h) => h.name === name)?.ref ??
        null,
    })),
  );
  const { url, urlRef, urlMissing } = await prepareUrl(d, input, urlFormId, stage, prior);
  const config = configSchema.parse({
    ...input,
    args,
    env,
    headers,
    url,
    urlRef,
    urlMissing,
    authKind: input.authKind ?? (headers.length ? 'headers' : 'none'),
  });
  checkConfig(config);
  return {
    config,
    claim(tx, id) {
      for (const form of forms)
        d.secrets.claimForm(
          tx,
          form,
          { ownerKind: 'mcp', ownerId: id },
          url ? { allowedOrigins: [endpointUrl(url).origin] } : {},
        );
    },
  };
}
export function privateValues(
  d: Pick<Credentials, 'secrets'>,
  row: { id: string; config: Config },
) {
  const { id, config: c } = row;
  function required(ref: string | null) {
    if (!ref) throw new KodaError('secret.not_found');
    return ref;
  }
  const refs = Object.fromEntries([
    ...c.env.map((e) => [e.key, required(e.ref)]),
    ...c.args.flatMap((arg, i) =>
      typeof arg === 'string' ? [] : [['KODA_ARG_' + i, required(arg.ref)]],
    ),
  ]);
  const resolved = d.secrets.resolveForSpawn(refs, { childId: id });
  const env = Object.fromEntries(c.env.map(({ key }) => [key, resolved[key] ?? invalid()]));
  const args = c.args.map((v, i) =>
    typeof v === 'string' ? v : (resolved['KODA_ARG_' + i] ?? invalid()),
  );
  const headers = new Headers();
  if (c.urlMissing) throw new KodaError('secret.not_found');
  let url = c.url;
  if (url) {
    const targetOrigin = endpointUrl(url).origin;
    if (c.urlRef) url = d.secrets.resolve(c.urlRef, { targetOrigin });
    if (endpointUrl(url).origin !== targetOrigin) invalid();
    for (const h of c.headers)
      headers.set(h.name, d.secrets.resolve(required(h.ref), { targetOrigin }));
  }
  return { args, env, settings: {}, url, headers };
}
