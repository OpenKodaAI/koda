import { extname } from 'node:path';

const types = new Map([
  ['html', 'text/html'],
  ['htm', 'text/html'],
  ['css', 'text/css'],
  ['js', 'text/javascript'],
  ['mjs', 'text/javascript'],
  ['json', 'application/json'],
  ['txt', 'text/plain'],
  ['png', 'image/png'],
  ['jpg', 'image/jpeg'],
  ['jpeg', 'image/jpeg'],
  ['avif', 'image/avif'],
  ['webp', 'image/webp'],
  ['apng', 'image/apng'],
  ['gif', 'image/gif'],
  ['ico', 'image/x-icon'],
  ['bmp', 'image/bmp'],
  ['woff', 'font/woff'],
  ['woff2', 'font/woff2'],
  ['ttf', 'font/ttf'],
  ['otf', 'font/otf'],
  ['mp3', 'audio/mpeg'],
  ['ogg', 'audio/ogg'],
  ['opus', 'audio/ogg'],
  ['wav', 'audio/wav'],
  ['m4a', 'audio/mp4'],
  ['mp4', 'video/mp4'],
  ['webm', 'video/webm'],
  ['mov', 'video/quicktime'],
  ['vtt', 'text/vtt'],
  ['flac', 'audio/flac'],
]);
export function frameMime(path: string) {
  return types.get(extname(path).slice(1).toLowerCase()) ?? 'application/octet-stream';
}

export function validName(path: string) {
  if (!path || path.length > 4096 || /[\p{Cc}\\:]/u.test(path)) return false;
  return path.split('/').every((part) => part && !part.startsWith('.'));
}
