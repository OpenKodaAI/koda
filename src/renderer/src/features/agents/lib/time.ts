/** "in 19 hr" / "em 19 h" for future timestamps; past ones read "2 days ago". */
export function formatFromNow(iso: string, locale: string, now: Date = new Date()): string {
  const minutes = Math.round((new Date(iso).getTime() - now.getTime()) / 60_000);
  const format = new Intl.RelativeTimeFormat(locale, { numeric: 'auto', style: 'short' });
  const abs = Math.abs(minutes);
  if (abs < 60) return format.format(minutes, 'minute');
  if (abs < 24 * 60) return format.format(Math.round(minutes / 60), 'hour');
  return format.format(Math.round(minutes / (24 * 60)), 'day');
}
