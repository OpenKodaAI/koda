import { useTranslation } from 'react-i18next';
import { Button } from '@/design-system/primitives';
import { useDataLayer, useQuery, type HostView } from '@/services';
import { cn } from '@/shared/lib/cn';
import { translateMessage } from '@/shared/i18n/translate-message';
import { hostQuestion, hostState, isAstray, isRival, type HostStep } from '../lib/state';
import { useHere, useHostName } from '../hooks/use-hosts';
import { answerHost } from '../lib/questions';

export interface HostNoticeProps {
  host: HostView;
  /** The steps that only the page of the hosts can take. */
  onStep?: (step: HostStep) => void;
}

/** Why the host is not connected, and the step that only the person can take. */
export function HostNotice({ host, onStep }: HostNoticeProps) {
  const { t } = useTranslation('hosts');
  const nameOf = useHostName();
  const here = useHere();
  const { target } = useDataLayer();
  const asked = hostQuestion(host);
  // The way back is a step of the person too. Behind a jump host it is that one's.
  const astray = isAstray(host) && !host.via;
  const rival = isRival(host) && !host.via;
  const at = host.via ?? host.id;
  // The list knows that a key is refused, and only the host itself why.
  const { data: verdict } = useQuery(
    'hosts.get',
    { id: at as `hst_${string}` },
    { enabled: asked === 'changed-key', select: (view) => view.keyCheck?.verdict },
  );
  const question = asked === 'changed-key' && verdict === 'revoked' ? 'revoked' : asked;
  const loud = hostState(host) === 'blocked' || hostState(host) === 'failed';
  const way = host.via ? nameOf(host.via) : undefined;
  const text = question
    ? way && question !== 'reenable'
      ? t(`questionOnWay.${question}`, { name: way, ...here })
      : t(`question.${question}`, here)
    : astray
      ? t('question.moved')
      : host.error
        ? `${way ? `${t('through', { name: way })} ` : ''}${translateMessage(host.error)}`
        : undefined;
  if (!text && !host.cleanupPending && !host.killSwitchOn) return null;
  return (
    <div className="flex flex-col items-start gap-1.5">
      {text ? (
        <p
          role={loud ? 'alert' : 'status'}
          className={cn('text-xs', loud ? 'text-danger' : 'text-warning')}
        >
          {text}
        </p>
      ) : null}
      {(asked || astray || rival) && target === 'pwa' ? (
        <p className="text-xs text-fg-secondary">{t('common:local_only')}</p>
      ) : asked && question && (asked !== 'reenable' || onStep) ? (
        <Button
          size="sm"
          variant="secondary"
          onClick={() => (asked === 'reenable' ? onStep?.('reenable') : answerHost(host, asked))}
        >
          {t(`answer.${question}`)}
        </Button>
      ) : null}
      {rival && onStep && target !== 'pwa' ? (
        <Button size="sm" variant="secondary" onClick={() => onStep('namespace')}>
          {t('namespace.use')}
        </Button>
      ) : null}
      {astray && onStep && target !== 'pwa' ? (
        <div className="flex flex-wrap gap-2">
          {host.archivedAt ? null : (
            <>
              <Button size="sm" variant="secondary" onClick={() => onStep('edit')}>
                {t('moved.edit')}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => onStep('later')}>
                {t('moved.later')}
              </Button>
            </>
          )}
          <Button size="sm" variant="ghost" onClick={() => onStep('give-up')}>
            {t('owed.abandon', { name: host.name })}
          </Button>
        </div>
      ) : null}
      {host.killSwitchOn ? (
        <p role="status" className="text-xs text-danger">
          {t('killSwitchOn')}
        </p>
      ) : null}
      {host.cleanupPending ? <p className="text-xs text-warning">{t('cleanupPending')}</p> : null}
    </div>
  );
}
