const LABELS: [RegExp, string][] = [
  [/^\/agents\/[^/?#]+\?dialog=audience$/, 'review'],
  [/^\/settings\/safety\?show=integrity$/, 'review'],
  [/^\/agents\/skills(\?|$)/, 'skill'],
  [/^\/agents\//, 'agent'],
  [/^\/chat\//, 'conversation'],
  [/^\/tasks\//, 'task'],
  [/^\/code\/[^/]+\/pulls\//, 'pullRequest'],
  [/^\/code\/[^/]+\/pipelines\//, 'pipeline'],
  [/^\/automations(\/|\?|$)/, 'automation'],
  [/^\/integrations(\/|\?|$)/, 'integrations'],
  [/^\/providers(\/|\?|$)/, 'providers'],
  [/^\/settings(\/|\?|$)/, 'settings'],
  [/^\/reports(\/|\?|$)/, 'reports'],
];

/** i18n key (inbox namespace) for the "Open …" button of an item, from where it links. */
export function openLabelKey(href: string): string {
  return `open.${LABELS.find(([route]) => route.test(href))?.[1] ?? 'item'}`;
}
