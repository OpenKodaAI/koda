import * as z from 'zod';
import { CodeLabelSchema } from '@koda/contracts/entities/code';
import { IntegrationAccountViewSchema } from '@koda/contracts/entities/integrations';
import type { ProjectsDeps } from '../../code';
import type { ForgeTarget } from '../../forge';
import type { Kernel } from './types';

const accountRow = z.object({
  id: IntegrationAccountViewSchema.shape.id,
  integration_id: z.enum(['github', 'gitlab', 'bitbucket']),
  base_url: z.string().nullable(),
  external_id: z.string().min(1),
  handle: CodeLabelSchema,
  expires_at: z.int().nullable(),
  status: IntegrationAccountViewSchema.shape.status,
  status_reason: z.string().nullable(),
});
type Account = z.infer<typeof accountRow>;
type Project = Omit<ForgeTarget, 'accountId' | 'userId' | 'handle' | 'expired' | 'lost'> & {
  accountId?: string;
};

function read(raw: unknown) {
  const account = accountRow.safeParse(raw);
  return account.success ? account.data : undefined;
}
function host(a: Account) {
  if (a.integration_id === 'bitbucket') return a.base_url === null ? 'bitbucket.org' : undefined;
  if (a.base_url === null) return a.integration_id + '.com';
  const url = URL.parse(a.base_url);
  return url?.protocol === 'https:' && url.origin === a.base_url ? url.host : undefined;
}
const fields =
  'select id,integration_id,base_url,external_id,handle,expires_at,status,status_reason from integration_accounts';
/** No refresh and no better connection brings it back. */
function lost(a: Account) {
  return a.status === 'expired' || (a.status === 'error' && a.status_reason !== 'unreachable');
}
export function forgeAccounts({ db, clock }: Pick<Kernel, 'db' | 'clock'>) {
  const byId = db.conn.prepare(fields + ' where id=?');
  const byDefault = db.conn.prepare(fields + ' where integration_id=? and is_default=1');
  const byOrigin = db.conn.prepare(
    fields + " where base_url=? and integration_id in ('github','gitlab')",
  );
  function expired(a: Account) {
    return a.status === 'expired' || (a.expires_at !== null && a.expires_at <= clock.now());
  }
  const account: ProjectsDeps['account'] = (id) => {
    const a = read(byId.get(id));
    if (!a || !host(a)) return;
    return {
      integrationId: a.integration_id,
      provider: a.integration_id,
      handle: a.handle,
      accountState: expired(a) ? 'expired' : a.status === 'connected' ? 'ok' : 'offline',
    };
  };
  const provider: ProjectsDeps['provider'] = (origin) => {
    const matches = new Set(
      byOrigin.all('https://' + origin).flatMap((row) => {
        const a = read(row);
        return a && host(a) === origin ? [a.integration_id] : [];
      }),
    );
    return matches.size === 1 ? [...matches][0] : undefined;
  };
  function resolve(p: Project): ForgeTarget | null {
    let candidate = p.accountId ? read(byId.get(p.accountId)) : undefined;
    if (p.accountId && (!candidate || candidate.integration_id !== p.provider)) return null;
    if (!candidate || host(candidate) !== p.host) candidate = read(byDefault.get(p.provider));
    if (!candidate || host(candidate) !== p.host) return null;
    return {
      repoId: p.repoId,
      provider: p.provider,
      host: p.host,
      path: p.path,
      format: p.format,
      accountId: candidate.id,
      userId: candidate.external_id,
      handle: candidate.handle,
      ...(expired(candidate) || candidate.status !== 'connected' ? { expired: true } : {}),
      ...(lost(candidate) ? { lost: true } : {}),
    };
  }
  return { account, provider, resolve };
}
