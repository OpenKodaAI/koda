import { posix } from 'node:path';
import type { InlineTask } from './preview-task.ts';
import { MAX_INLINE_FILE } from './preview-task.ts';
import { frameMime, validName } from './frame-asset.ts';

function relativeTo(parent: string, ref: string) {
  try {
    const literal = ref.split(/[?#]/, 1)[0];
    if (!literal || literal.startsWith('/') || literal.includes('\\')) return;
    const parts = literal.split('/').map((part) => decodeURIComponent(part));
    if (parts.some((part) => part === '..' || part.includes('/') || part.includes('\\'))) return;
    const name = posix.join(posix.dirname(parent), ...parts);
    if (validName(name)) return name;
  } catch {
    // Invalid URL escapes never become filesystem names.
  }
}

export function assets(input: InlineTask) {
  const omitted = new Set<string>();
  let remaining = input.limit - input.bytes.byteLength;
  let count = 0;
  const omit = (ref: string) => {
    if (omitted.size === 2000 || !ref || /[:\p{Cc}]/u.test(ref)) omitted.add('[unavailable]');
    else if (omitted.size < 2000)
      omitted.add((ref.split(/[?#]/, 1)[0] || '[dynamic]').slice(0, 4096));
    return '';
  };
  function charge(ref: string, text: string) {
    const size = Buffer.byteLength(text);
    if (size > remaining) return omit(ref);
    remaining -= size;
    return text;
  }
  async function load(ref: string, name: string) {
    if (++count > 2000 || !validName(name) || remaining <= 0) return null;
    const result = await new Promise<unknown>((resolve) => {
      input.port.once('message', resolve);
      input.port.postMessage(name);
    });
    if (!(result instanceof Uint8Array) || result.byteLength > MAX_INLINE_FILE) return null;
    if (result.byteLength > remaining) {
      omit(ref);
      return null;
    }
    return result;
  }
  async function text(ref: string, name: string) {
    const result = await load(ref, name);
    if (result) {
      try {
        return charge(ref, new TextDecoder('utf-8', { fatal: true }).decode(result));
      } catch {
        return omit(ref);
      }
    }
    return omit(ref);
  }
  async function script(ref: string) {
    const name = relativeTo('', ref);
    if (!name || frameMime(name) !== 'text/javascript') return omit(ref);
    const code = (await text(ref, name)).replace(/<\/script/gi, '<\\/script');
    discover(code);
    return code;
  }
  function discover(code: string) {
    // A runtime expression is not a path grant. Preserve the script but flag unsupported loads.
    const patterns =
      /(?:\bfetch\s*\(|\.\s*(?:src|poster|srcset)\s*=)\s*(?:['"]([^'"\r\n]{1,4096})['"])?/g;
    for (const m of code.matchAll(patterns)) {
      const ref = m[1] ?? '[dynamic]';
      if (!/^(?:data|blob):/i.test(ref)) omit(ref);
      if (omitted.size >= 2000) break;
    }
  }
  async function media(ref: string, parent = '') {
    if (/^(?:data:|blob:|#)/i.test(ref)) return ref;
    const path = relativeTo(parent, ref);
    if (!path) return omit(ref);
    const mime = frameMime(path);
    if (!/^(?:image|audio|video|font)\/|^text\/vtt$/.test(mime)) return omit(ref);
    const result = await load(ref, path);
    if (!result) return omit(ref);
    return charge(ref, 'data:' + mime + ';base64,' + Buffer.from(result).toString('base64'));
  }
  async function stylesheet(
    ref: string,
    parent = '',
    ancestors: readonly string[] = [],
  ): Promise<string> {
    const path = relativeTo(parent, ref);
    if (
      !path ||
      frameMime(path) !== 'text/css' ||
      ancestors.includes(path) ||
      ancestors.length > 24
    )
      return omit(ref);
    const source = await text(ref, path);
    return css(source, path, [...ancestors, path]);
  }
  async function css(
    source: string,
    parent = '',
    ancestors: readonly string[] = [],
  ): Promise<string> {
    const pattern =
      /(@import\s+)(?:url\(\s*)?("[^"]*"|'[^']*'|[^;\s)"']+)\s*\)?\s*([^;]*);|url\(\s*("[^"]*"|'[^']*'|[^)"']*)\s*\)/gi;
    const segments: string[] = [];
    let end = 0;
    for (const m of source.matchAll(pattern)) {
      segments.push(source.slice(end, m.index));
      end = m.index + m[0].length;
      const ref = (m[2] ?? m[4] ?? '').trim().replace(/^["']|["']$/g, '');
      if (m[1]) {
        const imported = await stylesheet(ref, parent, ancestors);
        const mediaQuery = m[3]?.trim();
        segments.push(mediaQuery ? '@media ' + mediaQuery + '{' + imported + '}' : imported);
      } else {
        const url = await media(ref, parent);
        segments.push(url ? 'url("' + url.replaceAll('"', '%22') + '")' : 'none');
      }
    }
    segments.push(source.slice(end));
    return segments.join('').replace(/<\/style/gi, '\\3c /style');
  }
  return { script, stylesheet, css, media, discover, omit, omitted };
}
