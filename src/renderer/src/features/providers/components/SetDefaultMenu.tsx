import { BadgeCheck, ChevronDown } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { ID } from '@/domain';
import { Button, Menu, MenuCheckboxItem, MenuLabel, toast } from '@/design-system/primitives';
import { setDefault } from '../lib/actions';
import { useOneShotProviders } from '../runtimes/roles';
import { useProvidersData } from '../lib/data';
import type { DefaultRole } from '../store';

export interface SetDefaultMenuProps {
  modelId: ID;
  disabled?: boolean;
}

const roles: DefaultRole[] = ['chat', 'coding', 'fast', 'title'];

/** "Set as default for…" with a checkmark on the roles this model already fills. */
export function SetDefaultMenu({ modelId, disabled }: SetDefaultMenuProps) {
  const { t } = useTranslation('providers');
  const { defaults, providers } = useProvidersData();
  const { choices, local } = useOneShotProviders(providers);
  const once = local && choices.some((p) => p.models.some((m) => m.id === modelId));

  return (
    <Menu
      align="end"
      side="top"
      trigger={
        <Button
          variant="secondary"
          disabled={disabled}
          icon={<BadgeCheck strokeWidth={1.75} />}
          iconRight={<ChevronDown strokeWidth={1.75} />}
        >
          {t('drawer.setDefault')}
        </Button>
      }
    >
      <MenuLabel>{t('drawer.setDefaultLabel')}</MenuLabel>
      {roles.map((role) => (
        <MenuCheckboxItem
          key={role}
          disabled={(role === 'fast' || role === 'title') && !once}
          checked={defaults[role] === modelId}
          onCheckedChange={() => {
            if (defaults[role] === modelId) return;
            void setDefault(role, modelId).then((saved) => {
              if (!saved) return;
              toast({
                tone: 'success',
                title: t('toast.defaultSet', { role: t(`defaults.roles.${role}.title`) }),
              });
            });
          }}
        >
          {t(`defaults.roles.${role}.title`)}
        </MenuCheckboxItem>
      ))}
    </Menu>
  );
}
