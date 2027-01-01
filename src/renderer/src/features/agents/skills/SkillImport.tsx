import { FileInput } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { SkillImportReview } from '../imports/types';
import type { Agent } from '@/domain';
import { useDataLayer, runCommand, pickGrants } from '@/services';
import { Button, Dialog, Checkbox, Input, Field, toast } from '@/design-system/primitives';
import { SourceReview } from '../imports/SourceReview';
import { useChoices } from '../imports/AgentImportReview';
import type { SkillPlacement } from '../lib/skills';
import { SkillScopeField } from './SkillScopeField';
import { placementOf } from './skill-commands';

export function SkillImport({ agents }: { agents: Agent[] }) {
  const { t } = useTranslation('agents');
  const layer = useDataLayer();
  const [review, set] = useState<SkillImportReview>();
  const [busy, pending] = useState(false);
  async function pick() {
    pending(true);
    try {
      const [grant] = await pickGrants(layer, { kind: 'file' });
      if (grant) set(await runCommand('skills.importStage', { grant }));
    } catch {
      toast({ tone: 'danger', title: t('library.unavailable') });
    } finally {
      pending(false);
    }
  }
  return (
    <>
      <Button
        size="sm"
        variant="ghost"
        icon={<FileInput strokeWidth={1.75} />}
        disabled={busy}
        onClick={pick}
      >
        {t('transfer.import')}
      </Button>
      {review && <SkillReview review={review} agents={agents} close={() => set(undefined)} />}
    </>
  );
}
function SkillReview({
  review,
  agents,
  close,
}: {
  review: SkillImportReview;
  agents: Agent[];
  close: () => void;
}) {
  const { t } = useTranslation('agents');
  const use = useChoices(),
    trust = useChoices();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [names, rename] = useState<Record<string, string>>(() =>
    Object.fromEntries(review.skills.map((row) => [row.name, row.suggestedName ?? row.name])),
  );
  const [dest, setDest] = useState<Record<string, SkillPlacement>>({});
  const scope = (name: string): SkillPlacement => dest[name] ?? { scope: 'global' };
  async function commit() {
    setBusy(true);
    try {
      const picks = use.choices.map((name) => ({
        name,
        rename: names[name],
        trustScripts: trust.has(name),
        placement: placementOf(scope(name)),
      }));
      await runCommand('skills.importCommit', { importId: review.importId, picks });
      close();
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog
      open
      title={t('transfer.review')}
      closeLabel={t('common:actions.close')}
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
      footer={
        <Button disabled={busy || !use.choices.length} onClick={commit}>
          {t('transfer.import')}
        </Button>
      }
    >
      <div className="flex flex-col gap-4">
        {review.skills.map((skill) => (
          <div key={skill.name} className="flex flex-col gap-2">
            <Checkbox
              label={t('transfer.select', { name: skill.title })}
              checked={use.has(skill.name)}
              onCheckedChange={use.toggle(skill.name)}
            />
            <SourceReview
              skill={skill}
              disabled={!use.has(skill.name)}
              trusted={trust.has(skill.name)}
              trust={trust.toggle(skill.name)}
            />
            <Field label={t('transfer.name')}>
              <Input
                value={names[skill.name]}
                onChange={(e) => rename({ ...names, [skill.name]: e.target.value })}
              />
            </Field>
            <SkillScopeField
              value={scope(skill.name)}
              onChange={(placement) => setDest({ ...dest, [skill.name]: placement })}
              agents={agents}
            />
          </div>
        ))}
        {error && <p role="alert">{t('library.failed')}</p>}
      </div>
    </Dialog>
  );
}
