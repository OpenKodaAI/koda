/*
 * Adapted from Nocthly (https://github.com/ryan-mf-eloy/nocthly), Theme/NColorValue.swift.
 * Copyright (c) 2026 Ryan Eloy. MIT License: the whole notice is in ./LICENSE-nocthly.txt.
 */

/** An sRGB colour as plain numbers, from 0 to 1. */
export interface Ink {
  red: number;
  green: number;
  blue: number;
  opacity: number;
}

export const white: Ink = { red: 1, green: 1, blue: 1, opacity: 1 };

/** From `#RRGGBB`. */
export function ink(hex: string): Ink {
  const channel = (at: number) => Number.parseInt(hex.slice(at, at + 2), 16) / 255;
  return { red: channel(1), green: channel(3), blue: channel(5), opacity: 1 };
}

export const withOpacity = (color: Ink, opacity: number): Ink => ({ ...color, opacity });

/** Channel by channel. The result is opaque. */
export function mixed(from: Ink, to: Ink, fraction: number): Ink {
  const mix = (a: number, b: number) => a + (b - a) * fraction;
  return {
    red: mix(from.red, to.red),
    green: mix(from.green, to.green),
    blue: mix(from.blue, to.blue),
    opacity: 1,
  };
}

/** For a canvas and for CSS. */
export function css({ red, green, blue, opacity }: Ink): string {
  const byte = (channel: number) => Math.round(channel * 255);
  return `rgba(${byte(red)}, ${byte(green)}, ${byte(blue)}, ${opacity.toFixed(4)})`;
}
