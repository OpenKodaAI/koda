/** Names of the palette hues, for swatch labels (`workflow.colors.<name>`). */
const named: { hue: number; name: string }[] = [
  { hue: 25, name: 'red' },
  { hue: 55, name: 'orange' },
  { hue: 85, name: 'yellow' },
  { hue: 155, name: 'green' },
  { hue: 190, name: 'teal' },
  { hue: 245, name: 'blue' },
  { hue: 275, name: 'indigo' },
  { hue: 300, name: 'purple' },
  { hue: 350, name: 'pink' },
];

/** Colour name of a hue: the closest named hue around the colour wheel; `null` is grey. */
export function hueName(hue: number | null): string {
  if (hue === null) return 'grey';
  const distance = (a: number, b: number) => {
    const d = Math.abs((((a - b) % 360) + 360) % 360);
    return Math.min(d, 360 - d);
  };
  return named.reduce((best, entry) =>
    distance(entry.hue, hue) < distance(best.hue, hue) ? entry : best,
  ).name;
}
