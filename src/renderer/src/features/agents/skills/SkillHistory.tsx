import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useDates } from '@/shared/preferences';
import type { SkillDetail } from '../imports/types';
import { runCommand, useQuery, useDataLayer } from '@/services';
import { Button, Dialog } from '@/design-system/primitives';
import { SourceReview } from '../imports/SourceReview';
import { useSkillsStore } from '../store/skills-store';

function TrustDialog({ source, close }: { source: SkillDetail; close: () => void }) {
  const { t } = useTranslation('agents');
  const [trusted, trust] = useState(false);
  const [busy, setBusy] = useState(false);
  async function confirm() {
    setBusy(true);
    try {
      await runCommand('skills.trustScripts', { id: source.id, version: source.version });
      useSkillsStore.getState().openSkill(source.id);
    } catch {
      setBusy(false);
    }
  }
  return (
    <Dialog
      open
      title={t('transfer.trustTitle')}
      closeLabel={t('common:actions.close')}
      onOpenChange={(open) => {
        if (!open) close();
      }}
      footer={
        <Button disabled={!trusted || busy} onClick={confirm}>
          {t('common:actions.save')}
        </Button>
      }
    >
      <SourceReview skill={source} trusted={trusted} trust={trust} />
    </Dialog>
  );
}

export function SkillHistory({ id, dirty }: { id: string; dirty: boolean }) {
  const { t } = useTranslation('agents');
  const dates = useDates();
  const current = useQuery('skills.get', { id });
  const usage = useQuery('skills.usage', { id });
  const local = useDataLayer().target === 'desktop';
  const [source, review] = useState<SkillDetail>();
  const skill = current.data;
  if (!skill) return null;
  function restore(version: number) {
    void runCommand('skills.restoreVersion', { id, version })
      .then(() => useSkillsStore.getState().openSkill(id))
      .catch(() => undefined);
  }
  return (
    <section className="mb-4 flex flex-col gap-2 text-sm text-fg-secondary">
      <p>
        {t('transfer.source')} · {skill.source} · v{skill.version}
      </p>
      {usage.data && <p>{t('transfer.usage', { count: usage.data.agentIds.length })}</p>}
      {!!skill.missingTools.length && (
        <p>{t('transfer.missingTools', { tools: skill.missingTools.join(', ') })}</p>
      )}
      {!skill.scriptsTrusted && (
        <div>
          {t('transfer.untrusted')}{' '}
          {local && (
            <Button size="sm" disabled={dirty} onClick={() => review(skill)}>
              {t('transfer.trustTitle')}
            </Button>
          )}
        </div>
      )}
      <details>
        <summary>{t('transfer.history')}</summary>
        {skill.versions.map((row) => (
          <div key={row.version} className="flex items-center justify-between gap-2 py-1">
            <span>
              v{row.version} · {row.author} · {dates.dateTime(row.createdAt)}
            </span>
            {row.version !== skill.version && skill.source !== 'built-in' && (
              <Button size="sm" disabled={dirty} onClick={() => restore(row.version)}>
                {t('transfer.restore')}
              </Button>
            )}
          </div>
        ))}
      </details>
      {source && <TrustDialog source={source} close={() => review(undefined)} />}
    </section>
  );
}
