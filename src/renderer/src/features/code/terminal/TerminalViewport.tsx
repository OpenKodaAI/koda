import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/design-system/primitives';
import { useCommand, useConnection, useDataLayer, useQuery, type InputOf } from '@/services';
import type { TerminalView } from '@/services/code';
import { cn } from '@/shared/lib/cn';
import { TerminalLink, terminalLink } from './TerminalLink';
import type { ScreenState } from './terminal-io';
import type { ScreenHandle, ScreenConfig } from './xterm-screen';

interface Props {
  session: TerminalView;
  active: boolean;
  clear: number;
  refresh: () => Promise<void>;
  /** The code of a shell that just ended, or nothing while one runs. The pane's bar says it. */
  onExit: (code: number | null | undefined) => void;
}

export function TerminalViewport({ session, active, clear, refresh, onExit }: Props) {
  const { t } = useTranslation('code');
  const [attempt, retry] = useState(0);
  const [state, setState] = useState<ScreenState>('waiting');
  const [failure, setFailure] = useState<'tooLarge' | 'failed' | 'resize'>();
  const [link, review] = useState<string>();
  const { run: write } = useCommand('code.writeTerminal');
  const { run: resize } = useCommand('code.resizeTerminal');
  const layer = useDataLayer();
  const ready = useConnection().state === 'ready';
  const setting = useQuery('settings.all', {}).data?.workspace['terminal.scrollback'];
  const scrollback = typeof setting === 'number' ? setting : 10000;
  const { id, generation } = session;
  const host = useRef<HTMLDivElement>(null);
  const screen = useRef<ScreenHandle | undefined>(undefined);
  const resizable = ready && session.state === 'running';
  const writable = state === 'attached' && ready && session.state === 'running' && !failure;
  const latest = useRef<ScreenConfig>({ active, writable, resizable, scrollback });
  const initial = useRef({ cols: session.cols, rows: session.rows });
  useEffect(() => {
    latest.current = { active, writable, resizable, scrollback };
    screen.current?.update(latest.current);
  }, [active, writable, resizable, scrollback]);
  useEffect(() => {
    screen.current?.clear();
  }, [clear]);
  useEffect(() => {
    let cancelled = false;
    const target = host.current;
    if (!target) return;
    const input: InputOf<'code.attachTerminal'> = {
      id,
      ...(generation !== undefined ? { generation } : {}),
    };
    void import('./xterm-screen')
      .then(({ openScreen }) => {
        if (cancelled) return;
        screen.current = openScreen(target, initial.current, latest.current, {
          attach: (handler) => layer.subscribeStream('code.attachTerminal', input, handler),
          write: async (data) => !!(await write({ id, data }))?.ok,
          resize: async (size) => !!(await resize({ id, ...size }))?.ok,
          fail: setFailure,
          link: (url) => review(terminalLink(url)),
          status: (next, code) => {
            setState(next);
            if (next === 'exited') {
              onExit(code);
              void refresh();
            }
          },
        });
      })
      .catch(() => {
        if (!cancelled) setState('failed');
      });
    return () => {
      cancelled = true;
      screen.current?.dispose();
      screen.current = undefined;
    };
  }, [layer, id, generation, attempt, refresh, write, resize, onExit]);
  function reconnect() {
    setState('waiting');
    setFailure(undefined);
    onExit(undefined);
    retry((n) => n + 1);
    void refresh();
  }
  const canRetry =
    failure || state === 'unavailable' || (state === 'failed' && session.state !== 'exited');
  const exited = state === 'exited' || session.state === 'exited';
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-inset">
      <div
        ref={host}
        role="group"
        aria-label={session.title}
        className="m-3 min-h-0 flex-1 overflow-hidden font-mono text-xs"
      />
      {canRetry || !ready || (state === 'waiting' && !exited) ? (
        <div
          className={cn(
            'flex items-center justify-between gap-2 px-3 py-2 text-xs',
            canRetry ? 'text-danger' : 'text-fg-muted',
          )}
          role={canRetry ? 'alert' : 'status'}
        >
          {canRetry
            ? t(`terminal.${failure ?? state}`)
            : !ready
              ? t('terminal.disconnected')
              : t('terminal.waiting')}
          {canRetry && (
            <Button size="sm" onClick={reconnect}>
              {t('common:actions.retry')}
            </Button>
          )}
        </div>
      ) : null}
      <TerminalLink destination={link} onClose={() => review(undefined)} />
    </div>
  );
}
