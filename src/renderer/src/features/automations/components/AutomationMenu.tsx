import { Copy, Ellipsis, FlaskConical, Pencil, Play, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import {
  ConfirmDialog,
  IconButton,
  Menu,
  MenuItem,
  MenuSeparator,
  toast,
} from '@/design-system/primitives';
import type { CoreAutomation } from '@/services';
import { useAutomationCommands } from '../data/use-automation-commands';
import { isActive } from '../lib/stats';

export interface AutomationMenuProps {
  automation: CoreAutomation;
  /** Leave out "Edit" on the detail page. */
  showEdit?: boolean;
  className?: string;
}

const icon = { strokeWidth: 1.75 } as const;

/** `⋯`: Run now, Test, Edit, Duplicate, Delete (with confirmation). */
export function AutomationMenu({ automation, showEdit = true, className }: AutomationMenuProps) {
  const { t } = useTranslation('automations');
  const navigate = useNavigate();
  const { runNow, test, duplicate, remove } = useAutomationCommands();
  const [confirming, setConfirming] = useState(false);
  const running = automation.runs.some(isActive);

  const copy = async () => {
    const created = await duplicate(automation);
    if (!created) return;
    toast({
      title: t('toast.duplicated', { name: created.name }),
      tone: 'success',
      action: {
        label: t('common:actions.open'),
        onClick: () => navigate(`/automations/${created.id}`),
      },
    });
  };

  return (
    <>
      <Menu
        align="end"
        trigger={
          <IconButton
            label={t('row.menu', { name: automation.name })}
            size="sm"
            className={className}
          >
            <Ellipsis {...icon} />
          </IconButton>
        }
      >
        <MenuItem
          icon={<Play {...icon} />}
          onSelect={() => void runNow(automation)}
          disabled={running}
        >
          {t('menu.runNow')}
        </MenuItem>
        <MenuItem
          icon={<FlaskConical {...icon} />}
          onSelect={() => void test(automation)}
          disabled={running}
        >
          {t('menu.test')}
        </MenuItem>
        {showEdit ? (
          <MenuItem
            icon={<Pencil {...icon} />}
            onSelect={() => navigate(`/automations/${automation.id}`)}
          >
            {t('menu.edit')}
          </MenuItem>
        ) : null}
        <MenuItem icon={<Copy {...icon} />} onSelect={() => void copy()}>
          {t('menu.duplicate')}
        </MenuItem>
        <MenuSeparator />
        <MenuItem tone="danger" icon={<Trash2 {...icon} />} onSelect={() => setConfirming(true)}>
          {t('menu.delete')}
        </MenuItem>
      </Menu>
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={t('confirmDelete.title', { name: automation.name })}
        description={t('confirmDelete.description')}
        confirmLabel={t('confirmDelete.confirm')}
        cancelLabel={t('common:actions.cancel')}
        tone="danger"
        onConfirm={() =>
          remove(automation).then((gone) => {
            if (gone) navigate('/automations');
          })
        }
      />
    </>
  );
}
