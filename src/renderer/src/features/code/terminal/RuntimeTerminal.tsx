import { useTranslation } from 'react-i18next';
import { Button, Dialog } from '@/design-system/primitives';
import { useHostName } from '@/features/hosts';
import { useQuery } from '@/services';
import { CodeQueryState } from '../shared/CodeQueryState';
import { CommandError } from '../shared/CommandError';
import { TerminalPane, useCloseTerminal } from './TerminalPane';

export interface RuntimeTerminalProps {
  terminalId: string;
  onClose: () => void;
}

/** The Core owns the login command and installer prefill. Never synthesize Enter. */
export function RuntimeTerminal({ terminalId, onClose }: RuntimeTerminalProps) {
  const { t } = useTranslation('code');
  const query = useQuery('code.listTerminals', {});
  const session = query.data?.find((row) => row.id === terminalId && row.kind === 'signin');
  const close = useCloseTerminal(session ? [session] : []);
  const nameOf = useHostName();
  const title = session?.title ?? t('terminal.signin');
  function dismiss() {
    if (close.pending || query.status === 'loading') return;
    if (session) close.request(session, onClose);
    else onClose();
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) dismiss();
      }}
      size="xl"
      hideClose={query.status === 'loading' || close.pending}
      closeLabel={t('common:actions.close')}
      title={session?.hostId ? `${title} · ${nameOf(session.hostId)}` : title}
    >
      <div className="flex h-[55vh] min-h-0 flex-col">
        <CodeQueryState query={query} />
        <CommandError error={close.error} />
        {session?.signInNotices?.length ? (
          <div className="max-h-32 shrink-0 overflow-y-auto">
            {session.signInNotices.map(({ params }) => (
              <div role="alert" key={params.port} className="mb-2 text-sm text-warning">
                <p>{t('terminal.callbackBusy', { port: params.port })}</p>
                {params.deviceCommand ? (
                  <p>
                    {t('terminal.deviceAlternative')} <code>{params.deviceCommand}</code>
                  </p>
                ) : null}
              </div>
            ))}
          </div>
        ) : null}
        {session ? (
          <TerminalPane key={terminalId} session={session} active refresh={query.refetch} />
        ) : (
          query.status === 'ready' && (
            <Button size="sm" onClick={() => void query.refetch()}>
              {t('terminal.missing')}
            </Button>
          )
        )}
        {close.dialog}
      </div>
    </Dialog>
  );
}
