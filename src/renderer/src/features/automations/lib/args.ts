/**
 * The command of "Check before running" as a person types it, split into a program and its
 * arguments. Nothing runs it through a shell (L18 §5.9): quotes only keep a space inside a part.
 */
export function splitArgs(text: string): string[] {
  const parts: string[] = [];
  let part = '';
  let open = false;
  let quote = '';
  for (const char of text.trim()) {
    if (quote) {
      if (char === quote) quote = '';
      else part += char;
    } else if (char === '"' || char === "'") {
      quote = char;
      open = true;
    } else if (/\s/.test(char)) {
      if (part || open) parts.push(part);
      part = '';
      open = false;
    } else part += char;
  }
  if (part || open) parts.push(part);
  return parts;
}

/** The inverse, for the field: a part with a space or a quote is quoted. */
export function joinArgs(argv: readonly string[]): string {
  return argv
    .map((arg) => (/^[^\s"']+$/.test(arg) ? arg : arg.includes('"') ? `'${arg}'` : `"${arg}"`))
    .join(' ');
}
