const LONGEST = 40;

/** A name for an automation that was given none: the start of its instructions, without variables. */
export function nameFromPrompt(prompt: string): string {
  const [line = ''] = prompt
    .replace(/\{\{[^}]*\}\}/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .split(/[.!?:;\n]/, 1);
  const text = line.trim();
  if (text.length <= LONGEST) return text;
  const cut = text.slice(0, LONGEST);
  return cut.slice(0, Math.max(cut.lastIndexOf(' '), LONGEST / 2)).trim();
}
