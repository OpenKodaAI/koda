import type { MessageRef } from '@/domain';
import { i18n } from './index';

const VARIABLE = /\{\{(\w+)\}\}/g;

function lacks(key: string, params: Record<string, unknown>): boolean {
  const text: unknown = i18n.getResource(i18n.language, 'common', key);
  const needed = typeof text === 'string' ? [...text.matchAll(VARIABLE)] : [];
  return needed.some(([, name = '']) => params[name] === undefined || params[name] === '');
}

/**
 * Renders a Core message key (L00 §4.5): an error code from the `errors` namespace,
 * `<namespace>.<key>` of a loaded namespace (`common.offline_action_failed`), or a full key in
 * `common`. An unknown key shows the generic internal-error text.
 */
export function translateMessage(ref: MessageRef): string {
  const params = { ...(ref.params ?? {}) } as Record<string, unknown>;
  // `limit.reached` names which limit in `params.limit`: the ones that say something more than
  // "a limit" get their own sentence (`common` → `runLimit.<limit>`); the rest keep the generic one.
  if (ref.key === 'limit.reached' && typeof params['limit'] === 'string') {
    const key = `runLimit.${params['limit']}`;
    if (i18n.exists(key, { ns: 'common' })) return i18n.t(key, { ns: 'common' });
  }
  // A command that stopped after some of its parts says how many were done (L20 §5.9), and what
  // helps on a host is not what helps on this computer (L20 §5.1).
  const context = params['context'];
  if (context === 'partial' || context === 'onHost') {
    const key = `${context}.${ref.key}`;
    if (i18n.exists(key, { ns: 'common' })) return i18n.t(key, { ...params, ns: 'common' });
  }
  // A refusal with a reason that the user can act on says it (`common` → `refused.<code>.<reason>`).
  if (typeof params['reason'] === 'string') {
    const key = `refused.${ref.key}.${params['reason']}`;
    if (i18n.exists(key, { ns: 'common' })) return i18n.t(key, { ...params, ns: 'common' });
  }
  // A text that names somebody or a number (`common` → `named.<key>`) needs all of its values. A
  // place that does not know them gets the text without them (L00 §4.5).
  const named = `named.${ref.key}`;
  if (i18n.exists(named, { ns: 'common' }) && !lacks(named, params))
    return i18n.t(named, { ...params, ns: 'common' });
  if (i18n.exists(ref.key, { ns: 'errors' })) return i18n.t(ref.key, { ...params, ns: 'errors' });
  const dot = ref.key.indexOf('.');
  if (dot > 0) {
    const ns = ref.key.slice(0, dot);
    const key = ref.key.slice(dot + 1);
    if (i18n.exists(key, { ns })) return i18n.t(key, { ...params, ns });
  }
  // Keys main shares with the renderer (`storage.confirm.*`, `shell.*`) live in `common`.
  if (i18n.exists(ref.key, { ns: 'common' })) return i18n.t(ref.key, { ...params, ns: 'common' });
  return i18n.t('core.internal', { ns: 'errors' });
}

/**
 * The reason text an error's `params.reason` names (`settings.invalid_value`,
 * `settings.precondition`), from the settings namespace; undefined when there is none.
 */
export function translateReason(ref: MessageRef): string | undefined {
  const reason = ref.params?.['reason'];
  if (typeof reason !== 'string') return undefined;
  const key = `reasons.${reason}`;
  return i18n.exists(key, { ns: 'settings' }) ? i18n.t(key, { ns: 'settings' }) : undefined;
}
