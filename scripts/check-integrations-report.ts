import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import * as z from 'zod';

export const publicFields = z.record(
  z.string(),
  z.union([z.string(), z.boolean(), z.array(z.string())]),
);
const result = z.object({ status: z.int(), fields: publicFields.optional() });
const probe = result.extend({ url: z.url({ protocol: /^https$/ }) });
const snapshot = z.strictObject({
  checked: z.iso.date(),
  method: z.literal('GET'),
  redirects: z.literal(0),
  authentication: z.literal('none'),
  observations: z.record(z.string(), z.array(probe)),
});
const method = z.object({
  type: z.string(),
  issuer: z.string().optional(),
  clientId: z.string().optional(),
  registration: z.literal('cimd').optional(),
});
const entry = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/),
  auth: z.array(method),
  mcp: z.object({ url: z.string().optional() }).optional(),
});
type Entry = z.infer<typeof entry>;
type Probe = z.infer<typeof probe>;
type Result = z.infer<typeof result>;
export type PublicProbe = (url: string) => Promise<Result>;
const source = readFileSync(
  new URL('../docs/research/integrations/discovery.json', import.meta.url),
  'utf8',
).replaceAll('\r\n', '\n');
// Updating the allowlist requires reviewing every new outbound target independently.
z.literal('d457fb183bc4dc573b76872228b5553408f9bfe66837f2255f8a54ac33161112').parse(
  createHash('sha256').update(source).digest('hex'),
);
const { checked, observations } = snapshot.parse(JSON.parse(source));
export const snapshotDate = checked;
const bundled = z
  .looseObject({
    version: z.int().positive(),
    entries: z
      .array(
        z.looseObject({
          id: entry.shape.id,
          auth: z.array(z.unknown()),
          verification: z.enum(['verified', 'failed', 'unverified']).optional(),
          verifiedMethod: z.int().nonnegative().optional(),
        }),
      )
      .length(40),
  })
  .parse(
    JSON.parse(
      readFileSync(new URL('../resources/catalogue/integrations.json', import.meta.url), 'utf8'),
    ),
  );
const catalogue = z.object({ entries: z.array(entry) }).parse(bundled);
const required = new Set(['github', 'gitlab', 'notion', 'linear', 'sentry', 'hugging-face']);
const google = new Set(['gmail', 'google-drive', 'google-calendar', 'youtube']);
const atlassian = new Set(['jira', 'confluence', 'bitbucket']);

function probes(id: string): Probe[] {
  const groups = [id.replace(/^google-/, '')];
  if (google.has(id)) groups.push('google');
  if (atlassian.has(id)) groups.push('atlassian');
  return groups.flatMap((g) => observations[g] ?? []);
}

export const baseline: PublicProbe = async (url) =>
  result.parse(
    Object.values(observations)
      .flat()
      .find((p) => p.url === url),
  );

function changed(expected: Probe, actual: Result) {
  if (expected.status !== actual.status) return 'status';
  for (const [key, value] of Object.entries(expected.fields ?? {})) {
    const seen = actual.fields?.[key];
    if (Array.isArray(value)) {
      if (!Array.isArray(seen) || !value.every((v) => seen.includes(v))) return key;
    } else if (value !== seen) return key;
  }
  return;
}

export function releaseChoice(verified: readonly boolean[]) {
  const index = verified.findIndex(Boolean);
  return index < 0
    ? { verification: 'failed' as const }
    : { verification: 'verified' as const, index };
}

function bound(row: Entry, checks: Probe[]) {
  const oauth = row.auth.find((a) => a.type === 'oauth-mcp');
  if (!oauth) return true;
  if (!row.mcp?.url || !oauth.issuer) return false;
  const target = new URL(row.mcp.url);
  target.search = '';
  const resource = checks.find(
    (p) =>
      p.fields?.resource &&
      typeof p.fields.resource === 'string' &&
      (new URL(p.fields.resource).href === target.href ||
        (row.id === 'airtable' && p.fields.resource === target.origin)),
  );
  return (
    Array.isArray(resource?.fields?.authorization_servers) &&
    resource.fields.authorization_servers.includes(oauth.issuer) &&
    checks.some((p) => p.fields?.issuer === oauth.issuer)
  );
}

