import { Search } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Input } from '@/design-system/primitives';
import { useQuery, type OutputOf } from '@/services';
import { emptyDraft, type McpDraft } from '../../lib/mcp';
import { McpQueryState } from './McpQueryState';

type Entry = OutputOf<'mcp.searchRegistry'>['items'][number];
interface Props {
  pick: (draft: McpDraft) => void;
}
function RegistryItem({ entry, pick }: Props & { entry: Entry }) {
  const { t } = useTranslation('integrations');
  const base = {
    ...emptyDraft(),
    name: entry.name.split('/').at(-1)?.toLowerCase() ?? '',
    registryRef: entry.name,
  };
  return (
    <article className="flex flex-col gap-2 py-3 wrap-anywhere">
      <h3 className="font-medium">
        {entry.name} · {entry.version}
      </h3>
      <p>{entry.description}</p>
      <span className="text-xs text-fg-muted">{entry.repositoryUrl}</span>
      {entry.packages.map((item, index) => {
        const kind = item.registryType.toLowerCase();
        const version = item.version ?? entry.version;
        if (!['npm', 'pypi', 'oci'].includes(kind) || item.transport !== 'stdio')
          return (
            <p key={index}>
              {item.identifier} · {t('mcpManage.unsupported')}
            </p>
          );
        return (
          <Button
            key={index}
            className="max-w-full self-start"
            onClick={() =>
              pick({ ...base, version, command: item.identifier, kind: kind as McpDraft['kind'] })
            }
          >
            <span className="truncate">
              {item.registryType} · {item.identifier} · {version}
            </span>
          </Button>
        );
      })}
      {entry.remotes.map((remote, index) => (
        <Button
          key={index}
          disabled={!['streamable-http', 'http'].includes(remote.type)}
          onClick={() => pick({ ...base, transport: 'http', url: remote.url })}
        >
          <span className="truncate">
            {remote.type} · {remote.url}
          </span>
        </Button>
      ))}
    </article>
  );
}
function Results({ query, pick }: Props & { query: string }) {
  const { t } = useTranslation('integrations');
  const [pages, setPages] = useState<string[]>([]);
  const page = useQuery('mcp.searchRegistry', { query, cursor: pages.at(-1) });
  if (page.status !== 'ready' || !page.data) return <McpQueryState query={page} />;
  const { items, ageMs, nextCursor } = page.data;
  const minutes = Math.floor(ageMs / 60_000);
  return (
    <>
      {minutes > 0 && (
        <p className="text-sm text-fg-muted">{t('mcpManage.age', { count: minutes })}</p>
      )}
      {!items.length && <p>{t('mcpManage.noItems')}</p>}
      <div className="flex flex-col">
        {items.map((entry, index) => (
          <RegistryItem key={index} entry={entry} pick={pick} />
        ))}
      </div>
      <div className="flex gap-2">
        {pages.length > 0 && (
          <Button onClick={() => setPages(pages.slice(0, -1))}>{t('common:actions.back')}</Button>
        )}
        {nextCursor && (
          <Button onClick={() => setPages([...pages, nextCursor])}>
            {t('common:actions.next')}
          </Button>
        )}
        <Button onClick={() => void page.refetch()}>{t('common:actions.refresh')}</Button>
      </div>
    </>
  );
}
export function McpRegistry({ pick }: Props) {
  const { t } = useTranslation('integrations');
  const [input, setInput] = useState('');
  const [query, setQuery] = useState<string>();
  return (
    <div className="flex flex-col gap-3 text-sm">
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          setQuery(input.trim());
        }}
      >
        <Input
          autoFocus
          size="lg"
          leading={<Search strokeWidth={1.75} />}
          placeholder={t('mcpAdd.search')}
          aria-label={t('mcpManage.registry')}
          value={input}
          maxLength={256}
          containerClassName="flex-1"
          onChange={(e) => setInput(e.target.value)}
        />
        <Button type="submit">{t('common:actions.search')}</Button>
      </form>
      {query !== undefined && <Results key={query} query={query} pick={pick} />}
    </div>
  );
}
