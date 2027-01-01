/*
 * Adapted from Nocthly (https://github.com/ryan-mf-eloy/nocthly), Models/GeminiEffect.swift.
 * Copyright (c) 2026 Ryan Eloy. MIT License: the whole notice is in ./LICENSE-nocthly.txt.
 */
import { chance, clamp, type Point } from './field';
import { mixed, white, withOpacity, type Ink } from './ink';

export type LightShape =
  | { kind: 'dot' | 'glow' }
  /** Of four points, as the mark of Gemini. */
  | { kind: 'star' }
  | { kind: 'ring'; width: number }
  | { kind: 'line'; to: Point; width: number }
  /** Comes out of nothing and ends in the light. */
  | { kind: 'tail'; to: Point; width: number }
  /** Shows up from left to right between two places, or is all there. */
  | { kind: 'curve'; points: readonly Point[]; width: number; from: number; to: number }
  /** A strip of an aurora, brightest near its foot. */
  | { kind: 'veil'; width: number; height: number };

/** One light of a drawing made of particles. */
export interface EffortLight {
  shape: LightShape;
  /** The centre, or the first point. */
  place: Point;
  radius: number;
  color: Ink;
}

export interface Size {
  width: number;
  height: number;
}

export const wave = (value: number) => 0.5 + 0.5 * Math.sin(value);

/** Where a particle is in its life, from 0 to 1, and how many it had before this one. */
export function life(value: number): { turn: number; age: number } {
  const turn = Math.floor(value);
  return { turn, age: value - turn };
}

export const whiter = (color: Ink, fraction: number) => mixed(color, white, fraction);

/** What every drawing of particles shares: the room, the moment, the colours. */
export class Stage {
  readonly width: number;
  readonly height: number;
  /** The drawings are thought of in a band 42 points tall. */
  readonly unit: number;
  readonly center: Point;

  constructor(
    size: Size,
    readonly time: number,
    /** In the chip, where the words take most of the room. */
    readonly isSmall: boolean,
    readonly colors: readonly [Ink, ...Ink[]],
  ) {
    this.width = size.width;
    this.height = size.height;
    this.unit = size.height / 42;
    this.center = { x: size.width - (isSmall ? 26 : 48) * this.unit, y: size.height / 2 };
  }

  readonly chance = chance;

  /** A colour of the drawing. One that has only the first uses it for all. */
  color(index: number): Ink {
    return this.colors[index % this.colors.length] ?? this.colors[0];
  }

  /** The words are at the left, on a quiet ground. */
  quiet(x: number): number {
    const way = clamp((x / this.width - (this.isSmall ? 0.38 : 0.28)) / 0.42);
    return way * way * (3 - 2 * way);
  }

  /** From the first colour to the last one. */
  blend(fraction: number): Ink {
    const last = this.colors.length - 1;
    if (last < 1) return this.colors[0];
    const place = clamp(fraction) * last;
    const index = Math.min(Math.floor(place), last - 1);
    return mixed(this.color(index), this.color(index + 1), place - index);
  }

  dot(place: Point, radius: number, color: Ink, opacity: number): EffortLight {
    return { shape: { kind: 'dot' }, place, radius, color: withOpacity(color, opacity) };
  }

  glow(place: Point, radius: number, color: Ink, opacity: number): EffortLight {
    return { shape: { kind: 'glow' }, place, radius, color: withOpacity(color, opacity) };
  }

  star(place: Point, radius: number, color: Ink, opacity: number): EffortLight {
    return { shape: { kind: 'star' }, place, radius, color: withOpacity(color, opacity) };
  }

  /** A light without a radius of its own. */
  stroke(shape: LightShape, place: Point, color: Ink, opacity: number): EffortLight {
    return { shape, place, radius: 0, color: withOpacity(color, opacity) };
  }
}
