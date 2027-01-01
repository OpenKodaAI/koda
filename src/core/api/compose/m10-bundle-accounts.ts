import type { BundleAccount } from '@koda/contracts/link/run-bundle';
import type { HostLending } from '../../integrations';
import type { SecretRedactor } from '../../secrets';
import type { Kernel } from './types';

/**
 * The accounts that a run takes to a host (L16 §5.11). A name or an address of an account is text of
 * a person or a vendor, so it goes through the redactor: a bundle holds no secret (L24b §5.10).
 */

const FORGE_HOSTS: Record<string, string> = {
  ...{ github: 'github.com', gitlab: 'gitlab.com', bitbucket: 'bitbucket.org' },
};
const GIT_TOOLS = ['git_push', 'git_pull', 'git_fetch'];
export type AccountKind = 'integration' | 'git';

export function bundleAccounts(
  { db }: Pick<Kernel, 'db'>,
  {
    lending,
    redactor,
  }: { lending: Pick<HostLending, 'describe'>; redactor: Pick<SecretRedactor, 'redact'> },
) {
  const forgeOf = db.conn.prepare(
    `select r.forge, coalesce(r.forge_base_url, '') as base, p.integration_account_id as account
       from worktrees w join repos r on r.id = w.repo_id
       left join git_profiles p on p.id = ? and p.provider = r.forge
      where w.id = ? and r.forge <> 'local'`,
  );
  const usual = db.conn
    .prepare('select id from integration_accounts where integration_id = ? and is_default = 1')
    .pluck();

  const clean = (text: string, longest: number) => redactor.redact(text).text.slice(0, longest);
  function address(text: string): string | undefined {
    const url = URL.parse(text);
    if (!url) return undefined;
    url.username = url.password = '';
    const plain = url.pathname === '/' ? url.origin : url.origin + url.pathname;
    return clean(plain, 2_048);
  }

  /** `alone`: the host that begins the run by itself, so the values are those that it keeps. */
  function entry(integrationId: string, accountId: string, via: 'host' | 'home', alone?: string) {
    const found = lending.describe(integrationId, accountId, alone);
    if (!found) return undefined;
    const { method, label, externalId, baseUrl, region, credentials } = found;
    const at = baseUrl === undefined ? undefined : address(baseUrl);
    return {
      ...{ integrationId, accountId, method, via },
      ...{ label: clean(label, 200), externalId: clean(externalId, 512) },
      ...(at === undefined ? {} : { baseUrl: at }),
      ...(region === undefined ? {} : { region }),
      credentials,
    } as BundleAccount;
  }

  return {
    /** Whether all of these can work on the host. One that cannot keeps the tool at home. */
    travel: (integrationId: string, accountIds: readonly string[], alone?: string) =>
      accountIds.every(
        (id) => (lending.describe(integrationId, id, alone)?.credentials.length ?? 0) > 0,
      ),
    entry(integrationId: string, accountId: string, via: 'host' | 'home', alone?: string) {
      const made = entry(integrationId, accountId, via, alone);
      return made && via === 'home' ? { ...made, credentials: [] } : made;
    },
    /** The separate API credential, for the listener and the poller of a host (L16 §5.13). */
    api: (integrationId: string, accountId: string, alone: string) =>
      lending.describe(integrationId, accountId, alone)?.api,
    /**
     * The one that Git uses for the project of the run, on its own forge and nowhere else (L20
     * §5.6). `home`: no other tool on the host works with it.
     */
    git(
      worktreeId: string | null,
      profileId: string | undefined,
      tools: readonly string[],
    ): BundleAccount | undefined {
      if (worktreeId === null || !GIT_TOOLS.some((name) => tools.includes(name))) return undefined;
      const project = forgeOf.get(profileId ?? null, worktreeId) as
        { forge: string; base: string; account: string | null } | undefined;
      const accountId = project?.account ?? (project && usual.get(project.forge));
      if (!project || typeof accountId !== 'string') return undefined;
      const made = entry(project.forge, accountId, 'home');
      const hostOf = (text: string | undefined) =>
        text ? URL.parse(text)?.host : FORGE_HOSTS[project.forge];
      const forgeHost = hostOf(made?.baseUrl);
      if (!made?.credentials.length || !forgeHost || hostOf(project.base) !== forgeHost)
        return undefined;
      return { ...made, forgeHost };
    },
  };
}
