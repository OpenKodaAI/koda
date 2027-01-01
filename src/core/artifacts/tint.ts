import { imageSource } from '../kernel/image-codec.ts';
import type { ContentOf, PreviewTask } from './preview-task.ts';

function hue({ r, g, b }: { r: number; g: number; b: number }) {
  const high = Math.max(r, g, b);
  const span = high - Math.min(r, g, b);
  if (!span) return 0;
  const sector = high === r ? (g - b) / span : high === g ? 2 + (b - r) / span : 4 + (r - g) / span;
  return (sector * 60 + 360) % 360;
}

export async function image(input: PreviewTask, ext: string): Promise<ContentOf<'image'> | null> {
  if (ext === 'svg') {
    const xml = new TextDecoder('utf-8', { fatal: true }).decode(input.bytes);
    // Rasterise standalone shapes only. Never resolve a resource referenced by the SVG.
    if (
      /<!DOCTYPE|<!ENTITY|<\?xml-stylesheet|@import|(?:href|src)\s*=|url\s*\(|<style[\s>]|<foreignObject[\s>]/i.test(
        xml,
      )
    )
      return null;
  }
  const { meta, raster } = await imageSource(input.bytes);
  const { width, height } = meta.autoOrient;
  const stats = await raster().stats();
  return {
    type: 'image',
    width,
    height,
    transparent: meta.hasAlpha && !stats.isOpaque,
    hue: hue(stats.dominant),
    src: input.src,
  };
}
