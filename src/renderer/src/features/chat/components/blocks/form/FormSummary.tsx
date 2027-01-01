import { CircleCheck, Pencil } from 'lucide-react';
import { useDates } from '@/shared/preferences';
import type { FormField } from '@/domain';
import { Button } from '@/design-system/primitives';
import { BlockCard } from '../BlockCard';
import { useBlocksT } from '../use-blocks-t';
import { displayValue, type FormValues } from './form-values';

export interface FormSummaryProps {
  title: string;
  fields: FormField[];
  values: FormValues;
  /** Absent when the answer is final (sent to the Core): no Edit. */
  onEdit?: () => void;
  compact?: boolean;
}

/** Read-only answers after submitting, with "Edit" to reopen the form. */
export function FormSummary({ title, fields, values, onEdit, compact }: FormSummaryProps) {
  const { t } = useBlocksT();
  const dates = useDates();
  const labels = {
    yes: t('form.yes'),
    no: t('form.no'),
    empty: '—',
    secret: t('form.secretSent'),
    formatDate: (day: string) => dates.in('UTC').date(day),
  };

  return (
    <BlockCard narrow={!compact} className="flex flex-col">
      <div className="flex items-center gap-2 pt-2.5 pr-2 pl-4">
        <CircleCheck strokeWidth={1.75} className="size-4 shrink-0 text-success" aria-hidden />
        <p className="min-w-0 flex-1 truncate text-sm">
          <span className="font-medium text-fg">{title}</span>
          <span className="text-fg-muted"> · {t('form.sent')}</span>
        </p>
        {onEdit ? (
          <Button size="sm" variant="ghost" icon={<Pencil strokeWidth={1.75} />} onClick={onEdit}>
            {t('common:actions.edit')}
          </Button>
        ) : null}
      </div>
      <dl className="grid grid-cols-[minmax(0,auto)_1fr] gap-x-6 gap-y-2 px-4 pt-2 pb-4 text-sm">
        {fields.map((field) => (
          <div key={field.id} className="contents">
            <dt className="text-fg-muted">{field.label}</dt>
            <dd className="min-w-0 break-words text-fg">
              {displayValue(field, values[field.id], labels)}
            </dd>
          </div>
        ))}
      </dl>
    </BlockCard>
  );
}
