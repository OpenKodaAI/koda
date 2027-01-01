import { Inbox, MessageSquare, VolumeX } from 'lucide-react';
import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import type { Conversation } from '@/domain';
import { Combobox, Field, SegmentedControl } from '@/design-system/primitives';
import { coreEntityId } from '@/services';
import type { AutomationDraft, DestinationKind } from '../lib/draft';

export interface DestinationFieldsProps {
  value: AutomationDraft['destination'];
  conversations: Conversation[];
  onChange: (destination: AutomationDraft['destination']) => void;
}

const coreId = (conversation: Conversation) => coreEntityId('cnv', conversation.id);

const conversationLabel = (conversation: Conversation) =>
  conversation.kind === 'channel' ? `#${conversation.title}` : conversation.title;

/** Where results go: a conversation, the Inbox, or nowhere. */
export function DestinationFields({ value, conversations, onChange }: DestinationFieldsProps) {
  const { t } = useTranslation('automations');
  const id = useId();
  const choices = conversations.filter((item) => item.kind !== 'session');

  const options = choices.map((conversation) => ({
    value: coreId(conversation) as string,
    label: conversationLabel(conversation),
    description: conversation.tag,
  }));
  // The saved place stays readable when the list does not have it, such as an archived channel.
  if (value.conversationId && !options.some((row) => row.value === value.conversationId))
    options.push({
      value: value.conversationId,
      label: value.label || value.conversationId,
      description: undefined,
    });

  const setKind = (kind: DestinationKind) => {
    if (kind === value.kind) return;
    if (kind === 'conversation') {
      const current = choices.find((item) => coreId(item) === value.conversationId) ?? choices[0];
      onChange({
        kind,
        conversationId: current ? coreId(current) : value.conversationId,
        label: current ? conversationLabel(current) : value.label,
      });
    } else {
      onChange({ kind, conversationId: '', label: '' });
    }
  };

  return (
    <>
      <SegmentedControl<DestinationKind>
        aria-label={t('form.where')}
        value={value.kind}
        onValueChange={setKind}
        fullWidth
        options={[
          {
            value: 'conversation',
            label: t('form.conversation'),
            icon: <MessageSquare strokeWidth={1.75} />,
          },
          { value: 'inbox', label: t('form.inbox'), icon: <Inbox strokeWidth={1.75} /> },
          { value: 'none', label: t('form.none'), icon: <VolumeX strokeWidth={1.75} /> },
        ]}
      />
      {value.kind === 'conversation' ? (
        <Field label={t('form.conversationLabel')} htmlFor={id}>
          <Combobox
            id={id}
            searchPlaceholder={t('form.search')}
            emptyText={t('form.noMatch')}
            value={value.conversationId}
            onValueChange={(conversationId) => {
              const conversation = choices.find((item) => coreId(item) === conversationId);
              onChange({
                kind: 'conversation',
                conversationId,
                label: conversation ? conversationLabel(conversation) : conversationId,
              });
            }}
            options={options}
          />
        </Field>
      ) : (
        <p className="text-xs text-fg-muted">
          {value.kind === 'inbox' ? t('form.inboxHint') : t('form.noneHint')}
        </p>
      )}
    </>
  );
}
