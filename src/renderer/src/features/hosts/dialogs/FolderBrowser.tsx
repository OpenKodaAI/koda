import { CornerLeftUp, Folder } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Skeleton } from '@/design-system/primitives';
import { useQuery } from '@/services';
import { translateMessage } from '@/shared/i18n/translate-message';

export interface FolderBrowserProps {
  hostId: string;
  /** Where it starts; the home folder without one. */
  start: string;
  onPick: (path: string) => void;
}

const windows = (path: string) => /^([A-Za-z]:|\\\\)/.test(path);
const join = (path: string, name: string) => {
  const mark = windows(path) ? '\\' : '/';
  return path.endsWith(mark) ? `${path}${name}` : `${path}${mark}${name}`;
};
function parentOf(path: string): string | undefined {
  const mark = windows(path) ? '\\' : '/';
  const parts = path.replace(/[\\/]+$/, '').split(mark);
  if (parts.length < 2) return undefined;
  const up = parts.slice(0, -1).join(mark);
  return up === '' ? '/' : /^[A-Za-z]:$/.test(up) ? `${up}\\` : up;
}

/** The folders of a connected host, one level at a time. Only names come over the network. */
export function FolderBrowser({ hostId, start, onPick }: FolderBrowserProps) {
  const { t } = useTranslation('hosts');
  const [asked, setAsked] = useState(start || '~');
  const { data, status, error } = useQuery('hosts.browse', {
    id: hostId as `hst_${string}`,
    path: asked,
  });
  const here = asked;
  const up = parentOf(here);
  return (
    <div className="flex flex-col gap-2 rounded-lg border border-line p-2">
      <div className="flex items-center gap-2">
        <span className="min-w-0 flex-1 truncate font-mono text-xs text-fg-secondary">{here}</span>
        <Button size="xs" variant="secondary" disabled={!data} onClick={() => onPick(here)}>
          {t('browse.pick')}
        </Button>
      </div>
      {error ? (
        <p role="alert" className="text-xs text-danger">
          {translateMessage(error.messageRef)}
        </p>
      ) : null}
      {status === 'loading' ? <Skeleton lines={3} /> : null}
      <ul className="flex max-h-48 flex-col overflow-y-auto" aria-label={t('browse.folders')}>
        {up ? (
          <Entry icon={<CornerLeftUp strokeWidth={1.75} />} onOpen={() => setAsked(up)}>
            {t('browse.up')}
          </Entry>
        ) : null}
        {data?.entries.map(({ name }) => (
          <Entry
            key={name}
            icon={<Folder strokeWidth={1.75} />}
            onOpen={() => setAsked(join(asked, name))}
          >
            {name}
          </Entry>
        ))}
      </ul>
      {data?.entries.length === 0 ? (
        <p className="text-xs text-fg-muted">{t('browse.empty')}</p>
      ) : null}
      {data?.truncated ? <p className="text-xs text-fg-muted">{t('browse.truncated')}</p> : null}
    </div>
  );
}

function Entry({
  icon,
  children,
  onOpen,
}: {
  icon: ReactNode;
  children: string;
  onOpen: () => void;
}) {
  return (
    <li>
      <button
        type="button"
        onClick={onOpen}
        className="flex h-control-sm w-full items-center gap-2 rounded-md px-2 text-left text-sm text-fg outline-none hover:bg-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring [&_svg]:size-4 [&_svg]:text-fg-muted"
      >
        {icon}
        <span className="truncate">{children}</span>
      </button>
    </li>
  );
}
