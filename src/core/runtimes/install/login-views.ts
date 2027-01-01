import type { InstallKind, RuntimeEntry } from '@koda/contracts/entities/runtime-access';
import type { InstallDeps } from './ports';

type Row = Pick<RuntimeEntry['credentials'][number], 'id' | 'label' | 'status'> & {
  isolated: number;
  account: string | null;
};

export function loginViews(
  d: InstallDeps,
  kind: InstallKind,
  host: string | null,
  hostId: RuntimeEntry['hostId'],
): RuntimeEntry['credentials'] {
  const rows = d.db.conn
    .prepare<[string, string | null], Row>(
      `select id,label,status,config_dir is not null as isolated,
      case when status='ok' then nullif(account,'') end as account
      from provider_credentials where kind='cli' and installation=? and host_id is ? order by created_at,id`,
    )
    .all(kind, host);
  const system = rows.find((row) => !row.isolated)?.account;
  return rows.map(({ id, label, status, isolated, account }) => ({
    id,
    label,
    status,
    hostId,
    isolated: !!isolated,
    ...(isolated && system && account ? { sameAccountAsSystem: system === account } : {}),
  }));
}
