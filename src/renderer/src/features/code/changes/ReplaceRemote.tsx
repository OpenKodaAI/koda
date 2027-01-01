import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, ConfirmDialog } from '@/design-system/primitives';
import type { CommandFailure } from '../shared/CommandError';

export interface ReplaceRemoteProps {
  branch: string;
  defaultBranch: string;
  /** Commits of the remote branch that this one lacks, as of the last fetch. */
  behind: number;
  error: CommandFailure;
  busy: boolean;
  onReplace: () => void;
}

/**
 * The way out after an amended commit that was pushed before (L20 §6): the remote refuses it, and a
 * person may put this branch in its place. The lease of the Core still refuses when the remote
 * moved after the last fetch. Never offered for the default branch, which the Core protects.
 */
export function ReplaceRemote({
  branch,
  defaultBranch,
  behind,
  error,
  busy,
  onReplace,
}: ReplaceRemoteProps) {
  const { t } = useTranslation('code');
  const [asking, setAsking] = useState(false);
  if (error?.code !== 'git.rejected_non_fast_forward' || branch === defaultBranch) return null;
  return (
    <>
      <Button size="sm" variant="secondary" disabled={busy} onClick={() => setAsking(true)}>
        {t('commit.replace')}
      </Button>
      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        title={t('commit.replaceAsk', { branch })}
        description={
          behind > 0 ? t('commit.replaceLoses', { count: behind }) : t('commit.replaceUnknown')
        }
        confirmLabel={t('commit.replaceConfirm')}
        cancelLabel={t('common:actions.cancel')}
        tone="danger"
        onConfirm={onReplace}
      />
    </>
  );
}
