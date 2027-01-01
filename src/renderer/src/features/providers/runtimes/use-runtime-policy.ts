import { useTranslation } from 'react-i18next';
import { useDataLayer, useQuery, type InputOf, type OutputOf } from '@/services';

export type RuntimeTarget = InputOf<'guardrails.enforcement'>;
export type Enforcement = OutputOf<'guardrails.enforcement'>;
export type RuntimePolicy = ReturnType<typeof useRuntimePolicy>;

function matches(view: Enforcement | undefined, target: RuntimeTarget) {
  if (!view || view.agentId !== target.agentId) return false;
  if (target.hostId) return target.hostId === view.target;
  return !!target.sessionId || view.target === 'local';
}

export function useRuntimePolicy(target: RuntimeTarget) {
  const { t } = useTranslation('providers');
  const local = useDataLayer().target !== 'pwa';
  const enforcement = useQuery('guardrails.enforcement', target);
  const view =
    enforcement.status === 'ready' && matches(enforcement.data, target)
      ? enforcement.data
      : undefined;
  const cli = !!view && view.runtime !== 'native';
  const capabilities = useQuery('runtimes.capabilities', target, { enabled: cli });
  const caps = cli && capabilities.status === 'ready' ? capabilities.data : undefined;
  const loading = enforcement.status === 'loading' || (cli && capabilities.status === 'loading');
  const checking = enforcement.refetching || (cli && capabilities.refetching);
  const unavailable = !view || (cli && !caps);
  const reason =
    loading || checking ? t('runtime.loading') : unavailable ? t('policy.unavailable') : undefined;
  const refresh = () =>
    Promise.all([enforcement.refetch(), ...(cli ? [capabilities.refetch()] : [])]);
  return { target, view, caps, local, checking, loading, reason, unavailable, refresh };
}
