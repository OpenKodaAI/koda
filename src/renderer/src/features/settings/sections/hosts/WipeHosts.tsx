import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/design-system/primitives';
import { LastSync, useHosts } from '@/features/hosts';
import { useCommand, useQuery, type HostOwedView, type HostView } from '@/services';
import { OwedFacts } from './OwedFacts';
import { owedText } from './owed-text';

/** `null` is a host whose list this computer could not read. It is named all the same. */
type Away = Record<string, HostOwedView | null>;

/** `unknown`: the test itself was refused or failed, which says nothing about the host. */
type Answer = 'yes' | 'no' | 'unknown';

/** Koda was there, and nobody knows that it is gone. */
export const mayKeep = ({ kind, lastSeenAt, archivedAt, cleanupPending }: HostView) =>
  kind === 'ssh' && lastSeenAt !== undefined && (archivedAt === undefined || !!cleanupPending);

/**
 * The hosts that keep something of Koda when everything here is deleted, because they do not answer
 * now (L02 §5.11 step 4). The list survives only as the file that the person saves.
 */
export function WipeHosts({ onReady }: { onReady: (ready: boolean) => void }) {
  const { t } = useTranslation('hosts');
  const { query, all } = useHosts();
  const [answered, setAnswered] = useState<Record<string, Answer>>({});
  const [away, setAway] = useState<Away>({});
  const hosts = (all ?? []).filter(mayKeep);
  const answers = (host: HostView) => (host.linkState === 'online' ? 'yes' : answered[host.id]);
  // A host that nobody could ask is listed too: something of Koda may stay on it.
  const left = hosts.filter((host) => ['no', 'unknown'].includes(answers(host) ?? 'yes'));
  /** One of them was asked and said nothing; the others say themselves that nobody could ask. */
  const silent = left.some(({ id }) => answered[id] === 'no');
  const ready =
    query.status !== 'loading' &&
    hosts.every((host) => answers(host) !== undefined) &&
    left.every(({ id }) => away[id] !== undefined);
  useEffect(() => onReady(ready), [ready, onReady]);
  const tested = useCallback(
    (id: string, answer: Answer) => setAnswered((known) => ({ ...known, [id]: answer })),
    [],
  );
  const found = useCallback(
    (id: string, owed: HostOwedView | null) => setAway((known) => ({ ...known, [id]: owed })),
    [],
  );
  const save = () => {
    const text = left
      .map(({ id, name }) => owedText(name, away[id] ?? null, t, answered[id] !== 'unknown'))
      .join('\n');
    const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
    const link = document.createElement('a');
    Object.assign(link, { href: url, download: t('wipe.file') });
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 0);
  };
  return (
    <>
      {hosts
        .filter((host) => answers(host) === undefined)
        .map(({ id }) => (
          <Test key={id} id={id} onDone={tested} />
        ))}
      {ready ? null : (
        <p role="status" className="text-xs text-fg-muted">
          {t('wipe.checking')}
        </p>
      )}
      {left.length > 0 ? (
        <section
          aria-label={t(silent ? 'wipe.title' : 'wipe.unknownTitle')}
          className="flex flex-col gap-3 rounded-md border border-line p-3"
        >
          <p className="text-sm text-fg">{t(silent ? 'wipe.text' : 'wipe.unknownText')}</p>
          <ul className="flex flex-col gap-3">
            {left.map(({ id, name }) => (
              <li key={id} aria-label={name} className="flex flex-col gap-1">
                <p className="text-sm font-medium text-fg">
                  {t(answered[id] === 'unknown' ? 'wipe.unknown' : 'wipe.left', { name })}
                </p>
                <Left id={id} onFound={found} />
              </li>
            ))}
          </ul>
          <Button size="sm" className="self-start" disabled={!ready} onClick={save}>
            {t('wipe.save')}
          </Button>
        </section>
      ) : null}
    </>
  );
}

function Test({ id, onDone }: { id: string; onDone: (id: string, answer: Answer) => void }) {
  const { run } = useCommand('hosts.test');
  useEffect(() => {
    void run({ target: { id: id as `hst_${string}` } }).then((result) =>
      onDone(id, !result ? 'unknown' : result.steps.every(({ ok }) => ok) ? 'yes' : 'no'),
    );
  }, [id, onDone, run]);
  return null;
}

function Left({
  id,
  onFound,
}: {
  id: string;
  onFound: (id: string, owed: HostOwedView | null) => void;
}) {
  const { data, status } = useQuery('hosts.owed', { id: id as `hst_${string}` });
  const owed = data?.[0];
  useEffect(() => {
    if (owed) onFound(id, owed);
    else if (status !== 'loading') onFound(id, null);
  }, [id, onFound, owed, status]);
  return owed ? (
    <>
      <OwedFacts owed={{ ...owed, cleanupPending: false }} />
      <LastSync at={owed.lastSyncAt} />
    </>
  ) : null;
}
