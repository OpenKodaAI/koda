import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Checkbox } from '@/design-system/primitives';
import { useCommand, useQuery, type OutputOf } from '@/services';
import { translateMessage } from '@/shared/i18n/translate-message';

type Classes = OutputOf<'tools.get'>['effectiveClasses'];

const ALL: Classes = [
  'read',
  'write',
  'execute',
  'network',
  'send',
  'spend',
  'delete',
  'publish',
  'computer',
];

/**
 * What Koda takes this tool to do, which decides when an agent asks first (L08 §5.2, §5.3). The
 * person can correct it: anything can be added, and what the server says itself always stays.
 */
export function McpToolClasses({ name, known }: { name: string; known: Classes }) {
  const { t } = useTranslation('integrations');
  const tool = useQuery('tools.get', { name });
  const change = useCommand('tools.setOverride');
  const [picked, setPicked] = useState<Classes>();
  const [kept, setKept] = useState<Classes>([]);
  const current = tool.data?.effectiveClasses ?? known;
  const words = (classes: Classes) =>
    classes.map((value) => t('mcpManage.risk-' + value)).join(', ');

  async function save(classes: Classes | null) {
    const done = await change.run({ name, classes });
    if (!done) return;
    setKept(classes ? done.effectiveClasses.filter((one) => !classes.includes(one)) : []);
    await tool.refetch();
    setPicked(undefined);
  }

  return (
    <div className="flex flex-col gap-2 text-xs text-fg-muted">
      <div className="flex flex-wrap items-center gap-2">
        <span>{words(current)}</span>
        {tool.data && !picked && (
          <Button size="sm" variant="ghost" onClick={() => setPicked(current)}>
            {t('mcpManage.classes.change')}
          </Button>
        )}
      </div>
      {kept.length > 0 && !picked && (
        <p role="status">{t('mcpManage.classes.kept', { classes: words(kept) })}</p>
      )}
      {picked && (
        <fieldset className="flex flex-col gap-3 rounded-md border border-line p-3">
          <legend className="px-1 font-medium text-fg">{t('mcpManage.classes.title')}</legend>
          <p>{t('mcpManage.classes.hint')}</p>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            {ALL.map((value) => (
              <Checkbox
                key={value}
                label={t('mcpManage.risk-' + value)}
                checked={picked.includes(value)}
                onCheckedChange={(on) =>
                  setPicked(
                    ALL.filter((one) => (one === value ? on === true : picked.includes(one))),
                  )
                }
              />
            ))}
          </div>
          {change.error && (
            <p role="alert" className="text-danger">
              {translateMessage(change.error.messageRef)}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="primary"
              loading={change.state === 'pending'}
              onClick={() => void save(picked)}
            >
              {t('common:actions.save')}
            </Button>
            <Button size="sm" disabled={change.state === 'pending'} onClick={() => void save(null)}>
              {t('mcpManage.classes.reset')}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setPicked(undefined)}>
              {t('common:actions.cancel')}
            </Button>
          </div>
        </fieldset>
      )}
    </div>
  );
}
