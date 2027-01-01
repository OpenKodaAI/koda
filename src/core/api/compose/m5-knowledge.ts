import * as z from 'zod';
import type { KnowledgeBrand } from '@koda/contracts/entities/knowledge';
import type { IntegrationAccountView } from '@koda/contracts/entities/integrations';
import { approved, authorizedRead } from './m5-knowledge-access';
import { forgeOrigin } from './m5-knowledge-helper';
import type {
  AccountManager,
  IntegrationCataloguePort,
  createIntegrationPolicy,
  NativeConnectors,
} from '../../integrations';
import type { ConnectorAccount, KnowledgeDeps } from '../../knowledge';
import { KodaError } from '../../kernel';
import type { McpPort } from '../../mcp';
import type { ConnectionTransport } from '../../provider-net';
import type { Secrets } from '../../secrets';
import type { Kernel } from './types';
import { invalid, mcpPages, pageTools, type Pages } from './m5-knowledge-pages';
import { notionRest } from './m5-knowledge-rest';

export interface KnowledgeIntegrations {
  accounts: AccountManager;
  native: NativeConnectors;
  policy: Pick<ReturnType<typeof createIntegrationPolicy>, 'requireApiScopes' | 'classify'>;
  mcp: Pick<McpPort, 'callInternal'>;
  transport: ConnectionTransport;
  catalogue: IntegrationCataloguePort;
}
export type KnowledgeRuntime = KnowledgeIntegrations &
  Pick<Kernel, 'db' | 'clock'> & { secrets: Secrets };
