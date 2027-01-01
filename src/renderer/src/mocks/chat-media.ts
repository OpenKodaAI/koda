/**
 * Placeholder imagery for chat mocks: Open Graph images, video posters, card covers and favicons,
 * drawn as inline SVG data URIs (the CSP allows `data:` images; nothing is loaded from the network).
 * Colours are OKLCH so they sit well in both themes.
 */

function svg(body: string, width: number, height: number): string {
  const doc = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${body}</svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(doc)}`;
}

/** A two-stop palette by hue angle: deep at one corner, lighter at the other. */
function palette(hue: number) {
  return {
    deep: `oklch(0.32 0.09 ${hue})`,
    mid: `oklch(0.55 0.14 ${hue})`,
    light: `oklch(0.82 0.09 ${hue})`,
    glow: `oklch(0.92 0.05 ${(hue + 40) % 360})`,
  };
}

const font = `font-family="Inter, system-ui, sans-serif"`;

function escape(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

type Pattern = 'orbs' | 'bars' | 'waves' | 'grid' | 'stack';

function decoration(pattern: Pattern, w: number, h: number, hue: number): string {
  const p = palette(hue);
  switch (pattern) {
    case 'orbs':
      return `<circle cx="${w * 0.78}" cy="${h * 0.3}" r="${h * 0.32}" fill="${p.light}" opacity="0.55"/><circle cx="${w * 0.64}" cy="${h * 0.62}" r="${h * 0.2}" fill="${p.glow}" opacity="0.35"/>`;
    case 'bars':
      return Array.from({ length: 7 }, (_, i) => {
        const bh = h * (0.18 + ((i * 37) % 50) / 100);
        return `<rect x="${w * 0.52 + i * w * 0.062}" y="${h * 0.82 - bh}" width="${w * 0.042}" height="${bh}" rx="${w * 0.01}" fill="${i === 6 ? p.glow : p.light}" opacity="${0.45 + i * 0.07}"/>`;
      }).join('');
    case 'waves':
      return [0, 1, 2]
        .map(
          (i) =>
            `<path d="M0 ${h * (0.62 + i * 0.1)} C ${w * 0.25} ${h * (0.5 + i * 0.1)}, ${w * 0.5} ${h * (0.78 + i * 0.08)}, ${w} ${h * (0.58 + i * 0.1)} L ${w} ${h} L 0 ${h} Z" fill="${i === 0 ? p.light : p.mid}" opacity="${0.35 + i * 0.15}"/>`,
        )
        .join('');
    case 'grid':
      return Array.from({ length: 12 }, (_, i) => {
        const col = i % 4;
        const row = Math.floor(i / 4);
        return `<rect x="${w * 0.5 + col * w * 0.11}" y="${h * 0.16 + row * h * 0.22}" width="${w * 0.09}" height="${h * 0.17}" rx="${w * 0.012}" fill="${(i * 5) % 3 === 0 ? p.glow : p.light}" opacity="${0.3 + ((i * 7) % 5) / 10}"/>`;
      }).join('');
    case 'stack':
      return [0, 1, 2]
        .map(
          (i) =>
            `<rect x="${w * (0.56 + i * 0.05)}" y="${h * (0.2 + i * 0.12)}" width="${w * 0.32}" height="${h * 0.46}" rx="${w * 0.02}" fill="${i === 2 ? 'white' : p.light}" opacity="${0.4 + i * 0.25}"/>`,
        )
        .join('');
  }
}

export interface ArtOptions {
  hue: number;
  pattern: Pattern;
  /** Big text on the image. */
  title?: string;
  /** Small text above the title. */
  kicker?: string;
}

function art(w: number, h: number, { hue, pattern, title, kicker }: ArtOptions): string {
  const p = palette(hue);
  const titleSize = Math.round(h * 0.085);
  const lines = title ? wrap(title, Math.round(w / (titleSize * 0.62) / 2)) : [];
  const text = [
    kicker
      ? `<text x="${w * 0.06}" y="${h * 0.2}" ${font} font-size="${Math.round(h * 0.04)}" font-weight="600" fill="white" opacity="0.75" letter-spacing="1">${escape(kicker.toUpperCase())}</text>`
      : '',
    ...lines.map(
      (line, i) =>
        `<text x="${w * 0.06}" y="${h * 0.34 + i * titleSize * 1.2}" ${font} font-size="${titleSize}" font-weight="700" fill="white">${escape(line)}</text>`,
    ),
  ].join('');
  return svg(
    `<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${p.deep}"/><stop offset="1" stop-color="${p.mid}"/></linearGradient></defs><rect width="${w}" height="${h}" fill="url(#g)"/>${decoration(pattern, w, h, hue)}${text}`,
    w,
    h,
  );
}

function wrap(text: string, max: number): string[] {
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(' ')) {
    if (line && (line + ' ' + word).length > max) {
      lines.push(line);
      line = word;
    } else {
      line = line ? `${line} ${word}` : word;
    }
  }
  if (line) lines.push(line);
  return lines.slice(0, 3);
}

