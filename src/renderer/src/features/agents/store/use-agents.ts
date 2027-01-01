import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import type { MessageRef } from '@/domain';
import { useAgentView, useAgentViews, type AgentView, type Resource } from '@/services';

/**
 * Text for a Core message key (L00 §4.5) the agent rows carry (`activity`, activity summaries):
 * `<namespace>.<key>` of a loaded namespace, else the key in `common`; unknown keys show nothing.
 */
export function useMessageText(): (ref: MessageRef) => string {
  const { t, i18n } = useTranslation();
  return useCallback(
    (ref: MessageRef) => {
      const params = { ...(ref.params ?? {}) } as Record<string, unknown>;
      const dot = ref.key.indexOf('.');
      if (dot > 0) {
        const ns = ref.key.slice(0, dot);
        const key = ref.key.slice(dot + 1);
        if (i18n.exists(key, { ns })) return t(key, { ...params, ns });
      }
      return i18n.exists(ref.key, { ns: 'common' }) ? t(ref.key, { ...params, ns: 'common' }) : '';
    },
    [t, i18n],
  );
}

/** Every agent (`agents.list`, L10), as the screens' view. */
export function useAgentList(): Resource<AgentView[]> {
  return useAgentViews(useMessageText());
}

/** One agent by id (`agents.get`); `data` is undefined when it does not exist. */
export function useAgent(id: string): ReturnType<typeof useAgentView> {
  return useAgentView(id, useMessageText());
}
