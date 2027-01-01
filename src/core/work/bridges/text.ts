/** Splits a reply at the vendor's limit (L18 §5.14 rule 8). */

const FENCE = /^```/;

/** The best place to cut: a paragraph, a line, a sentence, a word, and else between characters. */
function cutAt(text: string, limit: number): number {
  const window = text.slice(0, limit + 1);
  for (const mark of ['\n\n', '\n', '. ', ' ']) {
    const at = window.lastIndexOf(mark);
    // A cut near the start would make many tiny messages.
    if (at >= limit / 2) return at + (mark === '. ' ? 1 : 0);
  }
  const code = text.charCodeAt(limit - 1);
  return code >= 0xd800 && code <= 0xdbff ? limit - 1 : limit;
}

/** The language line of a code block that is still open at the end of the part. */
function openFence(part: string): string | null {
  let open: string | null = null;
  for (const line of part.split('\n')) if (FENCE.test(line)) open = open === null ? line : null;
  return open;
}

/** Every part is within the limit, and a code block that is cut is closed and opened again. */
export function splitText(text: string, limit: number): string[] {
  const parts: string[] = [];
  let rest = text.trim();
  while (rest.length > limit) {
    const at = cutAt(rest, limit - 4);
    let part = rest.slice(0, at).trimEnd();
    rest = rest.slice(at).replace(/^\s*\n|^ +/, '');
    const fence = openFence(part);
    if (fence !== null) {
      part += '\n```';
      if (fence.length < limit / 4) rest = `${fence}\n${rest}`;
      else rest = '```\n' + rest;
    }
    parts.push(part);
  }
  if (rest) parts.push(rest);
  return parts;
}

/** WhatsApp has marks of its own for bold and strike, and no links with a text. */
export function whatsappText(markdown: string): string {
  return outsideCode(markdown, (text) =>
    links(text)
      .replace(/^#{1,6}\s+(.+?)\s*#*$/gm, '*$1*')
      .replace(/\*\*(?=\S)(.+?)(?<=\S)\*\*/g, '*$1*')
      .replace(/~~(?=\S)(.+?)(?<=\S)~~/g, '~$1~'),
  );
}

/**
 * Telegram refuses a message whose marks overlap or do not close, so only marks without another one
 * inside are turned into tags. Text is escaped first.
 */
export function telegramHtml(markdown: string): string {
  const escape = (text: string) =>
    text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return outsideCode(
    markdown,
    (text) =>
      escape(links(text))
        .replace(/^#{1,6}\s+([^*~\n]+?)\s*#*$/gm, '<b>$1</b>')
        .replace(/\*\*(?=\S)([^*~\n]+?)(?<=\S)\*\*/g, '<b>$1</b>')
        .replace(/~~(?=\S)([^*~\n]+?)(?<=\S)~~/g, '<s>$1</s>'),
    (code) =>
      code.startsWith('```')
        ? `<pre>${escape(code.replace(/^```[^\n]*\n?|\n?```$/g, ''))}</pre>`
        : `<code>${escape(code.slice(1, -1))}</code>`,
  );
}

/** The words without marks, for a message whose marks the vendor refused. */
export const plainText = (markdown: string): string =>
  outsideCode(markdown, (text) =>
    links(text)
      .replace(/^#{1,6}\s+(.+?)\s*#*$/gm, '$1')
      .replace(/\*\*|~~/g, ''),
  );

const links = (text: string) =>
  text.replace(/!?\[([^\]\n]*)\]\((https?:\/\/[^\s)]+)\)/g, (_all, label: string, url: string) =>
    label && label !== url ? `${label} (${url})` : url,
  );

function outsideCode(
  markdown: string,
  change: (text: string) => string,
  code = (text: string) => text,
): string {
  return markdown
    .split(/(```[\s\S]*?(?:```|$)|`[^`\n]+`)/)
    .map((piece, index) => (index % 2 === 1 ? code(piece) : change(piece)))
    .join('');
}