function pages(
  d: KnowledgeRuntime,
  brand: Pages,
  account: IntegrationAccountView,
): ConnectorAccount {
  const id = account.id;
  const check = () => authorizedRead(d, brand, id, pageTools[brand][1]);
  if (brand === 'notion' && account.apiCredentialSet) {
    try {
      d.policy.requireApiScopes(brand, id, ['read_content']);
      return notionRest(d, id, check);
    } catch (error) {
      if (!(error instanceof KodaError)) throw error;
    }
  }
  const ensure = () => {
    check();
    return approved(d, brand, id) ?? invalid();
  };
  const reader = mcpPages(brand, id, d, ensure);
  if (!approved(d, brand, id)) return { ...reader, fetchAvailable: false, needs: 'api-credential' };
  return reader;
}
function native(
  d: KnowledgeRuntime,
  brand: KnowledgeBrand,
  integrationId: string,
  accountId: string,
): ConnectorAccount {
  async function run<T>(
    tool: string,
    signal: AbortSignal | undefined,
    read: (ctx: Awaited<ReturnType<AccountManager['nativeContext']>>) => Promise<T>,
  ) {
    const check = () => authorizedRead(d, integrationId, accountId, tool);
    check();
    return d.accounts.withActivity({ integrationId, accountId, tool }, async () => {
      const ctx = await d.accounts.nativeContext(accountId, signal);
      if (ctx.integrationId !== integrationId || ctx.accountId !== accountId)
        throw new KodaError('integrations.account_mismatch');
      check();
      const data = await read(ctx);
      ctx.signal?.throwIfAborted();
      check();
      return data;
    });
  }
  if (brand === 'github' || brand === 'gitlab') {
    return {
      id: accountId,
      brand,
      mode: 'native',
      browse: () =>
        run('list_repositories', undefined, async (ctx) => {
          const origin = forgeOrigin(brand, ctx.configuredOrigin);
          const { data } = await d.native.execute(ctx, 'list_repositories', {});
          const rows = z
            .array(
              z.object({
                full_name: z.string().optional(),
                path_with_namespace: z.string().optional(),
              }),
            )
            .max(2000)
            .safeParse(data);
          if (!rows.success) return invalid();
          return rows.data.map((row) => {
            const name = brand === 'github' ? row.full_name : row.path_with_namespace;
            if (
              !name ||
              !name.includes('/') ||
              name.split('/').some((part) => !/^(?!\.{1,2}$)[a-zA-Z0-9_.-]{1,128}$/.test(part))
            )
              return invalid();
            return { name, externalId: origin + '/' + name + '.git', kind: 'repo' as const };
          });
        }),
      fetchFile: async () => invalid(),
    };
  }
  const list =
    brand === 'onedrive'
      ? 'list_drive_folder'
      : brand === 'sharepoint'
        ? 'list_site_folder'
        : 'list_folder';
  return {
    id: accountId,
    brand,
    mode: 'native',
    browse: (input) => run(list, undefined, (ctx) => d.native.browse(ctx, input)),
    changes: (selection, cursor, signal) =>
      run(list, signal, (ctx) => d.native.changes(ctx, selection, cursor, signal)),
    fetchFile: (id, mime, signal) =>
      run('read_file', signal, (ctx) => d.native.readFile(ctx, id, mime, signal)),
  };
}
const brands: Record<string, KnowledgeBrand[]> = {
  notion: ['notion'],
  confluence: ['confluence'],
  'google-drive': ['google-drive'],
  dropbox: ['dropbox'],
  microsoft: ['onedrive', 'sharepoint'],
  github: ['github'],
  gitlab: ['gitlab'],
};
function reader(
  d: KnowledgeRuntime,
  id: string,
  brand: KnowledgeBrand,
  account: IntegrationAccountView,
) {
  if (account.status !== 'connected') return [];
  const isPage = brand === 'notion' || brand === 'confluence';
  const tool = isPage
    ? pageTools[brand][1]
    : brand === 'github' || brand === 'gitlab'
      ? 'get_file'
      : 'read_file';
  try {
    authorizedRead(d, id, account.id, tool);
  } catch (error) {
    if (error instanceof KodaError) return [];
    throw error;
  }
  return [isPage ? pages(d, brand, account) : native(d, brand, id, account.id)];
}
function sources(d: KnowledgeRuntime) {
  const ids = d.db.conn
    .prepare("SELECT DISTINCT integration_id FROM integration_accounts WHERE status='connected'")
    .pluck()
    .all();
  return ids.flatMap((id) => {
    if (typeof id !== 'string' || !Object.hasOwn(brands, id)) return [];
    const view = d.accounts.view(id);
    if (!view.available) return [];
    return view.accounts.flatMap((account) =>
      brands[id]!.flatMap((brand) => reader(d, id, brand, account)),
    );
  });
}
function listen(k: Kernel, listener: Parameters<NonNullable<KnowledgeDeps['accountChange']>>[0]) {
  const missing = k.db.conn
    .prepare(
      `SELECT DISTINCT source_account_id FROM knowledge_items
  WHERE source_account_id IS NOT NULL AND status!='deleting' AND NOT EXISTS
  (SELECT 1 FROM integration_accounts WHERE id=source_account_id)`,
    )
    .pluck();
  for (const id of missing.all()) if (typeof id === 'string') listener(id, 'removed');
  const expired = k.db.conn
    .prepare(
      `SELECT DISTINCT a.id FROM integration_accounts a JOIN knowledge_items i ON i.source_account_id=a.id
    WHERE a.status IN ('expired','error') AND i.status!='deleting' AND i.error_code IS NOT 'integrations.account_expired'`,
    )
    .pluck();
  const scan = () => {
    for (const id of expired.all()) if (typeof id === 'string') listener(id, 'expired');
  };
  scan();
  const changed = k.db.conn.prepare(
    "SELECT 1 FROM change_feed WHERE change_seq>? AND topic IN ('integration','integrations') LIMIT 1",
  );
  let head = k.feed.head();
  const off = k.bus.on('feed.appended', (event) => {
    const prior = head;
    head = event.head;
    if (changed.get(prior)) scan();
  });
  const removed = k.domainBus.on('integration.account_removed', ({ accountId }) =>
    listener(accountId, 'removed'),
  );
  return () => {
    off();
    removed();
  };
}
export function knowledgeAccounts(
  k: Kernel,
  secrets: Secrets,
  integrations?: KnowledgeIntegrations,
): Pick<KnowledgeDeps, 'accounts' | 'accountChange'> {
  if (!integrations) return { accounts: () => [] };
  const d = { ...integrations, db: k.db, clock: k.clock, secrets };
  return { accounts: () => sources(d), accountChange: (listener) => listen(k, listener) };
}
