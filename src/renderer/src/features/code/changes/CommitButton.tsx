import {
  Archive,
  ArrowUp,
  GitCommitHorizontal,
  GitPullRequestArrow,
  PenLine,
  Plus,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { SplitButton } from '@/design-system/primitives';
import type { CommitStage } from '../lib/commit-flow';

export type CommitAlternative = 'commit-push' | 'amend' | 'stash';

export interface CommitButtonProps {
  stage: CommitStage;
  busy: boolean;
  fork: boolean;
  stagedCount: number;
  ahead: number;
  prNumber?: number;
  disabled?: boolean;
  onPrimary: () => void;
  onAlternative: (value: CommitAlternative) => void;
}

const icons = {
  stage: <Plus strokeWidth={1.75} />,
  commit: <GitCommitHorizontal strokeWidth={1.75} />,
  push: <ArrowUp strokeWidth={1.75} />,
  'create-pr': <GitPullRequestArrow strokeWidth={1.75} />,
  'view-pr': <GitPullRequestArrow strokeWidth={1.75} />,
  clean: <GitCommitHorizontal strokeWidth={1.75} />,
} as const;

/** The one stateful primary action of the commit panel, with alternatives in its menu. */
export function CommitButton({
  stage,
  busy,
  fork,
  stagedCount,
  ahead,
  prNumber,
  disabled,
  onPrimary,
  onAlternative,
}: CommitButtonProps) {
  const { t } = useTranslation('code');
  const label = {
    stage: t('commit.stageAll'),
    commit: t('commit.commit', { count: stagedCount }),
    push: t('commit.push', { count: ahead }),
    'create-pr': t('commit.createPr'),
    'view-pr': t('commit.viewPr', { number: prNumber }),
    clean: t('commit.clean'),
  }[stage];
  return (
    <SplitButton
      variant="primary"
      className="w-full [&>button:first-child]:flex-1"
      icon={icons[stage]}
      loading={busy}
      disabled={disabled || stage === 'clean'}
      onClick={onPrimary}
      menuLabel={t('commit.more')}
      onSelect={(value) => onAlternative(value as CommitAlternative)}
      options={[
        {
          value: 'commit-push',
          label: t('commit.commitPush'),
          description: t('commit.commitPushHint'),
          icon: <ArrowUp strokeWidth={1.75} />,
        },
        {
          value: 'amend',
          label: t('commit.amend'),
          description: t('commit.amendHint'),
          icon: <PenLine strokeWidth={1.75} />,
        },
        {
          value: 'stash',
          label: t('commit.stash'),
          description: t('commit.stashHint'),
          icon: <Archive strokeWidth={1.75} />,
        },
      ].filter(
        (option) =>
          option.value === 'stash' ||
          (stage === 'commit' && (!fork || option.value !== 'commit-push')),
      )}
    >
      <span key={stage} className="animate-fade-up">
        {label}
      </span>
    </SplitButton>
  );
}
