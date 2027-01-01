/*
 * Adapted from Nocthly (https://github.com/ryan-mf-eloy/nocthly), Models/EffortEffect.swift.
 * Copyright (c) 2026 Ryan Eloy. MIT License: the whole notice is in ./LICENSE-nocthly.txt.
 */
import type { EffortPattern } from './effect';

export interface Point {
  x: number;
  y: number;
}

export const clamp = (value: number, low = 0, high = 1) => Math.min(Math.max(value, low), high);

/** A fixed random number for a cell, from 0 to 1. */
export function chance(x: number, y: number, salt = 0): number {
  const value = Math.sin(x * 127.1 + y * 311.7 + salt * 74.7) * 43758.5453;
  return value - Math.floor(value);
}

/** How lit a pixel of the mosaic is, from 0 to 1. Each one has its own pace. */
export function beat(column: number, row: number, time: number): number {
  const own = chance(column, row);
  return 0.5 + 0.5 * Math.sin(time * (0.8 + 1.8 * own) + own * 40);
}

/** How lit a dot of the sky around the moon is, from 0 to 1. Few of them are stars. */
export function star(column: number, row: number, x: number, time: number): number {
  if (x <= 0.28 || chance(column, row) <= 0.955) return 0;
  const twinkle = 0.5 + 0.5 * Math.sin(time * (1 + 2 * chance(column, row, 2)) + column);
  return Math.min((x - 0.28) / 0.45, 1) * (0.25 + 0.5 * twinkle);
}

function shown(pattern: EffortPattern, { x, y }: Point, time: number): number {
  const distance = Math.hypot(x, y);
  switch (pattern) {
    case 'ripple':
      return (0.5 + 0.5 * Math.sin(distance / 9 - time * 2.4)) * Math.max(1 - distance / 190, 0.12);
    case 'rays':
      return distance < 9
        ? 1
        : (0.5 + 0.5 * Math.sin(Math.atan2(y, x) * 10 + time * 1.1)) *
            Math.max(1 - (distance - 9) / 110, 0.06);
    case 'hills': {
      const height = 7 * Math.sin(x / 26 + time * 0.9) + 4 * Math.sin(x / 11 - time * 1.3);
      return y > height
        ? Math.min(0.35 + (y - height) / 22, 1)
        : Math.max(0.1 - (height - y) / 200, 0);
    }
    case 'moon':
      // The shadow goes slowly from one side to the other.
      if (distance > 16) return 0;
      return Math.hypot(x - 7 - 5 * Math.sin(time * 0.6), y + 3) < 14 ? 0.16 : 1;
    default:
      return 0;
  }
}

/**
 * How lit a point of the band is, from 0 to 1.
 *
 * @param x 0 at the left end, 1 at the right.
 * @param point from the centre of the drawing, which sits near the right end.
 */
export function light(pattern: EffortPattern, x: number, point: Point, time: number): number {
  // The name of the level is at the left, on a quiet ground.
  return shown(pattern, point, time) * clamp((x - 0.3) / 0.45);
}
