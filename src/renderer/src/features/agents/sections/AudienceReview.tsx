import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Checkbox, Dialog, Field, Select } from '@/design-system/primitives';
import { GuaranteeRows } from '@/features/providers';
import type { AgentView } from '@/services';
import type { ExternalAck } from '../lib/external-access';

type Memory = NonNullable<AgentView['externalMemory']>;
const levels: Memory[] = ['off', 'pinned', 'pinned-and-recall'];
interface Details {
  agent: AgentView;
  entry?: ExternalAck;
}

function ExternalNotes({ agent }: { agent: AgentView }) {
  const { t } = useTranslation('agents');
  return (
    <>
      <p className="break-all">
        {t('audience_anyone_folder', { folder: agent.storage.outputDir })}
      </p>
      <p>{t('audience_anyone_skills')}</p>
    </>
  );
}
function useScopeRisk(entry: ExternalAck | undefined) {
  const { t } = useTranslation('agents');
  if (!entry) return;
  const runtime = t('providers:runtime.name.' + entry.runtime, { defaultValue: entry.runtime });
  const target = entry.targetKey === 'local' ? t('providers:runtime.local') : entry.targetKey;
  return t('external_runtime_scope_risk', { runtime, target });
}

export function ExternalSummary({ agent, entry }: Details) {
  const { t } = useTranslation('agents');
  const risk = useScopeRisk(entry);
  return (
    <div className="flex flex-col gap-1 text-xs text-fg-secondary">
      <ExternalNotes agent={agent} />
      <p>
        {t('external.' + (agent.externalMemory ?? 'off'))} ·{' '}
        {t(agent.externalKnowledge ? 'external.knowledgeOn' : 'external.knowledgeOff')}
      </p>
      <p>{t('external_memory_risk')}</p>
      <p>{t('external_knowledge_risk')}</p>
      {entry && (
        <>
          <GuaranteeRows rows={entry.rows} />
          <p className="text-warning">{risk}</p>
        </>
      )}
    </div>
  );
}

interface ReviewProps extends Details {
  close: () => void;
  onSave: (memory: Memory, knowledge: boolean) => void;
}
export function AudienceReview({ agent, entry, close, onSave }: ReviewProps) {
  const { t } = useTranslation('agents');
  const [memory, setMemory] = useState<Memory>(agent.externalMemory ?? 'off');
  const [knowledge, setKnowledge] = useState(!!agent.externalKnowledge);
  const [checked, setChecked] = useState(false);
  const risk = useScopeRisk(entry);
  return (
    <Dialog
      open
      title={t('external.title')}
      onOpenChange={close}
      closeLabel={t('common:actions.close')}
      footer={
        <>
          <Button variant="ghost" onClick={close}>
            {t('common:actions.cancel')}
          </Button>
          <Button
            variant="primary"
            disabled={!!entry && !checked}
            onClick={() => onSave(memory, knowledge)}
          >
            {t('external.allow')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3 text-sm">
        <ExternalNotes agent={agent} />
        <Field label={t('external.memory')} hint={t('external_memory_risk')}>
          <Select
            value={memory}
            onValueChange={setMemory}
            options={levels.map((value) => ({ value, label: t('external.' + value) }))}
          />
        </Field>
        <Checkbox
          checked={knowledge}
          onCheckedChange={(next) => setKnowledge(next === true)}
          label={t('external.knowledge')}
          description={t('external_knowledge_risk')}
        />
        {entry && (
          <>
            <GuaranteeRows rows={entry.rows} />
            <Checkbox
              label={risk}
              checked={checked}
              onCheckedChange={(next) => setChecked(next === true)}
            />
          </>
        )}
      </div>
    </Dialog>
  );
}
