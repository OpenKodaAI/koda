import { Link } from 'react-router';
import { useIntegrationViews } from '@/services/integrations';
import { integrationHref } from '@/features/integrations';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { brandLabel } from '@/design-system/brands';
import { Button, Checkbox, Dialog, Skeleton } from '@/design-system/primitives';
import { useQuery, readQuery, runCommand, type InputOf } from '@/services';
import { changedList } from '@/shared/lib/edits';
import type { KnowledgeSourceBrand } from '../lib/knowledge';
import { Retry } from './Retry';

type Props = { brand: KnowledgeSourceBrand; agentId?: string; itemId?: string; close: () => void };
type Selection = InputOf<'knowledge.updateSelection'>['selection'];

export function ConnectSourceDialog(props: Props) {
  const { t } = useTranslation('agents');
  const item = useQuery(
    'knowledge.get',
    { id: props.itemId ?? '' },
    { enabled: props.itemId !== undefined },
  );
  const sources = useQuery('knowledge.sources', {});
  const catalogue = useIntegrationViews();
  const id =
    (
      { 'google-drive': 'google', onedrive: 'microsoft', sharepoint: 'microsoft' } as Partial<
        Record<KnowledgeSourceBrand, string>
      >
    )[props.brand] ?? props.brand;
  const integration = catalogue.data?.find((row) => row.id === id);
  const source = sources.data?.find((row) => row.brand === props.brand);
  return (
    <Dialog
      open
      title={brandLabel(props.brand)}
      closeLabel={t('common:actions.close')}
      onOpenChange={(open) => {
        if (!open) props.close();
      }}
    >
      {!props.agentId ? (
        <p>{t('indexing.later')}</p>
      ) : sources.status === 'loading' || (props.itemId && item.status === 'loading') ? (
        <Skeleton lines={3} />
      ) : !sources.data ? (
        <Retry retry={sources.refetch} />
      ) : props.itemId && !item.data ? (
        <Retry retry={item.refetch} />
      ) : !source?.connected || !source.accountIds.length ? (
        catalogue.status === 'loading' ? (
          <Skeleton lines={2} />
        ) : integration?.available && source ? (
          <Button asChild>
            <Link onClick={props.close} to={integrationHref(integration.id)}>
              {t('common:actions.connect')}
            </Link>
          </Button>
        ) : (
          <p>{t('indexing.unavailable')}</p>
        )
      ) : (
        source.accountIds
          // A source keeps its account: the picks of another one would name other things.
          .filter((id) => !item.data?.accountId || id === item.data.accountId)
          .map((accountId) => (
            <Browse
              label={integration?.accounts.find((row) => row.id === accountId)?.name}
              key={accountId}
              {...props}
              agentId={props.agentId!}
              accountId={accountId}
              {...(item.data?.selection ? { opened: item.data.selection } : {})}
              attached={item.data?.accountId === accountId}
            />
          ))
      )}
    </Dialog>
  );
}

/** What is saved: the picks as they are now, with what was added and taken out in this dialog. */
async function changed(id: string, opened: Selection, now: Selection): Promise<Selection> {
  const newest = (await readQuery('knowledge.get', { id })).selection ?? opened;
  const names = new Map([...opened, ...newest, ...now].map((pick) => [pick.externalId, pick.name]));
  const ids = (picks: Selection) => picks.map((pick) => pick.externalId);
  return changedList(ids(opened), ids(now), ids(newest)).map((externalId) => ({
    externalId,
    name: names.get(externalId) ?? externalId,
  }));
}

function Browse({
  brand,
  agentId,
  itemId,
  accountId,
  label,
  close,
  opened = [],
  attached,
}: Props & {
  agentId: string;
  accountId: string;
  label?: string;
  opened?: Selection;
  /** Whether the item has this account. Without one, the same picks connect it again (L13 §6). */
  attached: boolean;
}) {
  const { t } = useTranslation('agents');
  const [trail, setTrail] = useState<string[]>([]);
  const [first] = useState(opened);
  const [selection, set] = useState<Selection>(first);
  const [busy, pending] = useState(false);
  const page = useQuery('knowledge.sourceBrowse', { brand, accountId, parentId: trail.at(-1) });
  if (!page.data)
    return page.status === 'loading' ? <Skeleton lines={3} /> : <Retry retry={page.refetch} />;
  async function connect() {
    pending(true);
    try {
      if (itemId && attached)
        await runCommand('knowledge.updateSelection', {
          id: itemId,
          selection: await changed(itemId, first, selection),
        });
      else await runCommand('knowledge.connect', { brand, agentId, accountId, selection });
      close();
    } catch {
      pending(false);
    }
  }
  const { entries } = page.data;
  const elsewhere = first.filter((p) => !entries.some((e) => e.externalId === p.externalId));
  const pick = (externalId: string, name: string) => (
    <Checkbox
      label={name}
      checked={selection.some((s) => s.externalId === externalId)}
      onCheckedChange={(on) =>
        set((prev) =>
          on === true
            ? [...prev, { externalId, name }]
            : prev.filter((s) => s.externalId !== externalId),
        )
      }
    />
  );
  return (
    <div className="flex flex-col gap-2">
      <p>
        {label ?? accountId} · {t('knowledge.connect.syncHint')}
      </p>
      {trail.length > 0 && (
        <Button size="sm" onClick={() => setTrail(trail.slice(0, -1))}>
          {t('common:actions.back')}
        </Button>
      )}
      {elsewhere.length > 0 && (
        <ul aria-label={t('knowledge.connect.picked')} className="flex flex-col gap-1">
          {elsewhere.map(({ externalId, name }) => (
            <li key={externalId}>{pick(externalId, name)}</li>
          ))}
        </ul>
      )}
      {!entries.length && <p>{t('indexing.empty')}</p>}
      {entries.map(({ externalId, name, kind, itemCount }) => (
        <div key={externalId} className="flex items-center gap-2">
          {pick(externalId, name)}
          {itemCount !== undefined && <span>{itemCount}</span>}
          {kind !== 'file' && (
            <Button size="sm" onClick={() => setTrail([...trail, externalId])}>
              {t('indexing.show')}
            </Button>
          )}
        </div>
      ))}
      <Button disabled={!selection.length || busy} onClick={connect}>
        {t(attached ? 'common:actions.save' : 'knowledge.connect.submit')}
      </Button>
    </div>
  );
}
