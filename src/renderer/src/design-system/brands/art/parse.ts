/** Logo artwork on a square grid, ready to inline into an `<svg>`. */
export interface LogoArt {
  viewBox: string;
  /** Inner SVG markup (paths, gradients). Comes only from bundled icon packages. */
  body: string;
  fillRule?: 'evenodd' | 'nonzero';
}

/** Reads a packaged SVG file (imported with `?raw`) into `LogoArt`. Drops the root and its `<title>`. */
export function fromSvg(raw: string): LogoArt {
  const match = /<svg([^>]*)>([\s\S]*)<\/svg>/.exec(raw);
  if (!match) throw new Error('Not an SVG document');
  const attrs = match[1]!;
  const viewBox = /viewBox="([^"]+)"/.exec(attrs)?.[1] ?? '0 0 24 24';
  const fillRule = /fill-rule="(evenodd|nonzero)"/.exec(attrs)?.[1] as LogoArt['fillRule'];
  const body = match[2]!.replace(/<title>[\s\S]*?<\/title>/g, '');
  return { viewBox, body, fillRule };
}

/** Wraps simple-icons path data (24px grid, single path) into `LogoArt`. */
export function fromPath(d: string): LogoArt {
  return { viewBox: '0 0 24 24', body: `<path d="${d}"/>` };
}
