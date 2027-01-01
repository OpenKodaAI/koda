import { ChevronRight } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Collapsible, Field, Input, Switch, TagInput } from '@/design-system/primitives';
import { cn } from '@/shared/lib/cn';
import { isPackage, type McpDraft } from '../../lib/mcp';
import { LIMITS, limitValid, type Limit } from '../../lib/mcp-limits';

interface Props {
  draft: McpDraft;
  set: (patch: Partial<McpDraft>) => void;
}

function isOrigin(text: string) {
  try {
    const { origin, protocol } = new URL(text);
    return origin === text && (protocol === 'https:' || protocol === 'http:');
  } catch {
    return false;
  }
}

/** The limits of a server and the two permissions that few servers need (L15 §2.1, §5.14). */
export function McpAdvanced({ draft, set }: Props) {
  const { t } = useTranslation('integrations');
  return (
    <Collapsible
      trigger={(open) => (
        <button
          type="button"
          className="flex items-center gap-1.5 self-start rounded-sm text-sm font-medium text-fg-secondary outline-none hover:text-fg focus-visible:outline-2 focus-visible:outline-ring"
        >
          <ChevronRight
            strokeWidth={1.75}
            aria-hidden
            className={cn(
              'size-4 transition-transform duration-(--duration-base)',
              open && 'rotate-90',
            )}
          />
          {t('mcpAdvanced.title')}
        </button>
      )}
    >
      <div className="flex flex-col gap-3 pt-3">
        {(Object.keys(LIMITS) as Limit[]).map((limit) => {
          const { min, max } = LIMITS[limit];
          return (
            <Field
              key={limit}
              label={t(`mcpAdvanced.${limit}`)}
              hint={t(`mcpAdvanced.${limit}Hint`)}
              error={
                limitValid(limit, draft[limit])
                  ? undefined
                  : t(limit === 'idleMinutes' ? 'mcpAdvanced.rangeOrZero' : 'mcpAdvanced.range', {
                      min,
                      max,
                    })
              }
            >
              <Input
                type="number"
                min={limit === 'idleMinutes' ? 0 : min}
                max={max}
                value={draft[limit]}
                onChange={(event) => set({ [limit]: event.target.value })}
              />
            </Field>
          );
        })}
        {draft.transport === 'stdio' && isPackage(draft.kind) ? (
          <div className="flex flex-col gap-1">
            <Switch
              checked={draft.runInstallScripts}
              label={t('mcpAdvanced.scripts')}
              onCheckedChange={(runInstallScripts) => set({ runInstallScripts })}
            />
            <p className="text-xs text-fg-muted">{t('mcpAdvanced.scriptsHint')}</p>
          </div>
        ) : null}
        <div className="flex flex-col gap-1">
          <Switch
            checked={draft.autoAcceptToolChanges}
            label={t('mcpAdvanced.changes')}
            onCheckedChange={(autoAcceptToolChanges) => set({ autoAcceptToolChanges })}
          />
          <p className="text-xs text-fg-muted">{t('mcpAdvanced.changesHint')}</p>
        </div>
        <Field label={t('mcpManage.appOrigins')} hint={t('mcpAdvanced.originsHint')}>
          <TagInput
            value={draft.appOrigins}
            onValueChange={(appOrigins) => set({ appOrigins })}
            max={128}
            placeholder="https://app.example.com"
            validate={isOrigin}
            removeLabel={(name) => t('mcpPlace.removeEntry', { name })}
          />
        </Field>
      </div>
    </Collapsible>
  );
}
