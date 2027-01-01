import { MousePointerClick } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { AnswerGate } from '../hooks/use-answer-gate';
import { useAgentName } from '../hooks/use-agent-name';
import { StopButton } from './StopButton';

/**
 * Why a key does not answer now, and the way for a person who has no pointer: end the session,
 * then answer. Nothing while no agent has the screen.
 */
export function PointerOnlyNotice({ gate }: { gate: AnswerGate }) {
  const { screen, blocked } = gate;
  return screen ? <Notice session={screen} blocked={blocked} /> : null;
}

function Notice({
  session,
  blocked,
}: {
  session: NonNullable<AnswerGate['screen']>;
  blocked: boolean;
}) {
  const { t } = useTranslation('computer');
  const agent = useAgentName(session.agentId);
  return (
    <div
      role="note"
      className="flex flex-col items-start gap-1.5 rounded-md bg-inset px-3 py-2 text-xs text-fg-secondary"
    >
      <p className="flex gap-1.5">
        <MousePointerClick strokeWidth={1.75} className="mt-px size-3.5 shrink-0" aria-hidden />
        <span>{t('approval.pointerOnly', { agent })}</span>
      </p>
      <p>{t('approval.otherWay')}</p>
      <p role="status" className="font-medium text-warning empty:hidden">
        {blocked ? t('approval.blocked') : ''}
      </p>
      <StopButton sessionId={session.id} label={t('approval.end')} size="xs" variant="outline" />
    </div>
  );
}
