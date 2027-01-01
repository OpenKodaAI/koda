type Clean = (text: string) => string;

/** Each string of `value`, and each name in it, cleaned. */
function strings(value: unknown, clean: Clean): unknown {
  if (typeof value === 'string') return clean(value);
  if (typeof value !== 'object' || value === null) return value;
  if (Array.isArray(value)) return value.map((item) => strings(item, clean));
  return Object.fromEntries(
    Object.entries(value).map(([name, item]) => [clean(name), strings(item, clean)]),
  );
}

/**
 * JSON without what `clean` knows (L29 §5.9.1). In the text of JSON a quote, a backslash and a line
 * break have another form, so the values are cleaned before they are written. The text is read once
 * more after it: `"authorization":"…"` is a secret by its name, and a number can be one.
 */
export function cleanJson(value: unknown, clean: Clean, indent?: number): string {
  return clean(JSON.stringify(strings(value, clean), null, indent) ?? '');
}

/** A line of a log. One that is no JSON, or too deep to walk, is cleaned as the text it is. */
export function cleanLine(line: string, clean: Clean): string {
  try {
    return cleanJson(JSON.parse(line), clean);
  } catch {
    return clean(line);
  }
}
