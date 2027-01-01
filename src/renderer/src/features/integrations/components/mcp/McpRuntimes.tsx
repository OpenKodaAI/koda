import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, ConfirmDialog, Switch } from '@/design-system/primitives';
import { useCommand, useConnection, useQuery, useStream, type OutputOf } from '@/services';
import { formatBytes, formatNumber } from '@/shared/lib/format';
import { translateMessage } from '@/shared/i18n/translate-message';
import type { RuntimeEvent } from '../../lib/mcp-stream';
import { McpQueryState } from './McpQueryState';

type Runtime = OutputOf<'mcp.listRuntimes'>[number];

function Progress({ jobId, finish }: { jobId: string; finish: () => void }) {
  const { t, i18n } = useTranslation('integrations');
  const [event, setEvent] = useState<RuntimeEvent>();
  const [ended, setEnded] = useState(false);
  useStream('mcp.runtimeJob', { jobId }, (frame) => {
    if (frame.type === 'end' && frame.reason !== 'shutdown') {
      setEnded(true);
      finish();
    }
    if (frame.type !== 'items') return;
    const last = frame.items.at(-1) as RuntimeEvent | undefined;
    if (!last) return;
    setEvent(last);
    if (last.done || last.error) finish();
  });
  if (event?.error) return <p role="alert">{translateMessage(event.error.message)}</p>;
  if (ended && !event?.done) return <p role="status">{t('mcpManage.ended')}</p>;
  return (
    <p role="status">
      {event
        ? t('mcpManage.step-' + event.step) + ' · ' + formatNumber(event.pct, i18n.language) + '%'
        : t('mcpManage.step-download')}
    </p>
  );
}

interface ConfirmationProps {
  item: Runtime;
  confirm?: 'remove' | 'install';
  close: () => void;
  apply: () => Promise<void>;
}
function RuntimeConfirmation({ item, confirm, close, apply }: ConfirmationProps) {
  const { t, i18n } = useTranslation('integrations');
  const { kind, pinned, bytes, directory, url } = item;
  const name = t('mcpManage.' + kind);
  const label = t('mcpManage.install', { name });
  return (
    <ConfirmDialog
      open={!!confirm}
      onOpenChange={(open) => !open && close()}
      title={confirm === 'install' ? label : t('mcpManage.remove', { name })}
      description={
        confirm === 'install' ? (
          <span className="flex flex-col gap-1 wrap-anywhere">
            <span>
              {pinned} · {bytes && formatBytes(bytes, i18n.language)}
            </span>
            <span>{url}</span>
            <span>{directory}</span>
            <span>{t('mcpManage.installHint')}</span>
          </span>
        ) : (
          t('mcpManage.removeHint')
        )
      }
      tone={confirm === 'install' ? 'neutral' : 'danger'}
      confirmLabel={t(confirm === 'install' ? 'common:actions.confirm' : 'common:actions.remove')}
      cancelLabel={t('common:actions.cancel')}
      onConfirm={apply}
    />
  );
}
interface RowProps {
  item: Runtime;
  refresh: () => Promise<void>;
}
function RuntimeRow({ item, refresh }: RowProps) {
  const { t } = useTranslation('integrations');
  const { capabilities, state } = useConnection();
  const install = useCommand('mcp.installRuntime');
  const remove = useCommand('mcp.removeRuntime');
  const [confirm, setConfirm] = useState<'remove' | 'install'>();
  const [job, setJob] = useState('');
  const [busy, setBusy] = useState(false);
  const [stopped, setStopped] = useState<string[]>([]);
  const { kind, url, directory, bytes } = item;
  const name = t('mcpManage.' + kind);
  const managed = item.source === 'managed' || item.consentedMajor !== undefined;
  const disabled = busy || state !== 'ready';
  const label = t('mcpManage.install', { name });
  const error = install.error ?? remove.error;
  const supported = !capabilities || capabilities.has('mcp.runtimeJob');
  async function apply() {
    setJob('');
    setStopped([]);
    if (confirm === 'install') {
      const response = await install.run({ kind });
      if (response) {
        setBusy(true);
        setJob(response.jobId);
      }
    } else if (confirm === 'remove') {
      const response = await remove.run({ kind });
      if (response) {
        setStopped(response.stoppedServers);
        await refresh();
      }
    }
  }
  function finish() {
    setBusy(false);
    void refresh();
  }
  return (
    <div className="flex flex-col gap-2 py-3">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <p className="text-sm text-fg">
            {name} <span className="text-fg-muted tabular">{item.version}</span>
          </p>
          <p className="truncate text-xs text-fg-muted" title={item.path}>
            {t('mcpManage.source-' + item.source)}
            {item.path && (
              <>
                {' · '}
                <span className="font-mono">{item.path}</span>
              </>
            )}
          </p>
        </div>
        {managed && (
          <Button
            size="sm"
            variant="ghost"
            disabled={disabled}
            onClick={() => setConfirm('remove')}
          >
            {t('common:actions.remove')}
          </Button>
        )}
        {url && bytes && directory && supported ? (
          <Button size="sm" disabled={disabled} onClick={() => setConfirm('install')}>
            {label}
          </Button>
        ) : (
          <p className="text-xs text-fg-muted">{t('mcpManage.unavailable')}</p>
        )}
      </div>
      {error && (
        <p role="alert" className="text-xs text-danger">
          {translateMessage(error.messageRef)}
        </p>
      )}
      {job && <Progress jobId={job} key={job} finish={finish} />}
      {stopped.length > 0 && (
        <p className="text-xs text-fg-secondary">
          {t('mcpManage.stopped')} · {stopped.join(', ')}
        </p>
      )}
      <RuntimeConfirmation
        item={item}
        confirm={confirm}
        close={() => setConfirm(undefined)}
        apply={apply}
      />
    </div>
  );
}

function Preference() {
  const { t } = useTranslation('integrations');
  const settings = useQuery('settings.all', {});
  const command = useCommand('settings.set');
  const key = 'mcp.runtime.preferManaged';
  const value = settings.data?.workspace[key];
  if (settings.status !== 'ready') return <McpQueryState query={settings} />;
  return typeof value === 'boolean' ? (
    <div className="flex min-h-11 items-center justify-between gap-4 py-2 text-sm">
      <span id="mcp-prefer-managed">{t('mcpManage.preferManaged')}</span>
      <Switch
        aria-labelledby="mcp-prefer-managed"
        checked={value}
        disabled={command.state === 'pending'}
        onCheckedChange={(next) => void command.run({ key, value: next })}
      />
    </div>
  ) : null;
}
export interface McpRuntimesProps {
  /** The place around it already says what these are. */
  untitled?: boolean;
}

export function McpRuntimes({ untitled = false }: McpRuntimesProps) {
  const { t } = useTranslation('integrations');
  const runtimes = useQuery('mcp.listRuntimes', {});
  if (runtimes.status !== 'ready' || !runtimes.data) return <McpQueryState query={runtimes} />;
  return (
    <section aria-label={t('mcpManage.runtime')} className="flex flex-col text-sm">
      {untitled ? null : <h3 className="pb-1 font-medium">{t('mcpManage.runtime')}</h3>}
      {!runtimes.data.length && <p className="py-3 text-fg-muted">{t('mcpManage.unavailable')}</p>}
      <div className="flex flex-col divide-y divide-line">
        {runtimes.data.map((item) => (
          <RuntimeRow key={item.kind} item={item} refresh={runtimes.refetch} />
        ))}
        <Preference />
      </div>
    </section>
  );
}
