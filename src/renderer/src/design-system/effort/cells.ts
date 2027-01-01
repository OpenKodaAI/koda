/*
 * Adapted from Nocthly (https://github.com/ryan-mf-eloy/nocthly), Models/EffortEffect.swift and Models/ModelChip.swift.
 * Copyright (c) 2026 Ryan Eloy. MIT License: the whole notice is in ./LICENSE-nocthly.txt.
 */
import type { EffortEffect } from './effect';
import { beat, chance, clamp, light, star } from './field';
import { css, white, withOpacity, type Ink } from './ink';
import type { Pen } from './paint';
import type { Size } from './stage';

/** How much of the drawing is there: it comes in from the right in the first half second. */
export const reveal = (x: number, time: number) => clamp((time / 0.55 - (1 - x)) * 2.2);

const circle = (pen: Pen, x: number, y: number, radius: number) => {
  pen.beginPath();
  pen.arc(x, y, radius, 0, 2 * Math.PI);
  pen.fill();
};

const MOUTH = ['......#.....', '.....##.....', '............', '..#......#..', '...######...'];
const OPEN = ['..#......#..', '..#......#..', '..#......#..'];
const SHUT = ['............', '............', '..#......#..'];

/** A face in pixels, nodding to the beat. */
function face(pen: Pen, x: number, y: number, opacity: number, time: number): void {
  const isBlinking = time % 3.4 > 3.24;
  const rows = [...(isBlinking ? SHUT : OPEN), ...MOUTH];
  const pixel = 3;
  const sway = Math.sin(time * 3.2) * 1.4;
  const nod = Math.sign(sway) * Math.round(Math.abs(sway));
  pen.fillStyle = css(withOpacity(white, opacity));
  rows.forEach((line, row) => {
    [...line].forEach((mark, column) => {
      if (mark !== '#') return;
      const left = x + (column - 6) * pixel;
      const top = y + (row - rows.length / 2) * pixel + nod;
      pen.fillRect(left, top, pixel - 0.4, pixel - 0.4);
    });
  });
}

export function mosaic(pen: Pen, effect: EffortEffect, size: Size, time: number): void {
  const side = 7;
  const [cool] = effect.lights;
  const warm = effect.lights[effect.lights.length - 1] ?? cool;
  const center = { x: size.width - 40, y: size.height / 2 };
  for (let column = 0; column <= Math.floor(size.width / side); column++) {
    const x = (column * side) / size.width;
    const base = Math.max((x - 0.34) * 1.3, 0) * reveal(x, time);
    if (base <= 0) continue;
    for (let row = 0; row <= Math.floor(size.height / side); row++) {
      const color = chance(column, row, 1) > 0.82 ? warm : cool;
      const place = { x: column * side + 0.5, y: row * side + 0.5 };
      // Quieter around the face, or it would be lost among them.
      const near = Math.hypot(place.x + side / 2 - center.x, (place.y + side / 2 - center.y) * 1.1);
      const calm = 0.28 + 0.72 * clamp((near - 14) / 10);
      const lit = Math.min(base * (0.25 + 0.75 * beat(column, row, time)), 0.85) * calm;
      pen.fillStyle = css(withOpacity(color, lit));
      pen.fillRect(place.x, place.y, side - 1, side - 1);
    }
  }
  face(pen, center.x, center.y, reveal(0.85, time), time);
}

export function dots(pen: Pen, effect: EffortEffect, size: Size, time: number): void {
  const step = 4.2;
  const { pattern, lights } = effect;
  const center = { x: size.width - 48, y: size.height / 2 };
  for (let column = 0; column <= Math.floor(size.width / step); column++) {
    const x = (column * step) / size.width;
    const shown = reveal(x, time);
    if (shown <= 0 || x <= 0.28) continue;
    for (let row = 0; row <= Math.floor(size.height / step); row++) {
      const place = { x: (column + 0.5) * step, y: (row + 0.5) * step };
      const point = { x: place.x - center.x, y: place.y - center.y };
      let value = shown * light(pattern, x, point, time);
      if (pattern === 'moon' && value < 0.05)
        value = Math.max(value, shown * star(column, row, x, time));
      const radius = 1.75 * value;
      if (radius <= 0.2) continue;
      pen.fillStyle = css(withOpacity(lights[0], 0.35 + 0.65 * value));
      circle(pen, place.x, place.y, radius);
    }
  }
}

export interface Mark {
  x: number;
  y: number;
  side: number;
  isRound: boolean;
  color: Ink;
}

/** The same drawing in the space of a chip, quiet enough for the words over it. Of cells alone. */
export function chipMarks(effect: EffortEffect, size: Size, time: number): Mark[] {
  if (size.width <= 0 || size.height <= 0) return [];
  const { pattern } = effect;
  const step = 4;
  const center = { x: size.width - 14, y: size.height / 2 };
  const marks: Mark[] = [];
  for (let column = 0; column <= Math.floor(size.width / step); column++) {
    for (let row = 0; row <= Math.floor(size.height / step); row++) {
      const place = { x: (column + 0.5) * step, y: (row + 0.5) * step };
      const x = place.x / size.width;
      const point = { x: place.x - center.x, y: place.y - center.y };
      let value =
        pattern === 'mosaic'
          ? clamp((x - 0.4) * 1.5) * beat(column, row, time)
          : light(pattern, x, point, time);
      if (pattern === 'moon' && value < 0.05) value = Math.max(value, star(column, row, x, time));
      if (value <= 0.05) continue;
      const side = pattern === 'mosaic' ? step - 0.6 : (step - 0.6) * value;
      const color = withOpacity(effect.lights[0], 0.34 * value);
      marks.push({ ...place, side, isRound: pattern !== 'mosaic', color });
    }
  }
  return marks;
}

export function paintMarks(pen: Pen, marks: readonly Mark[]): void {
  for (const { x, y, side, isRound, color } of marks) {
    pen.fillStyle = css(color);
    if (isRound) circle(pen, x, y, side / 2);
    else pen.fillRect(x - side / 2, y - side / 2, side, side);
  }
}
