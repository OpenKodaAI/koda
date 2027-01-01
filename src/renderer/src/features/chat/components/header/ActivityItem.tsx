import { Activity } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { MenuRadioGroup, MenuRadioItem, MenuSub } from '@/design-system/primitives';
import { activityDetails, usePreferences, type ActivityDetail } from '@/shared/preferences';

/** How much of what the agents do the chat shows, in the menu of a conversation: it is for all of them. */
export function ActivityItem() {
  const { t } = useTranslation('chat');
  const detail = usePreferences((state) => state.activityDetail);
  const set = usePreferences((state) => state.set);
  return (
    <MenuSub label={t('activity.label')} icon={<Activity strokeWidth={1.75} />}>
      <MenuRadioGroup
        value={detail}
        onValueChange={(value) => set({ activityDetail: value as ActivityDetail })}
      >
        {activityDetails.map((value) => (
          <MenuRadioItem key={value} value={value} description={t(`activity.${value}Hint`)}>
            {t(`activity.${value}`)}
          </MenuRadioItem>
        ))}
      </MenuRadioGroup>
    </MenuSub>
  );
}
