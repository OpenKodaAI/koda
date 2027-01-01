import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useDates } from '@/shared/preferences';
import type { SkillDetail } from '../imports/types';
import { runCommand, useQuery, useDataLayer } from '@/services';
import { Button, Dialog, Fold } from '@/design-system/primitives';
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

/** What holds the skill back, then its versions once there is more than one. */
export function SkillHistory({ id, dirty }: { id: string; dirty: boolean }) {
  const { t } = useTranslation('agents');
  const dates = useDates();
  const current = useQuery('skills.get', { id });
  const local = useDataLayer().target === 'desktop';
  const [source, review] = useState<SkillDetail>();
  const skill = current.data;
  if (!skill) return null;
  function restore(version: number) {
    void runCommand('skills.restoreVersion', { id, version })
      .then(() => useSkillsStore.getState().openSkill(id))
      .catch(() => undefined);
  }
  const open = !skill.scriptsTrusted || skill.missingTools.length > 0;
  return (
    <section className="flex flex-col gap-3 pt-6 text-sm text-fg-muted">
      {open ? (
        <div className="flex flex-col gap-1">
          {skill.missingTools.length > 0 ? (
            <p>{t('transfer.missingTools', { tools: skill.missingTools.join(', ') })}</p>
          ) : null}
          {skill.scriptsTrusted ? null : (
            <div className="flex items-center justify-between gap-3">
              {t('transfer.untrusted')}
              {local ? (
                <Button size="sm" disabled={dirty} onClick={() => review(skill)}>
                  {t('transfer.trustTitle')}
                </Button>
              ) : null}
            </div>
          )}
        </div>
      ) : null}
      {skill.versions.length > 1 ? (
        <Fold title={t('transfer.history')} value={`v${skill.version}`} level={3} className="gap-0">
          {skill.versions.map((row) => (
            <div key={row.version} className="flex min-h-10 items-center justify-between gap-2">
              <span>
                v{row.version} · {row.author} · {dates.dateTime(row.createdAt)}
              </span>
              {row.version !== skill.version && skill.source !== 'built-in' ? (
                <Button size="sm" disabled={dirty} onClick={() => restore(row.version)}>
                  {t('transfer.restore')}
                </Button>
              ) : null}
            </div>
          ))}
        </Fold>
      ) : null}
      {source && <TrustDialog source={source} close={() => review(undefined)} />}
    </section>
  );
}
