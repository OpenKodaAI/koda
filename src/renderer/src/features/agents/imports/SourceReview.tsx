import { useEffect, useState } from 'react';
import type { ReviewSkill, SkillDetail } from './types';
import { useTranslation } from 'react-i18next';
import { useDataLayer, useQuery, type InputOf } from '@/services';
import { Checkbox, Skeleton } from '@/design-system/primitives';
import { Retry } from '../common/Retry';
import { reviewFiles } from './source';

type Selection = Required<Pick<InputOf<'skills.get'>, 'id' | 'approvalId'>>;
type ReviewProps = { skill: ReviewSkill | SkillDetail; disabled?: boolean } & (
  | { trusted: boolean; trust: (value: boolean) => void; approvalId?: never }
  | { trusted?: never; trust?: never; approvalId: Selection['approvalId'] }
);

export function SkillApprovalReview({ id, approvalId }: Selection) {
  const { t } = useTranslation('agents');
  const local = useDataLayer().target === 'desktop';
  const source = useQuery('skills.get', { id, approvalId }, { enabled: local });
  if (!local) return <p className="p-3 text-sm text-fg-secondary">{t('transfer.reviewDesktop')}</p>;
  if (source.status === 'loading') return <Skeleton lines={3} />;
  if (source.status !== 'ready' || !source.data) return <Retry retry={source.refetch} />;
  return <SourceReview key={approvalId} skill={source.data} approvalId={approvalId} />;
}

export function SourceReview({ skill, trusted, trust, disabled, approvalId }: ReviewProps) {
  const { t } = useTranslation('agents');
  const [attempt, setAttempt] = useState(0);
  const [files, setFiles] = useState<ReviewSkill['files'] | null>();
  useEffect(() => {
    const controller = new AbortController();
    const signal = controller.signal;
    void reviewFiles(skill, signal, approvalId)
      .then((result) => {
        if (!signal.aborted) setFiles(result);
      })
      .catch(() => {
        if (!signal.aborted) setFiles(null);
      });
    return () => controller.abort();
  }, [skill, attempt, approvalId]);
  const blocked = 'secretDetected' in skill && skill.secretDetected;
  return (
    <section className="flex min-w-0 flex-col gap-2 rounded-md border border-line p-3 text-sm">
      <strong>
        {skill.title} · {skill.name}
      </strong>
      <p>{skill.description}</p>
      <p>{skill.tools.join(', ')}</p>
      <pre className="overflow-auto break-words whitespace-pre-wrap">{skill.instructions}</pre>
      {files === null ? (
        <Retry retry={() => setAttempt((n) => n + 1)} />
      ) : !files ? (
        <Skeleton lines={2} />
      ) : (
        files.map((file) => (
          <div key={file.name}>
            <strong>
              {file.name} {file.script ? t('transfer.script') : null}
            </strong>
            <p className="text-xs break-all">
              {file.sizeBytes} B · SHA-256 {file.sha256}
            </p>
            {file.text !== undefined && (
              <pre className="max-h-72 overflow-auto break-words whitespace-pre-wrap">
                {file.text}
              </pre>
            )}
          </div>
        ))
      )}
      {blocked && <p role="alert">{t('transfer.sanitized')}</p>}
      {trust ? (
        <Checkbox
          label={t('transfer.trust')}
          checked={trusted}
          disabled={blocked || disabled || !files}
          onCheckedChange={(value) => trust(value === true)}
        />
      ) : (
        <p className="text-xs text-fg-secondary">{t('transfer.untrusted')}</p>
      )}
    </section>
  );
}
