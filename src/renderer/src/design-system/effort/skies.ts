/*
 * Adapted from Nocthly (https://github.com/ryan-mf-eloy/nocthly), Models/GeminiEffect.swift.
 * Copyright (c) 2026 Ryan Eloy. MIT License: the whole notice is in ./LICENSE-nocthly.txt.
 */
import type { Point } from './field';
import { white } from './ink';
import { life, wave, whiter, type EffortLight, type Stage } from './stage';

const { cos, sin, pow, max, min, floor, PI } = Math;

/** Flash: streaks that cross the band, and what they strike. */
export function streaks(stage: Stage): EffortLight[] {
  const { unit, time, width, height, chance } = stage;
  const lights: EffortLight[] = [];
  for (let index = 0; index < 16; index++) {
    const { turn, age } = life(time / (0.85 + 1.1 * chance(index, 1)) + chance(index, 2));
    const length = (22 + 46 * chance(index, turn, 3)) * unit;
    const force = 0.5 + 0.5 * chance(index, turn, 6);
    const head = {
      x: width * 0.2 + (width * 0.8 + length) * age,
      y: height * (0.08 + 0.84 * chance(index, turn, 4)),
    };
    const quiet = stage.quiet(head.x - length * 0.4);
    const color = stage.color(chance(index, turn, 5) > 0.7 ? 1 : 0);
    if (quiet <= 0.02) continue;
    const tail = { kind: 'tail', to: head, width: (1 + 1.3 * force) * unit } as const;
    lights.push(stage.stroke(tail, { x: head.x - length, y: head.y }, color, quiet * force));
    lights.push(stage.glow(head, 8 * unit * force, color, quiet * 0.8 * force));
    lights.push(stage.dot(head, (0.8 + 0.9 * force) * unit, white, quiet * force));
  }
  for (let index = 0; index < 7; index++) {
    const { turn, age } = life(time / (0.9 + 0.8 * chance(index, 11)) + chance(index, 12));
    const value = pow(sin(PI * age), 2);
    const place = {
      x: width * (0.45 + 0.52 * chance(index, turn, 13)),
      y: height * (0.15 + 0.7 * chance(index, turn, 14)),
    };
    const radius = (2.5 + 4.5 * chance(index, turn, 15)) * unit * (0.4 + 0.6 * value);
    lights.push(
      stage.star(place, radius, whiter(stage.color(1), 0.5), stage.quiet(place.x) * value),
    );
  }
  return lights;
}

/** Flash-Lite: a sparkler, all of it small. */
export function sparkler(stage: Stage): EffortLight[] {
  const { unit, center, time, chance } = stage;
  const lights = [stage.glow(center, 46 * unit, stage.color(0), 0.34)];
  for (let index = 0; index < 64; index++) {
    const { turn, age } = life(time / (0.55 + 0.75 * chance(index, 1)) + chance(index, 2));
    const angle = 2 * PI * chance(index, turn, 3);
    const reach = (16 + 78 * pow(chance(index, turn, 4), 2)) * unit;
    const point = (at: number): Point => {
      const distance = reach * (1 - pow(1 - at, 2));
      return {
        x: center.x + cos(angle) * distance * 1.25,
        y: center.y + sin(angle) * distance * 0.75 + 5 * unit * at * at,
      };
    };
    const place = point(age);
    const value = (1 - age) * min(age * 12, 1) * stage.quiet(place.x);
    if (value <= 0.02) continue;
    const color = stage.color(chance(index, turn, 5) > 0.62 ? 1 : 0);
    const tail = { kind: 'tail', to: place, width: 1.1 * unit } as const;
    lights.push(stage.stroke(tail, point(max(age - 0.16, 0)), color, value * 0.9));
    const size = (0.6 + 0.7 * chance(index, 6)) * unit;
    lights.push(stage.dot(place, size, whiter(color, 0.6), value));
    if (chance(index, turn, 7) > 0.8) {
      const radius = (2.5 + 3 * chance(index, 8)) * unit * sin(PI * age);
      lights.push(stage.star(place, radius, white, value));
    }
  }
  const fire = (9 + 1.2 * sin(time * 13) * sin(time * 4.7)) * unit;
  lights.push(stage.glow(center, fire, whiter(stage.color(1), 0.4), 0.95));
  lights.push(stage.dot(center, 1.7 * unit, white, 1));
  return lights;
}

/** The two curtains of the aurora, in strips. */
function curtains(stage: Stage): EffortLight[] {
  const { unit, time, width, height } = stage;
  const lights: EffortLight[] = [];
  const step = 2.5 * unit;
  for (let column = floor((width * 0.24) / step); column <= floor(width / step); column++) {
    const x = (column + 0.5) * step;
    const quiet = stage.quiet(x);
    const place = x / unit;
    if (quiet <= 0.02) continue;
    for (let order = 0; order < 2; order++) {
      const side = order === 0 ? 1 : -1;
      const foot =
        height * (0.74 + 0.1 * order) +
        (6 * sin(place / 30 + side * time * 0.55 + order * 2) +
          3 * sin(place / 13 - time * 0.8 + order)) *
          unit;
      const tall = (20 + 13 * sin(place / 19 + time * 0.7 * side + order * 3)) * unit;
      const fold =
        0.35 + 0.65 * wave(place / 7.5 + 2 * sin(place / 37 + time * 0.3) + side * time * 0.9);
      const color = stage.blend((x / width - 0.3) / 0.7 + 0.12 * sin(time * 0.5 + order * 2));
      const veil = { kind: 'veil', width: step, height: tall + 3 * unit } as const;
      const opacity = quiet * fold * (order === 0 ? 0.6 : 0.75);
      lights.push(stage.stroke(veil, { x: x - step / 2, y: foot - tall }, color, opacity));
    }
  }
  return lights;
}

/** Pro, and whatever has no name of its own: an aurora in the colours of Gemini, with its star. */
export function aurora(stage: Stage): EffortLight[] {
  const { unit, time, width, height, chance } = stage;
  const lights = curtains(stage);
  for (let index = 0; index < 34; index++) {
    const { turn, age } = life(time / (5 + 5 * chance(index, 1)) + chance(index, 2));
    const place = {
      x: width * (0.34 + 0.64 * chance(index, turn, 3)) + 7 * unit * sin(time * 0.5 + index),
      y: height * (1.02 - 0.98 * age * (0.5 + 0.5 * chance(index, 4))),
    };
    const opacity = stage.quiet(place.x) * sin(PI * age) * wave(time * 2.2 + index * 3) * 0.9;
    const color = whiter(stage.blend(place.x / width), 0.6);
    lights.push(stage.dot(place, (0.5 + 0.7 * chance(index, 5)) * unit, color, opacity));
  }
  for (let index = 0; index < 5; index++) {
    const { turn, age } = life(time / (3.2 + 1.6 * chance(index, 11)) + chance(index, 12));
    const value = pow(sin(PI * age), 2);
    const place = {
      x: width * (0.42 + (0.54 * (index + chance(index, turn, 13))) / 5) - 4 * unit * age,
      y: height * (0.16 + 0.56 * chance(index, turn, 14)) - 3 * unit * age,
    };
    const quiet = stage.quiet(place.x);
    const radius = (3.5 + 4.5 * chance(index, turn, 15)) * unit * (0.4 + 0.6 * value);
    lights.push(stage.glow(place, 9 * unit * value, white, 0.35 * value * quiet));
    lights.push(stage.star(place, radius, white, quiet * value));
  }
  return lights;
}
