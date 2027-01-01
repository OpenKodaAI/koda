import { Columns2, Plus, SquareTerminal, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useParams, useSearchParams } from 'react-router';
import { Button, IconButton, Tooltip } from '@/design-system/primitives';
import { useCommand, useQuery } from '@/services';
import { treeInput, type Checkout } from '@/services/code';
import { RightPanelContent, usePageTab } from '@/shared/layout';
import { cn } from '@/shared/lib/cn';
import { useRepo } from '../hooks/use-repo';
import { WorktreePanel } from '../changes/WorktreePanel';
import { CodeFrame } from '../shared/CodeFrame';
import { CodeQueryState } from '../shared/CodeQueryState';
import { CommandError } from '../shared/CommandError';
import { TerminalPane, useCloseTerminal } from './TerminalPane';

export function TerminalPage() {
  const { repoId = '' } = useParams();
  const [params] = useSearchParams();
  const { t } = useTranslation('code');
  usePageTab({ title: t('tabs.terminal'), icon: <SquareTerminal strokeWidth={1.75} /> });
  const selected = params.get('worktree') ?? undefined;
  const { repo, worktree } = useRepo(repoId, selected);
  return (
    <CodeFrame repoId={repoId} tab="terminal" worktreeId={selected}>
      {repo && worktree ? (
        <>
          <TerminalSessions key={worktree.id} worktree={worktree} />
          <RightPanelContent>
            <WorktreePanel repo={repo} worktree={worktree} />
          </RightPanelContent>
        </>
      ) : (
        repo && <p className="p-3 text-sm text-fg-muted">{t('load.unavailable')}</p>
      )}
    </CodeFrame>
  );
}

export function TerminalSessions({ worktree }: { worktree: Checkout }) {
  const { t } = useTranslation('code');
  const [params, setParams] = useSearchParams();
  const [split, setSplit] = useState(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const input = treeInput(worktree.id);
  const query = useQuery('code.listTerminals', input);
  const create = useCommand('code.createTerminal');
  const sessions = (query.data ?? []).filter(
    (session) => session.worktreeId === input.worktreeId && session.kind !== 'signin',
  );
  const close = useCloseTerminal(sessions);
  const activeId = params.get('terminal');
  const active = activeId ? sessions.find((row) => row.id === activeId) : sessions[0];
  const second = split && active ? sessions.find((row) => row.id !== active.id) : undefined;
  const canCreate =
    query.status === 'ready' &&
    !query.error &&
    worktree.state === 'ready' &&
    create.state !== 'pending';
  function select(id?: string) {
    if (!mounted.current) return;
    const next = new URLSearchParams(params);
    if (id) next.set('terminal', id);
    else next.delete('terminal');
    setParams(next, { replace: true });
  }
  async function add() {
    if (!canCreate) return;
    const result = await create.run({
      ...input,
      cols: active?.cols ?? 80,
      rows: active?.rows ?? 24,
    });
    if (result) select(result.id);
  }
  return (
    <>
      <div
        className="flex h-10 shrink-0 items-center gap-1 px-3"
        role="group"
        aria-label={t('terminal.sessions')}
      >
        <div className="flex min-w-0 items-center gap-1 overflow-x-auto">
          {sessions.map((session) => (
            <div
              key={session.id}
              className={cn(
                'group flex h-7 shrink-0 items-center gap-1.5 rounded-md pr-1 pl-2.5 text-sm',
                session.id === active?.id
                  ? 'bg-selected text-fg'
                  : 'text-fg-muted hover:bg-hover hover:text-fg-secondary',
              )}
            >
              <button
                type="button"
                aria-pressed={session.id === active?.id}
                onClick={() => select(session.id)}
                className="flex items-center gap-1.5"
              >
                <SquareTerminal strokeWidth={1.75} className="size-3.5" />
                <span className="max-w-40 truncate">{session.title}</span>
                {session.state === 'running' && (
                  <span
                    aria-hidden
                    className="size-1.5 animate-pulse-soft rounded-full bg-warning-mark"
                  />
                )}
              </button>
              <IconButton
                size="sm"
                label={t('terminal.close', { name: session.title })}
                className="size-5 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 touch:opacity-100"
                disabled={close.pending}
                onClick={() =>
                  close.request(session, () => {
                    if (activeId === session.id) select();
                  })
                }
              >
                <X strokeWidth={1.75} />
              </IconButton>
            </div>
          ))}
        </div>
        <Tooltip content={t('terminal.new')}>
          <IconButton
            size="sm"
            label={t('terminal.new')}
            disabled={!canCreate}
            onClick={() => void add()}
          >
            <Plus strokeWidth={1.75} />
          </IconButton>
        </Tooltip>
        <span className="flex-1" />
        <IconButton
          size="sm"
          label={t('terminal.split')}
          active={!!second}
          aria-pressed={!!second}
          onClick={() => setSplit(!second)}
          disabled={!active || sessions.length < 2}
        >
          <Columns2 strokeWidth={1.75} />
        </IconButton>
      </div>
      <CodeQueryState query={query} />
      <CommandError error={create.error ?? close.error} />
      {close.dialog}
      {active ? (
        <div
          className={cn(
            'grid min-h-0 flex-1',
            second ? 'grid-cols-2 divide-x divide-line' : 'grid-cols-1',
          )}
        >
          <TerminalPane
            key={active.id}
            session={active}
            active
            named={!!second}
            refresh={query.refetch}
          />
          {second && (
            <TerminalPane
              key={second.id}
              session={second}
              active={false}
              named
              refresh={query.refetch}
            />
          )}
        </div>
      ) : (
        query.status === 'ready' &&
        (activeId ? (
          <Button size="sm" className="m-3" onClick={() => void query.refetch()}>
            {t('terminal.missing')}
          </Button>
        ) : (
          <button
            type="button"
            disabled={!canCreate}
            onClick={() => void add()}
            className="m-4 flex flex-1 items-center justify-center rounded-lg bg-inset text-sm text-fg-muted hover:text-fg"
          >
            {canCreate ? t('terminal.empty') : t('load.unavailable')}
          </button>
        ))
      )}
    </>
  );
}
