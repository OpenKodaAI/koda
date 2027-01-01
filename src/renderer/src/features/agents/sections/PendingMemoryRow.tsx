import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { PointerOnlyNotice, useAnswerGate, type PointerPress } from '@/features/computer';
import { Button } from '@/design-system/primitives';
import { runCommand, type OutputOf } from '@/services';
import { Retry } from '../common/Retry';

type Decision = 'accept' | 'reject';

export function PendingMemoryRow({
  entry,
  refresh,
}: {
  entry: OutputOf<'memory.list'>['items'][number];
  refresh: () => void;
}) {
  const { t } = useTranslation('agents');
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const approvalId = entry.source === 'import' ? undefined : entry.provenance?.approvalId;
  const actionable = entry.source === 'import' || !!approvalId;
  const gate = useAnswerGate(approvalId);
  const review = async (action: Decision, press: PointerPress) => {
    if (!actionable || saving) return;
    const pressed = gate.press(press);
    if (!pressed) return;
    setSaving(true);
    setFailed(false);
    try {
      if (approvalId)
        await runCommand('approvals.answer', {
          approvalId,
          answer: action === 'accept' ? 'allow-once' : 'deny',
          ...pressed,
        });
      else if (entry.source === 'import')
        await runCommand('memory.reviewImported', { ids: [entry.id], action });
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
    }
  };
  return (
    <li className="flex flex-col gap-2 py-3">
      <div className="flex flex-col">
        <span className="text-base">{entry.title}</span>
        <p className="text-sm whitespace-pre-wrap text-fg-secondary">{entry.content}</p>
      </div>
      <PointerOnlyNotice gate={gate} />
      <div className="flex items-center gap-2">
        <Button
          size="sm"
          variant="secondary"
          disabled={!actionable || saving}
          onClick={(event) => void review('accept', event.nativeEvent)}
        >
          {t('recall.accept')}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={!actionable || saving}
          onClick={(event) => void review('reject', event.nativeEvent)}
        >
          {t('recall.reject')}
        </Button>
      </div>
      {!actionable || failed ? <Retry retry={refresh} /> : null}
    </li>
  );
}
