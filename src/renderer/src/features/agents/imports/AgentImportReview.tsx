import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useDates } from '@/shared/preferences';
import type { ImportReview } from './types';
import { runCommand, type CoreAgent } from '@/services';
import { Button, Checkbox, Dialog, Field, Input } from '@/design-system/primitives';
import { useMessageText } from '../store/use-agents';
import { SourceReview } from './SourceReview';

export function useChoices() {
  const [choices, set] = useState<string[]>([]);
  const has = (id: string) => choices.includes(id);
  const toggle = (id: string) => (on: boolean | 'indeterminate') =>
    set((prev) => (on === true ? [...new Set([...prev, id])] : prev.filter((v) => v !== id)));
  return { choices, has, toggle };
}

export function AgentImportReview({
  review,
  onImported,
  onClose,
}: {
  review: ImportReview;
  onImported: (agent: CoreAgent) => void;
  onClose: () => void;
}) {
  return <Review key={review.importId} review={review} onClose={onClose} onImported={onImported} />;
}

function Review({ review, onImported, onClose }: Parameters<typeof AgentImportReview>[0]) {
  const { t } = useTranslation('agents');
  const dates = useDates();
  const text = useMessageText();
  const [name, rename] = useState(review.name);
  const skills = useChoices(),
    trusted = useChoices(),
    active = useChoices(),
    pinned = useChoices();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const { importId } = review;
  async function finish(commit: boolean) {
    if (busy) return;
    setBusy(true);
    try {
      if (commit) {
        const result = await runCommand('agents.importCommit', {
          importId,
          name: name.trim(),
          acceptSkills: skills.choices,
          trustScripts: trusted.choices.filter(skills.has),
          acceptMemory: active.choices,
          pinMemory: pinned.choices.filter(active.has),
        });
        onImported(result);
      } else {
        await runCommand('agents.importDiscard', { importId });
        onClose();
      }
    } catch {
      setFailed(true);
      if (!commit) onClose();
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) void finish(false);
      }}
      title={t('transfer.review')}
      closeLabel={t('common:actions.close')}
      footer={
        <>
          <Button disabled={busy} onClick={() => void finish(false)}>
            {t('common:actions.cancel')}
          </Button>
          <Button
            disabled={busy || !name.trim()}
            variant="primary"
            onClick={() => void finish(true)}
          >
            {t('transfer.import')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4 text-sm">
        <p>{t('transfer.warning')}</p>
        <p>{t('transfer.progress', { time: dates.dateTime(review.expiresAt) })}</p>
        {review.warnings.map((warning, i) => (
          <p key={i}>{text(warning) || warning.key}</p>
        ))}
        <Field label={t('transfer.name')}>
          <Input value={name} onChange={(e) => rename(e.target.value)} />
        </Field>
        <p>
          {review.role} · {review.description}
        </p>
        <p>
          {review.modelId} {review.modelUnavailable && t('transfer.missing')}
        </p>
        <pre className="overflow-auto break-words whitespace-pre-wrap">{review.instructions}</pre>
        <pre className="overflow-auto whitespace-pre-wrap">
          {JSON.stringify(
            {
              tools: review.tools,
              permissions: review.permissions,
              fallbackAllowCrossing: review.fallbackAllowCrossing,
            },
            null,
            2,
          )}
        </pre>
        {review.routines.map((routine, i) => (
          <div key={i}>
            <strong>{routine.name}</strong>
            <pre className="whitespace-pre-wrap">{routine.instruction}</pre>
          </div>
        ))}
        {review.knowledge.map((item, i) => (
          <p key={i}>
            {item.kind} · {item.name} · {item.location}
          </p>
        ))}
        <p>{t('transfer.conversations', { count: review.conversationCount })}</p>
        {review.skills.map((skill) => (
          <div key={skill.name}>
            <Checkbox
              label={t('transfer.select', { name: skill.title })}
              checked={skills.has(skill.name)}
              onCheckedChange={skills.toggle(skill.name)}
            />
            <SourceReview
              skill={skill}
              disabled={!skills.has(skill.name)}
              trusted={trusted.has(skill.name)}
              trust={trusted.toggle(skill.name)}
            />
          </div>
        ))}
        {review.memory.map((entry, i) => (
          <div key={i}>
            <strong>{entry.title}</strong>
            <p className="whitespace-pre-wrap">{entry.content}</p>
            <Checkbox
              label={t('transfer.active')}
              checked={active.has(String(i))}
              onCheckedChange={active.toggle(String(i))}
            />
            <Checkbox
              label={t('transfer.pin')}
              disabled={!active.has(String(i))}
              checked={pinned.has(String(i))}
              onCheckedChange={pinned.toggle(String(i))}
            />
          </div>
        ))}
        {failed && <p role="alert">{t('library.failed')}</p>}
      </div>
    </Dialog>
  );
}
