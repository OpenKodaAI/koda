import { CircleCheck, FileWarning, MessageSquare } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useCommand, useQuery } from '@/services';
import { lastValue, pullInput } from '@/services/code';
import { CommandError } from '../shared/CommandError';
import { CodeQueryState } from '../shared/CodeQueryState';
import {
  Avatar,
  Button,
  Checkbox,
  fieldBox,
  SplitButton,
  Textarea,
  toast,
} from '@/design-system/primitives';
import { cn } from '@/shared/lib/cn';
import { NEW_REVIEW, prKey, useReviewStore, type ReviewAction } from '../store/review-store';

export interface CommentBoxProps {
  repoId: string;
  number: number;
  userName: string;
  disabled?: boolean;
  headSha: string;
}

const icons = {
  comment: <MessageSquare strokeWidth={1.75} />,
  approve: <CircleCheck strokeWidth={1.75} />,
  'request-changes': <FileWarning strokeWidth={1.75} />,
} as const;

/** New comment with Comment / Approve / Request changes. */
export function CommentBox({ repoId, number, userName, disabled, headSha }: CommentBoxProps) {
  const { t } = useTranslation('code');
  const input = pullInput(repoId, number);
  const key = prKey(input.repoId, number);
  const notes = useQuery('code.listNotes', { scope: 'pr:' + key });
  const review = useCommand('code.submitReview');
  const {
    body,
    action,
    notes: selected,
    sending,
  } = useReviewStore((state) => state.drafts[key] ?? NEW_REVIEW);
  const { editDraft, dropDraft } = useReviewStore.getState();
  const [empty, setEmpty] = useState(false);
  const known = lastValue(notes);
  const all = known ?? [];
  const ids = all
    .filter((note) => selected.includes(note.id) && (!note.commitSha || note.commitSha === headSha))
    .map((note) => note.id);
  const busy = disabled || sending;
  // A draft can be shown again before its notes are read.
  const outdated = !!known && ids.length !== selected.length;
  const blocked =
    busy ||
    ids.length > 500 ||
    outdated ||
    (selected.length > 0 && (!known || notes.refetching || !!notes.error));

  async function submit() {
    if (blocked) return;
    if (action === 'comment' && !body.trim() && !ids.length) {
      setEmpty(true);
      return;
    }
    setEmpty(false);
    editDraft(key, { sending: true });
    const result = await review.run({
      ...input,
      action,
      ...(body.trim() ? { body: body.trim() } : {}),
      ...(ids.length ? { notes: ids } : {}),
    });
    if (!result) {
      // A forge may already have accepted part of the review. Reconcile before selecting again.
      editDraft(key, { sending: false, ...(ids.length ? { notes: [] } : {}) });
      if (ids.length) void notes.refetch();
      return;
    }
    toast({ title: t(`review.submitted.${action}`), tone: 'success' });
    dropDraft(key);
  }
  return (
    <div className="flex gap-3">
      <Avatar name={userName || ' '} size="lg" className="mt-1" />
      <div className={cn('flex min-w-0 flex-1 flex-col gap-2 rounded-lg p-3', fieldBox)}>
        <CodeQueryState query={notes} />
        {all.length > 0 && (
          <fieldset disabled={busy || notes.refetching || !!notes.error} className="space-y-2">
            <legend className="text-sm font-medium">{t('review.selectNotes')}</legend>
            {all.map((note) => (
              <Checkbox
                key={note.id}
                label={
                  <span className="break-all">
                    {note.path} · {note.line} · {note.body}
                  </span>
                }
                checked={selected.includes(note.id)}
                disabled={!!note.commitSha && note.commitSha !== headSha}
                onCheckedChange={(checked) =>
                  editDraft(key, {
                    notes: checked
                      ? [...selected, note.id]
                      : selected.filter((id) => id !== note.id),
                  })
                }
              />
            ))}
          </fieldset>
        )}
        {outdated && (
          <Button disabled={busy} size="sm" onClick={() => editDraft(key, { notes: [] })}>
            {t('review.clearOutdated')}
          </Button>
        )}
        <CommandError error={review.error} />
        {empty && (
          <p className="text-sm text-danger" role="alert">
            {t('review.empty')}
          </p>
        )}
        <Textarea
          variant="plain"
          autoGrow
          minRows={3}
          maxRows={12}
          value={body}
          disabled={busy}
          maxLength={131072}
          aria-label={t('review.commentLabel')}
          placeholder={t('review.commentPlaceholder')}
          onChange={(event) => editDraft(key, { body: event.target.value })}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
              event.preventDefault();
              void submit();
            }
          }}
        />
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs text-fg-muted">{t('review.markdownHint')}</span>
          <SplitButton
            variant={action === 'comment' ? 'secondary' : 'primary'}
            icon={icons[action]}
            disabled={blocked}
            loading={sending}
            onClick={() => void submit()}
            selected={action}
            menuLabel={t('review.moreActions')}
            onSelect={(value) => editDraft(key, { action: value as ReviewAction })}
            options={(['comment', 'approve', 'request-changes'] as const).map((value) => ({
              value,
              label: t(`review.action.${value}`),
              description: t(`review.actionHint.${value}`),
              icon: icons[value],
            }))}
          >
            {t(`review.action.${action}`)}
          </SplitButton>
        </div>
      </div>
    </div>
  );
}