/** 1200×630, the Open Graph image size. */
export const ogImage = (options: ArtOptions) => art(1200, 630, options);

/** 1280×720 video poster. */
export const videoPoster = (options: ArtOptions) => art(1280, 720, options);

/** 640×400 card cover. */
export const cardCover = (options: ArtOptions) => art(640, 400, options);

/** A 32px rounded favicon with a letter. */
export function favicon(letter: string, hue: number): string {
  const p = palette(hue);
  return svg(
    `<rect width="32" height="32" rx="8" fill="${p.mid}"/><text x="16" y="22" text-anchor="middle" ${font} font-size="17" font-weight="700" fill="white">${escape(letter)}</text>`,
    32,
    32,
  );
}

export interface ScreenshotOptions {
  hue: number;
  /** `phone` 390×844, `desktop` 1440×900. */
  device: 'phone' | 'desktop';
  /** What the page shows: pricing cards or an email. */
  content: 'pricing' | 'email';
}

/** A pasted screenshot of a page (pricing cards or an email), as an SVG data URI. */
export function screenshot({ hue, device, content }: ScreenshotOptions): string {
  const phone = device === 'phone';
  const w = phone ? 390 : 1440;
  const h = phone ? 844 : 900;
  const p = palette(hue);
  const ink = 'oklch(0.25 0.02 260)';
  const muted = 'oklch(0.62 0.02 260)';
  const line = 'oklch(0.92 0.01 260)';
  const pad = phone ? 20 : 120;
  const bar = `<rect width="${w}" height="${phone ? 56 : 64}" fill="white"/><rect x="${pad}" y="${phone ? 20 : 24}" width="${phone ? 64 : 88}" height="16" rx="8" fill="${p.mid}"/><rect y="${phone ? 56 : 64}" width="${w}" height="1" fill="${line}"/>`;
  let body = '';
  if (content === 'pricing') {
    const cols = phone ? 1 : 3;
    const gap = phone ? 16 : 32;
    const cardW = (w - pad * 2 - gap * (cols - 1)) / cols;
    const cardH = phone ? 196 : 420;
    const top = phone ? 170 : 260;
    body += `<rect x="${phone ? pad : w / 2 - 260}" y="${phone ? 88 : 120}" width="${phone ? 260 : 520}" height="${phone ? 26 : 40}" rx="8" fill="${ink}"/><rect x="${phone ? pad : w / 2 - 180}" y="${phone ? 126 : 180}" width="${phone ? 200 : 360}" height="12" rx="6" fill="${muted}"/>`;
    const count = phone ? 3 : 3;
    for (let i = 0; i < count; i++) {
      const x = phone ? pad : pad + i * (cardW + gap);
      const y = phone ? top + i * (cardH + gap) : top;
      const featured = i === 1;
      body += `<rect x="${x}" y="${y}" width="${cardW}" height="${cardH}" rx="16" fill="white" stroke="${featured ? p.mid : line}" stroke-width="${featured ? 3 : 1.5}"/><rect x="${x + 24}" y="${y + 28}" width="${cardW * 0.35}" height="14" rx="7" fill="${muted}"/><rect x="${x + 24}" y="${y + 60}" width="${cardW * 0.4}" height="${phone ? 30 : 44}" rx="8" fill="${ink}"/>${[
        0, 1, 2,
      ]
        .map(
          (r) =>
            `<rect x="${x + 24}" y="${y + (phone ? 108 : 140) + r * 26}" width="${cardW * (0.7 - r * 0.12)}" height="10" rx="5" fill="${line}"/>`,
        )
        .join(
          '',
        )}<rect x="${x + 24}" y="${y + cardH - (phone ? 52 : 72)}" width="${cardW - 48}" height="${phone ? 34 : 44}" rx="10" fill="${featured ? p.mid : 'oklch(0.96 0.005 260)'}"/>`;
    }
  } else {
    const x = phone ? pad : w / 2 - 320;
    const cw = phone ? w - pad * 2 : 640;
    body += `<rect x="${x}" y="${phone ? 84 : 110}" width="${cw}" height="${phone ? 180 : 300}" rx="14" fill="url(#g)"/><text x="${x + 28}" y="${phone ? 190 : 280}" ${font} font-size="${phone ? 26 : 40}" font-weight="700" fill="white">Checkout, rebuilt</text>`;
    for (let r = 0; r < 7; r++)
      body += `<rect x="${x}" y="${(phone ? 300 : 450) + r * 28}" width="${cw * (r % 3 === 2 ? 0.6 : 0.95)}" height="11" rx="5.5" fill="${r === 0 ? ink : line}"/>`;
    body += `<rect x="${x}" y="${phone ? 520 : 680}" width="${phone ? 160 : 200}" height="44" rx="10" fill="${p.mid}"/>`;
  }
  return svg(
    `<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${p.deep}"/><stop offset="1" stop-color="${p.mid}"/></linearGradient></defs><rect width="${w}" height="${h}" fill="oklch(0.985 0.003 260)"/>${bar}${body}`,
    w,
    h,
  );
}
