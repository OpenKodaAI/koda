import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { Combobox } from '@/design-system/primitives';
import { usePagedQuery } from '@/services';

/** A shell command is narrowed by its own kind of rule, and a block only draws (L09 §5.7.1). */
const NOT_BY_NAME = new Set(['shell', 'render_block']);

export interface ToolSelectProps {
  value: string;
  onChange: (name: string) => void;
}

/** The tools of this Koda by the name that a rule stores. */
export function ToolSelect({ value, onChange }: ToolSelectProps) {
  const { t } = useTranslation('settings');
  const { items, hasMore, refetching, fetchNext } = usePagedQuery('tools.list', { limit: 100 });
  useEffect(() => {
    if (hasMore && !refetching) void fetchNext();
  }, [hasMore, refetching, items.length, fetchNext]);
  const names = items.map((tool) => tool.name).filter((name) => !NOT_BY_NAME.has(name));
  if (value && !names.includes(value)) names.unshift(value);
  return (
    <Combobox
      {...(value ? { value } : {})}
      onValueChange={onChange}
      options={names.map((name) => ({ value: name, label: name }))}
      placeholder={t('safety.rule.toolPlaceholder')}
      searchPlaceholder={t('safety.rule.toolSearch')}
      emptyText={t('safety.rule.toolNone')}
    />
  );
}
