import { Ellipsis, Pencil, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import type { AgentTemplate } from '@/domain';
import { Button, IconButton, Menu, MenuItem, MenuSeparator } from '@/design-system/primitives';
import { Mascot, mascotPalette } from '@/design-system/mascots';
import { roleLabel } from '@/shared/lib/role-label';
import { AgentEffortPill } from '../common/AgentEffortPill';
import { AgentModelIcon } from '../common/AgentModelIcon';
import { savedAgo } from './saved-ago';

export interface TemplateCardProps {
  template: AgentTemplate;
  /** Display name of the saved model, when the template saved one. */
  modelName?: string;
  /** Fixed "now" for the saved-ago label. */
  now: Date;
  onRename: () => void;
  onDelete: () => void;
}

/** A saved template: mascot, name + role, one line, when it was saved; "Use" and ⋯. */
export function TemplateCard({ template, modelName, now, onRename, onDelete }: TemplateCardProps) {
  const { t, i18n } = useTranslation('agents');
  const palette = mascotPalette(template.mascot.hue);
  const ago = savedAgo(template.savedAt, now, i18n.language || 'en');

  return (
    <article className="flex h-full items-center gap-4 rounded-xl border border-line bg-surface p-4 transition-colors duration-(--duration-fast) ease-out hover:border-line-strong">
      <span
        aria-hidden
        className="flex size-16 shrink-0 items-center justify-center rounded-2xl"
        style={{
          background: `radial-gradient(circle at 50% 50%, ${palette.soft}, transparent 72%)`,
        }}
      >
        <Mascot spec={template.mascot} size={56} animated={false} />
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <h3 className="flex min-w-0 items-baseline gap-2">
          <span className="truncate text-base font-medium text-fg">{template.name}</span>
          <span className="truncate text-sm text-fg-muted">{roleLabel(template.role)}</span>
        </h3>
        <p className="truncate text-sm text-fg-secondary">{template.description}</p>
        <p className="flex min-w-0 items-center gap-1.5 pt-0.5 text-xs text-fg-muted">
          <span className="truncate">
            {ago ? t('templates.saved', { when: ago }) : t('templates.savedJustNow')}
          </span>
          {template.modelId && template.providerId ? (
            <>
              <span aria-hidden className="text-fg-faint">
                ·
              </span>
              <AgentModelIcon modelId={template.modelId} providerId={template.providerId} />
              <span className="min-w-8 truncate">{modelName ?? template.modelId}</span>
              {template.effort ? <AgentEffortPill effort={template.effort} /> : null}
            </>
          ) : null}
        </p>
      </div>
      <div className="flex shrink-0 items-center gap-1">
        <Button asChild size="sm" variant="secondary">
          <Link
            to={`/agents/new?template=${encodeURIComponent(template.id)}`}
            aria-label={t('templates.useNamed', { name: template.name })}
          >
            {t('templates.use')}
          </Link>
        </Button>
        <Menu
          align="end"
          trigger={
            <IconButton label={t('templates.moreFor', { name: template.name })} size="sm">
              <Ellipsis strokeWidth={1.75} />
            </IconButton>
          }
        >
          <MenuItem icon={<Pencil strokeWidth={1.75} />} onSelect={onRename}>
            {t('common:actions.rename')}
          </MenuItem>
          <MenuSeparator />
          <MenuItem tone="danger" icon={<Trash2 strokeWidth={1.75} />} onSelect={onDelete}>
            {t('common:actions.delete')}
          </MenuItem>
        </Menu>
      </div>
    </article>
  );
}
