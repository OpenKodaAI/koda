import { useTranslation } from 'react-i18next';
import { ModelIcon } from '@/design-system/brands';
import { EffortPill } from '@/design-system/primitives';
import { cn } from '@/shared/lib/cn';
import { useEffortLabels, useModelSelectLabels } from '@/shared/models';
import { useChat } from '../chat-context';
import { useChatStore } from '../model';

export interface ContextModelLineProps {
  /** Name what runs the model; off where the line below says it. */
  runtime?: boolean;
  className?: string;
}

/** The conversation's model and its effort pill (the composer's current choice). */
export function ContextModelLine({ runtime = true, className }: ContextModelLineProps) {
  const { t } = useTranslation('chat');
  const { conversation, providers } = useChat();
  const settings = useChatStore((state) => state.chats[conversation.id]?.composer);
  const efforts = useEffortLabels();
  const labels = useModelSelectLabels();
  if (!settings?.modelId) return null;
  const provider = providers.find((p) => p.models.some((m) => m.id === settings.modelId));
  const model = provider?.models.find((m) => m.id === settings.modelId);

  return (
    <p className={cn('flex min-w-0 items-center gap-1.5 text-xs', className)}>
      <span className="sr-only">{t('composer.runningOn')}</span>
      <ModelIcon
        model={model?.slug ?? settings.modelId}
        provider={provider?.brand}
        size={14}
        label={null}
        color
        className="shrink-0"
      />
      <span className="min-w-0 truncate font-medium text-fg">
        {[model?.name ?? settings.modelId, runtime && model && labels.runtime(model)]
          .filter(Boolean)
          .join(' · ')}
      </span>
      {model?.efforts.length === 0 ? null : (
        <EffortPill effort={settings.effort} label={efforts[settings.effort]} size="sm" />
      )}
    </p>
  );
}
