import { Plus, X } from 'lucide-react';
import { useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { Combobox, IconButton, Input } from '@/design-system/primitives';

const NONE = '__none';
const NEW = '__new';

export interface GroupFieldProps {
  value: string;
  onChange: (group: string) => void;
  /** Groups already in use. */
  groups: string[];
  className?: string;
}

/** Pick an existing label group, none, or type a new one. */
export function GroupField({ value, onChange, groups, className }: GroupFieldProps) {
  const { t } = useTranslation('tasks');
  const [typing, setTyping] = useState(() => value !== '' && !groups.includes(value));
  const inputRef = useRef<HTMLInputElement>(null);
  const pickerRef = useRef<HTMLButtonElement>(null);
  const show = (next: boolean) => {
    flushSync(() => setTyping(next));
    (next ? inputRef : pickerRef).current?.focus();
  };

  if (typing) {
    return (
      <Input
        ref={inputRef}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        aria-label={t('workflow.labels.group')}
        placeholder={t('workflow.labels.groupPlaceholder')}
        maxLength={24}
        containerClassName={className}
        trailing={
          <IconButton
            size="xs"
            label={t('workflow.labels.backToGroups')}
            onClick={() => {
              onChange('');
              show(false);
            }}
            className="-mr-1.5"
          >
            <X strokeWidth={1.75} />
          </IconButton>
        }
      />
    );
  }

  return (
    <Combobox
      ref={pickerRef}
      value={value || NONE}
      onValueChange={(next) => {
        if (next === NEW) {
          onChange('');
          show(true);
          return;
        }
        onChange(next === NONE ? '' : next);
      }}
      options={[
        { value: NONE, label: t('workflow.labels.noGroup') },
        ...groups.map((group) => ({ value: group, label: group })),
        {
          value: NEW,
          label: t('workflow.labels.newGroup'),
          icon: <Plus strokeWidth={1.75} />,
        },
      ]}
      aria-label={t('workflow.labels.group')}
      searchPlaceholder={t('workflow.labels.searchGroups')}
      emptyText={t('workflow.labels.noGroups')}
      className={className}
    />
  );
}
