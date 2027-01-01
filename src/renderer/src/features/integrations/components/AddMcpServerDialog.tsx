import { ChevronLeft } from 'lucide-react';
import { useState } from 'react';
import { McpImportReview } from './mcp/McpImportReview';
import { McpRegistry } from './mcp/McpRegistry';
import { useSearchParams } from 'react-router';
import { isId } from '@/services';
import { ServerReview } from './mcp/ServerReview';
import { IntegrationReview } from './mcp/IntegrationReview';
import { useTranslation } from 'react-i18next';
import { Button, Dialog } from '@/design-system/primitives';
import { emptyDraft, type McpDraft } from '../lib/mcp';
import { useIntegrations } from '../store';
import { AddServerStart, type OtherWay } from './AddServerStart';
import { McpEditor } from './mcp/McpEditor';

/** Starts from one field; whatever it or another way finds fills in the form. */
function AddServer({ name, onClose }: { name: string; onClose: () => void }) {
  const { t } = useTranslation('integrations');
  const [view, setView] = useState<OtherWay | 'start'>('start');
  const [initial, setInitial] = useState({ ...emptyDraft(), name });
  const edit = (draft: McpDraft) => {
    setInitial({ ...draft, name: draft.name || name });
    setView('manual');
  };
  if (view === 'start') return <AddServerStart onRead={edit} onPick={setView} />;
  return (
    <div className="flex animate-page-in flex-col gap-4">
      <Button
        size="sm"
        variant="ghost"
        className="-ml-2 self-start"
        icon={<ChevronLeft strokeWidth={1.75} />}
        onClick={() => {
          setInitial({ ...emptyDraft(), name });
          setView('start');
        }}
      >
        {t('common:actions.back')}
      </Button>
      {view === 'manual' ? <McpEditor initial={initial} onClose={onClose} /> : null}
      {view === 'registry' ? <McpRegistry pick={edit} /> : null}
      {view === 'import' ? <McpImportReview auto /> : null}
    </div>
  );
}

export function AddMcpServerDialog() {
  const { t } = useTranslation('integrations');
  const open = useIntegrations((state) => state.mcpDialogOpen);
  const name = useIntegrations((state) => state.mcpPrefill);
  const setOpen = useIntegrations((state) => state.setMcpDialogOpen);
  const [params, setParams] = useSearchParams();
  const serverId = params.get('mcp');
  const integrationId = params.get('review');
  if (isId('mcp', serverId) || integrationId)
    return (
      <Dialog
        open
        size="lg"
        title={t('mcpManage.review')}
        closeLabel={t('common:actions.close')}
        onOpenChange={(next) => {
          if (!next)
            setParams(
              (current) => {
                const updated = new URLSearchParams(current);
                updated.delete('mcp');
                updated.delete('review');
                return updated;
              },
              { replace: true },
            );
        }}
      >
        {isId('mcp', serverId) ? (
          <ServerReview key={serverId} id={serverId} />
        ) : (
          integrationId && <IntegrationReview integrationId={integrationId} />
        )}
      </Dialog>
    );
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => setOpen(next)}
      title={t('mcpDialog.title')}
      size="lg"
      closeLabel={t('common:actions.close')}
    >
      {open && <AddServer name={name} onClose={() => setOpen(false)} />}
    </Dialog>
  );
}
