import { Plus, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { BrandIcon, brandLabel } from '@/design-system/brands';
import {
  Button,
  ComingSoon,
  Skeleton,
  Menu,
  MenuCheckboxItem,
  MenuLabel,
  MenuSeparator,
} from '@/design-system/primitives';
import { useIntegrationViews } from '@/services/integrations';

export interface SkillToolsFieldProps {
  value: string[];
  onChange: (value: string[]) => void;
}

/** Apps the skill needs, as small logo chips; "Add tool" lists connected apps first. */
export function SkillToolsField({ value, onChange }: SkillToolsFieldProps) {
  const { t } = useTranslation('agents');
  const integrations = useIntegrationViews();
  const all = integrations.data ?? [];
  const connected = all.filter((item) => item.status !== 'available');
  const others = all.filter((item) => item.status === 'available');
  const nameOf = (id: string) => all.find((item) => item.id === id)?.name ?? brandLabel(id);
  const toggle = (id: string, on: boolean) =>
    onChange(
      on ? [...value.filter((item) => item !== id), id] : value.filter((item) => item !== id),
    );

  const item = (integration: (typeof all)[number]) => (
    <MenuCheckboxItem
      key={integration.id}
      checked={value.includes(integration.id)}
      onCheckedChange={(on) => toggle(integration.id, on)}
    >
      <span className="flex items-center gap-2">
        <BrandIcon brand={integration.brand} size={14} label={null} className="text-fg-muted" />
        {integration.name}
      </span>
    </MenuCheckboxItem>
  );

  return (
    <div role="group" aria-labelledby="skill-tools-label" className="flex flex-col gap-1.5">
      <div className="flex items-baseline justify-between gap-2">
        <span id="skill-tools-label" className="text-sm font-medium text-fg-secondary">
          {t('skills.editor.tools')}
        </span>
        <span className="text-xs text-fg-muted">{t('skills.editor.optional')}</span>
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        {value.map((id) => (
          <span
            key={id}
            className="inline-flex h-control-sm items-center gap-1.5 rounded-md bg-hover pr-0.5 pl-2 text-sm text-fg"
          >
            <BrandIcon brand={id} size={14} label={null} className="text-fg-muted" />
            {nameOf(id)}
            <button
              type="button"
              aria-label={t('skills.editor.removeTool', { name: nameOf(id) })}
              onClick={() => toggle(id, false)}
              className="flex size-6 items-center justify-center rounded-sm text-fg-muted outline-none hover:bg-active hover:text-fg focus-visible:ring-2 focus-visible:ring-ring"
            >
              <X strokeWidth={1.75} className="size-3.5" />
            </button>
          </span>
        ))}
        {integrations.status === 'loading' ? (
          <Skeleton lines={1} />
        ) : integrations.status !== 'ready' || !all.length ? (
          <ComingSoon errorKey={integrations.error?.code} onRetry={integrations.refetch} />
        ) : (
          <Menu
            align="start"
            trigger={
              <Button
                size="sm"
                variant="ghost"
                icon={<Plus strokeWidth={1.75} />}
                className={value.length === 0 ? '-ml-2.5' : undefined}
              >
                {t('skills.editor.addTool')}
              </Button>
            }
          >
            {connected.length > 0 ? <MenuLabel>{t('skills.editor.connected')}</MenuLabel> : null}
            {connected.map(item)}
            {connected.length > 0 && others.length > 0 ? <MenuSeparator /> : null}
            {others.length > 0 ? <MenuLabel>{t('skills.editor.otherApps')}</MenuLabel> : null}
            {others.map(item)}
          </Menu>
        )}
      </div>
      <p className="text-xs text-fg-muted">{t('skills.editor.toolsHint')}</p>
    </div>
  );
}
