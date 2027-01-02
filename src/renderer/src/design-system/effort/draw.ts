/*
 * Adapted from Nocthly (https://github.com/ryan-mf-eloy/nocthly), Models/EffortEffect.swift and Models/ModelChip.swift.
 * Copyright (c) 2026 Ryan Eloy. MIT License: the whole notice is in ./LICENSE-nocthly.txt.
 */
import { chipMarks, dots, mosaic, paintMarks, reveal } from './cells';
import type { EffortEffect } from './effect';
import { bubbles, lattice, orbit, tubes } from './elements';
import { ground, paintLights, type MakeLayer, type Pen } from './paint';
import { aurora, sparkler, streaks } from './skies';
import { swarm } from './swarm';
import { Stage, type EffortLight, type Size } from './stage';

/** Of the particles of light, under the words of the chip. */
const QUIET = 0.46;

const particles: Partial<Record<EffortEffect['pattern'], (stage: Stage) => EffortLight[]>> = {
  ...{ lattice, tubes, bubbles, orbit },
  ...{ streaks, sparkler, aurora, swarm },
};

/**
 * The lights of the drawing at a moment, from back to front: a function of the time alone, so
 * nothing is kept between two frames. Empty for the makers that draw something else.
 */
export function effortLights(
  effect: EffortEffect,
  size: Size,
  time: number,
  isSmall = false,
): EffortLight[] {
  if (size.width <= 0 || size.height <= 0) return [];
  return particles[effect.pattern]?.(new Stage(size, time, isSmall, effect.lights)) ?? [];
}

export type EffortFrame = (
  pen: Pen,
  effect: EffortEffect,
  size: Size,
  time: number,
  makeLayer: MakeLayer,
) => void;

/** The band of a level that is the last one. */
export const drawBand: EffortFrame = (pen, effect, size, time, makeLayer) => {
  const lights = effortLights(effect, size, time);
  if (lights.length > 0) {
    const strength = ({ x }: { x: number }) => reveal(x / size.width, time);
    paintLights(pen, effect, lights, size, strength, makeLayer);
    return;
  }
  ground(pen, effect, size);
  (effect.pattern === 'mosaic' ? mosaic : dots)(pen, effect, size, time);
};

/** The same drawing behind the name of the model, small and quiet. */
export const drawChip: EffortFrame = (pen, effect, size, time, makeLayer) => {
  const lights = effortLights(effect, size, time, true);
  if (lights.length > 0) {
    paintLights(pen, effect, lights, size, () => QUIET, makeLayer);
    return;
  }
  ground(pen, effect, size);
  paintMarks(pen, chipMarks(effect, size, time));
};
