import { Ellipsis, Pencil, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import type { AgentTemplate } from '@/domain';
import { Button, IconButton, Menu, MenuItem, MenuSeparator } from '@/design-system/primitives';
import { Mascot } from '@/design-system/mascots';
import { roleLabel } from '@/shared/lib/role-label';
import { savedAgo } from './saved-ago';

export interface TemplateCardProps {
  template: AgentTemplate;
  /** Fixed "now" for the saved-ago label. */
  now: Date;
  onRename: () => void;
  onDelete: () => void;
}

/** A saved template: its character, name and role, one line; "Use" and ⋯. */
export function TemplateCard({ template, now, onRename, onDelete }: TemplateCardProps) {
  const { t, i18n } = useTranslation('agents');
  const ago = savedAgo(template.savedAt, now, i18n.language || 'en');

  return (
    <article className="group -mx-3 flex items-center gap-4 rounded-2xl px-3 py-2.5 transition-colors duration-(--duration-fast) hover:bg-hover">
      <Mascot spec={template.mascot} size={56} animated={false} />
      <div className="flex min-w-0 flex-1 flex-col">
        <h3 className="flex min-w-0 items-baseline gap-2">
          <span className="truncate text-base text-fg">{template.name}</span>
          <span className="truncate text-sm text-fg-muted">{roleLabel(template.role)}</span>
        </h3>
        <p className="truncate text-sm text-fg-muted">
          {template.description ||
            (ago ? t('templates.saved', { when: ago }) : t('templates.savedJustNow'))}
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
