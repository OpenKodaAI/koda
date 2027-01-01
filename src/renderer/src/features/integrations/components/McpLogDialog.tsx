import type { LogItem as Line } from '../lib/mcp-stream';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useDates } from '@/shared/preferences';
import type { McpServer } from '@/domain';
import { Button, Dialog } from '@/design-system/primitives';
import { useConnection, useStream } from '@/services';

export interface McpLogDialogProps {
  server: McpServer | null;
  onClose: () => void;
}

const LIMIT = 500;
function LogLines({ serverId }: { serverId: string }) {
  const { t } = useTranslation('integrations');
  const dates = useDates();
  const [lines, setLines] = useState<Line[]>([]);
  const [ended, setEnded] = useState(false);
  const { state, capabilities } = useConnection();
  useStream('mcp.logs', { serverId }, (frame) => {
    if (frame.type === 'end') setEnded(frame.reason !== 'shutdown');
    if (frame.type === 'resync') setLines([]);
    if (frame.type === 'items') {
      setEnded(false);
      setLines((previous) => {
        const bySeq = new Map(previous.map((line) => [line.seq, line]));
        for (const item of frame.items as Line[]) bySeq.set(item.seq, item);
        return [...bySeq.values()].sort((a, b) => a.seq - b.seq).slice(-LIMIT);
      });
    }
  });
  if (capabilities && !capabilities.has('mcp.logs')) return <p>{t('common:coming_soon')}</p>;
  return (
    <>
      {state !== 'ready' && <p role="status">{t('mcpManage.offline')}</p>}
      {!lines.length && <p>{t('mcpManage.emptyLog')}</p>}
      <div className="overflow-x-auto rounded-lg bg-inset p-3 font-mono text-xs leading-5">
        {lines.map((line) => (
          <div key={line.seq} className="flex gap-3">
            <span className="shrink-0 text-fg-muted tabular">
              {dates.time(line.at)} {line.source} {line.level}
            </span>
            <span
              className={
                line.level === 'error'
                  ? 'whitespace-pre-wrap text-danger'
                  : 'whitespace-pre-wrap text-fg-secondary'
              }
            >
              {line.text}
            </span>
          </div>
        ))}
      </div>
      {ended && <p role="status">{t('mcpManage.ended')}</p>}
    </>
  );
}

export function McpLogDialog({ server, onClose }: McpLogDialogProps) {
  const { t } = useTranslation('integrations');
  return (
    <Dialog
      open={!!server}
      onOpenChange={(open) => !open && onClose()}
      title={t('mcp.logTitle', { name: server?.name ?? '' })}
      size="lg"
      closeLabel={t('common:actions.close')}
      footer={<Button onClick={onClose}>{t('common:actions.close')}</Button>}
    >
      {server && <LogLines key={server.id} serverId={server.id} />}
    </Dialog>
  );
}
