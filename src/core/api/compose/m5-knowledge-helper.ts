import { randomBytes } from 'node:crypto';
import { credentialChannel } from '../../provider-net';
import { KodaError } from '../../kernel';
import { httpsRepository, matchesGitCredential, type GitCredential } from '../../code';
import { bindGitAccount } from '../../integrations';
import { authorizedRead } from './m5-knowledge-access';
import type { KnowledgeRuntime } from './m5-knowledge';

const expired = () => new KodaError('integrations.account_expired');
export function forgeOrigin(id: string, site?: string) {
  if (id !== 'github' && id !== 'gitlab') throw expired();
  const origin = site ?? 'https://' + id + '.com';
  const parsed = URL.parse(origin);
  if (!parsed || parsed.protocol !== 'https:' || parsed.origin !== origin) throw expired();
  return origin;
}

type Program = Pick<Extract<GitCredential, { helperPath: string }>, 'helperPath' | 'dispose'>;
type Inline = Pick<Extract<GitCredential, { inline: object }>, 'inline' | 'dispose'>;

/** Lets the Git of one call ask for its credential, until it is put away. */
export type Channel<R extends Program | Inline = Program | Inline> = (
  signal: AbortSignal,
  answer: (request: string) => Promise<string>,
  /** The repository that the credential is for. */
  url: URL,
) => Promise<R>;

type Runtime = Pick<KnowledgeRuntime, 'db' | 'clock' | 'accounts'>;

/** The channel of this computer. */
const here =
  (d: Runtime): Channel<Program> =>
  (live, answer) =>
    credentialChannel(d.clock, live, randomBytes(20).toString('hex'), answer);

async function helper<R extends Program | Inline>(
  d: Runtime,
  accountId: string,
  url: URL,
  direction: 'clone' | 'fetch' | 'push',
  signal: AbortSignal,
  checkSource: (id: string) => void | Promise<void>,
  open: Channel<R>,
): Promise<R & { accountId: string }> {
  signal.throwIfAborted();
  const endpoint = httpsRepository(url.href);
  const active = d.accounts.activeSignal(accountId, signal);
  const req = { accountId, protocol: 'https', host: endpoint.host };
  const bound = bindGitAccount(d, req, direction);
  async function check() {
    active.throwIfAborted();
    await checkSource(bound.id);
    active.throwIfAborted();
    bound.check();
  }
  await check();
  const answer = async (request: string) => {
    if (!matchesGitCredential(request, endpoint)) return '';
    await check();
    const token = await d.accounts.getForgeCredential(req, active);
    if (!token || /[\s\0]/.test(token)) return '';
    await check();
    return 'username=' + bound.username + '\npassword=' + token + '\n\n';
  };
  const relay = await open(active, answer, endpoint);
  return { accountId, ...relay };
}

export async function forgeHelper(
  d: KnowledgeRuntime,
  accountId: string,
  url: URL,
  signal: AbortSignal,
) {
  const row = d.db.conn
    .prepare<[string], { integration_id: string; base_url: string | null }>(
      'SELECT integration_id,base_url FROM integration_accounts WHERE id=?',
    )
    .get(accountId);
  if (!row || forgeOrigin(row.integration_id, row.base_url ?? undefined) !== url.origin)
    throw expired();
  const source = (id: string) => {
    authorizedRead(d, id, accountId, 'get_file');
  };
  return helper(d, accountId, url, 'fetch', signal, source, here(d));
}

type ProjectHelper = [
  d: Runtime,
  accountId: string,
  url: URL,
  direction: 'clone' | 'fetch' | 'push',
  signal: AbortSignal,
  recheck: () => Promise<void>,
];
export function projectHelper(...of: ProjectHelper): Promise<Program & { accountId: string }>;
/** `open` says where the helper of Git is. On this computer when nothing else is said. */
export function projectHelper(
  ...of: [...ProjectHelper, open: Channel | undefined]
): Promise<GitCredential>;
export function projectHelper(
  ...[d, accountId, url, direction, signal, recheck, open]: [...ProjectHelper, open?: Channel]
): Promise<GitCredential> {
  return helper(d, accountId, url, direction, signal, recheck, open ?? here(d));
}