function forgeProbe(id: 'github' | 'gitlab', passed: Probe[]) {
  if (id === 'github')
    return (
      passed.some((p) => p.fields?.current_user_url === 'https://api.github.com/user') &&
      passed.some((p) => p.url === 'https://api.github.com/user' && p.status === 401)
    );
  return (
    passed.some((p) => p.url === 'https://gitlab.com/api/v4/user' && p.status === 401) &&
    passed.some(
      (p) =>
        p.fields?.issuer === 'https://gitlab.com' &&
        Array.isArray(p.fields.grant_types_supported) &&
        p.fields.grant_types_supported.includes('device_code'),
    )
  );
}

function publicIssuer(expectedIssuer: string | undefined, passed: Probe[]) {
  if (!expectedIssuer) return false;
  const issuer = passed.find((p) => p.fields?.issuer === expectedIssuer)?.fields;
  return Boolean(
    issuer?.registration_endpoint &&
    Array.isArray(issuer.code_challenge_methods_supported) &&
    issuer.code_challenge_methods_supported.includes('S256') &&
    Array.isArray(issuer.token_endpoint_auth_methods_supported) &&
    // A vendor may issue a secret with the registration, as Supabase and Hugging Face do.
    issuer.token_endpoint_auth_methods_supported.some((name) =>
      ['none', 'client_secret_basic', 'client_secret_post'].includes(name),
    ),
  );
}

function publicPath(row: Entry, passed: Probe[], changes: Set<string>) {
  const bearer = passed.some(
    (p) =>
      Array.isArray(p.fields?.bearer_methods_supported) &&
      p.fields.bearer_methods_supported.includes('header') &&
      p.fields.resource === row.mcp?.url,
  );
  const eligible = row.auth.map((auth) => {
    if (auth.type === 'oauth-mcp') {
      if (auth.registration === 'cimd' || !bound(row, passed)) return false;
      return publicIssuer(auth.issuer, passed);
    }
    if (auth.type !== 'token') return false;
    if (row.id === 'github' || row.id === 'gitlab') return forgeProbe(row.id, passed);
    return ['linear', 'hugging-face'].includes(row.id) && bearer;
  });
  if (!changes.size && !eligible.some(Boolean)) return { verification: 'unverified' as const };
  return releaseChoice(eligible);
}

async function check(row: Entry, read: PublicProbe) {
  const checks = probes(row.id);
  const changes = new Set<string>();
  const passed: Probe[] = [];
  if (!checks.length || !bound(row, checks)) changes.add('binding');
  for (const p of checks) {
    try {
      const diff = changed(p, result.parse(await read(p.url)));
      if (diff) changes.add(diff);
      else passed.push(p);
    } catch {
      changes.add('unreachable');
    }
  }
  return {
    id: row.id,
    required: required.has(row.id),
    checks: checks.length,
    publicPath: publicPath(row, passed, changes),
    changes: [...changes],
  };
}

export async function checkIntegrations(read: PublicProbe) {
  const entries = [];
  const memo = new Map<string, Result>();
  const once: PublicProbe = async (url) => {
    const r = memo.get(url) ?? (await read(url));
    memo.set(url, r);
    return r;
  };
  for (const row of catalogue.entries) {
    if (row.id === 'webhook') continue;
    entries.push(await check(row, once));
  }
  const failures = entries.filter((r) => r.changes.length);
  return { entries, failures };
}

type Report = Awaited<ReturnType<typeof checkIntegrations>>;
export function releaseCatalogue(report: Report) {
  const paths = new Map(report.entries.map(({ id, publicPath }) => [id, publicPath]));
  const candidate = structuredClone(bundled);
  for (const row of candidate.entries) {
    if (row.id === 'webhook') continue;
    const path = paths.get(row.id);
    if (!path) throw new Error('Incomplete public check');
    delete row.verifiedMethod;
    row.verification = path.verification;
    if (path.verification === 'verified') {
      if (!row.auth[path.index]) throw new Error('Unknown authentication method');
      row.verifiedMethod = path.index;
    }
  }
  return candidate;
}

export function renderIssue(report: Report) {
  if (!report.failures.length) return;
  return [
    'Integration catalogue public check failed',
    '',
    ...report.failures.map((f) => '- ' + f.id + ' — ' + f.changes.join(', ')),
    '',
    'Review each affected method before release. Keep failed entries listed.',
  ].join('\n');
}
