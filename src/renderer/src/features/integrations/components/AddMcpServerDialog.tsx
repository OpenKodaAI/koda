import { useState } from 'react';
import { McpImportReview } from './mcp/McpImportReview';
import { McpRegistry } from './mcp/McpRegistry';
import { McpRuntimes } from './mcp/McpRuntimes';
import { useSearchParams } from 'react-router';
import { isId } from '@/services';
import { ServerReview } from './mcp/ServerReview';
import { IntegrationReview } from './mcp/IntegrationReview';
import { useTranslation } from 'react-i18next';
import { Dialog, SegmentedControl } from '@/design-system/primitives';
import { emptyDraft, type McpDraft } from '../lib/mcp';
import { useIntegrations } from '../store';
import { McpEditor } from './mcp/McpEditor';

const tabs = ['manual', 'registry', 'import', 'runtime'] as const;
function AddServer({ name, onClose }: { name: string; onClose: () => void }) {
  const { t } = useTranslation('integrations');
  const [tab, setTab] = useState<(typeof tabs)[number]>('manual');
  const [initial, setInitial] = useState({ ...emptyDraft(), name });
  const [revision, setRevision] = useState(0);
  function pick(draft: McpDraft) {
    setRevision((n) => n + 1);
    setInitial(draft);
    setTab('manual');
  }
  return (
    <div className="flex flex-col gap-4">
      <SegmentedControl
        fullWidth
        size="sm"
        aria-label={t('mcpDialog.title')}
        value={tab}
        onValueChange={setTab}
        options={tabs.map((value) => ({ value, label: t('mcpManage.' + value) }))}
      />
      <div hidden={tab !== 'manual'}>
        <McpEditor key={revision} initial={initial} onClose={onClose} />
      </div>
      {tab === 'registry' && <McpRegistry pick={pick} />}
      {tab === 'import' && <McpImportReview />}
      {tab === 'runtime' && <McpRuntimes />}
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
      description={t('mcpDialog.description')}
      size="lg"
      closeLabel={t('common:actions.close')}
    >
      {open && <AddServer name={name} onClose={() => setOpen(false)} />}
    </Dialog>
  );
}
