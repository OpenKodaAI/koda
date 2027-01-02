import { useTranslation } from 'react-i18next';
import type { Density } from '@/domain';
import { SegmentedControl, Slider } from '@/design-system/primitives';
import {
  activityDetails,
  fontSizeRange,
  usePreferences,
  type ActivityDetail,
  type ChatWidth,
} from '@/shared/preferences';
import { ThemeCards } from '../appearance/ThemeCards';
import { SettingGroup } from '../components/SettingGroup';
import { SettingRow } from '../components/SettingRow';
import { SettingSwitch } from '../components/SettingSwitch';
import { useSave } from '../lib/use-save';

export function AppearanceSection() {
  const { t } = useTranslation('settings');
  const save = useSave();
  const prefs = usePreferences();
  const { fontSize, chatWidth } = prefs;

  return (
    <>
      <SettingGroup id="theme">
        <SettingRow bare id="theme" below={<ThemeCards />} />
        <SettingRow id="translucentFrame">
          <SettingSwitch
            rowId="translucentFrame"
            checked={prefs.translucentFrame}
            onCheckedChange={(translucentFrame) =>
              save.preferences('translucentFrame', { translucentFrame })
            }
          />
        </SettingRow>
      </SettingGroup>

      <SettingGroup id="layout">
        <SettingRow id="activityDetail">
          <SegmentedControl<ActivityDetail>
            value={prefs.activityDetail}
            onValueChange={(activityDetail) =>
              save.preferences('activityDetail', { activityDetail })
            }
            options={activityDetails.map((value) => ({
              value,
              label: t(`options.activityDetail.${value}`),
            }))}
            aria-label={t('rows.activityDetail.label')}
          />
        </SettingRow>
        <SettingRow id="density">
          <SegmentedControl<Density>
            value={prefs.density}
            onValueChange={(density) => save.preferences('density', { density })}
            options={(['comfortable', 'compact'] as const).map((value) => ({
              value,
              label: t(`options.density.${value}`),
            }))}
            aria-label={t('rows.density.label')}
          />
        </SettingRow>
        <SettingRow id="fontSize">
          <div className="flex w-52 items-center gap-3">
            <span className="text-2xs text-fg-muted">A</span>
            <Slider
              min={fontSizeRange.min}
              max={fontSizeRange.max}
              step={1}
              value={fontSize}
              onValueChange={(value) => save.preferences('fontSize', { fontSize: value })}
              aria-label={t('rows.fontSize.label')}
              getValueText={(value) => t('options.px', { value })}
              className="flex-1"
            />
            <span className="text-base text-fg-muted">A</span>
            <span className="w-9 text-right text-xs text-fg-secondary tabular">
              {t('options.px', { value: fontSize })}
            </span>
          </div>
        </SettingRow>
        <SettingRow id="chatWidth">
          <SegmentedControl<ChatWidth>
            value={chatWidth}
            onValueChange={(value) => save.preferences('chatWidth', { chatWidth: value })}
            options={(['narrow', 'comfortable', 'wide'] as const).map((value) => ({
              value,
              label: t(`options.chatWidth.${value}`),
            }))}
            aria-label={t('rows.chatWidth.label')}
          />
        </SettingRow>
        <SettingRow id="usageDisplay">
          <SegmentedControl<'used' | 'remaining'>
            value={prefs.usageDisplay}
            onValueChange={(usageDisplay) => save.preferences('usageDisplay', { usageDisplay })}
            options={(['used', 'remaining'] as const).map((value) => ({
              value,
              label: t(`options.usage.${value}`),
            }))}
            aria-label={t('rows.usageDisplay.label')}
          />
        </SettingRow>
      </SettingGroup>

      <SettingGroup id="motion">
        <SettingRow id="animateMascots">
          <SettingSwitch
            rowId="animateMascots"
            checked={prefs.animateMascots}
            onCheckedChange={(animateMascots) =>
              save.preferences('animateMascots', { animateMascots })
            }
          />
        </SettingRow>
        <SettingRow id="reduceMotion">
          <SettingSwitch
            rowId="reduceMotion"
            checked={prefs.reduceMotion}
            onCheckedChange={(reduceMotion) => save.preferences('reduceMotion', { reduceMotion })}
          />
        </SettingRow>
      </SettingGroup>
    </>
  );
}
