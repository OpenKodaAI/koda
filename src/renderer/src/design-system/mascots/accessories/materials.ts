import { hueColor, type MascotPalette } from '../color';
import type { MascotAnchors } from '../geometry';

/** What every accessory drawing receives. */
export interface AccessoryProps {
  anchors: MascotAnchors;
  /** Fabric hue in degrees, chosen to sit well against the fur. */
  fabric: number;
  /** Unique prefix for gradient ids. */
  id: string;
  /** Face scale on small mascots; eyewear follows it so frames stay around the eyes. */
  boost: number;
  /** The fur colours, for accessories made of fur (the tuft). */
  palette: MascotPalette;
  /** Small sizes: no fine strokes or glints. */
  simple: boolean;
}

/** Fixed materials: they read as real objects on any fur colour. */
export const ink = 'oklch(0.23 0.012 265)';
export const inkLight = 'oklch(0.4 0.016 265)';
export const gold = 'oklch(0.83 0.13 84)';
export const goldDark = 'oklch(0.62 0.12 66)';
export const goldLight = 'oklch(0.96 0.07 96)';
export const glint = 'oklch(0.99 0.01 90)';
export const leaf = 'oklch(0.5 0.07 55)';
export const leafDark = 'oklch(0.36 0.06 45)';
export const hair = 'oklch(0.3 0.035 50)';
export const hairLight = 'oklch(0.46 0.045 55)';

/** Fabric colours from a hue: light, mid and shadow. */
export function fabricTones(hue: number): { light: string; mid: string; dark: string } {
  return {
    light: hueColor(hue, { l: 0.74, c: 0.12 }),
    mid: hueColor(hue, { l: 0.6, c: 0.14 }),
    dark: hueColor(hue, { l: 0.42, c: 0.11 }),
  };
}

/** `translate(x y) scale(s)` for drawings made around a local origin. */
export const place = (x: number, y: number, scale = 1, rotate = 0) =>
  `translate(${Math.round(x * 100) / 100} ${Math.round(y * 100) / 100})${rotate ? ` rotate(${rotate})` : ''}${scale === 1 ? '' : ` scale(${Math.round(scale * 1000) / 1000})`}`;

/** Wraps eyewear in the same scale as the eyes. */
export const faceScale = (boost: number, cy: number) =>
  boost === 1 ? undefined : `translate(50 ${cy}) scale(${boost}) translate(-50 ${-cy})`;

/** Hats are drawn for a 30-unit-wide head with the brim centre at the origin. */
export const headScale = ({ anchors }: AccessoryProps) => anchors.head.width / 30;
