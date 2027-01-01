import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { useShallow } from 'zustand/react/shallow';
import { i18n } from '@/shared/i18n';
import { createDates, type Dates } from '@/shared/lib/dates';
import { usePreferences, type AppPreferences } from './preferences-store';

const choices = ({ dateFormat, timeFormat, timezone }: AppPreferences) => ({
  dateFormat,
  timeFormat,
  timezone,
});

/** The dates and times of the screens as the person set them (L26 §5.5). */
export function useDates(): Dates {
  const translation = useTranslation();
  const { dateFormat, timeFormat, timezone } = usePreferences(useShallow(choices));
  const locale = translation.i18n?.language || 'en';
  return useMemo(
    () => createDates({ locale, dateFormat, timeFormat, timezone }),
    [locale, dateFormat, timeFormat, timezone],
  );
}

/** The same for a command, which has no component around it. */
export const currentDates = (): Dates =>
  createDates({ locale: i18n.language || 'en', ...choices(usePreferences.getState()) });
