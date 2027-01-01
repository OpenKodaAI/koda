/*
 * Adapted from Nocthly (https://github.com/ryan-mf-eloy/nocthly), Models/GeminiEffect.swift.
 * Copyright (c) 2026 Ryan Eloy. MIT License: the whole notice is in ./LICENSE-nocthly.txt.
 */
import type { Point } from './field';
import { white } from './ink';
import { life, wave, whiter, type EffortLight, type Stage } from './stage';

const { cos, sin, hypot, pow, max, min, floor, ceil, sqrt, PI } = Math;

/** Carbon: a sheet of graphene that breathes, with charge going through its atoms. */
export function lattice(stage: Stage): EffortLight[] {
  const { unit, center, time, width: across, height } = stage;
  const bond = 8.6 * unit;
  const width = (bond * sqrt(3)) / 2;
  const columns = ceil(across / width) + 1;
  const rows = ceil(height / (1.5 * bond)) + 1;
  const isLow = (column: number, row: number) => (column + row) % 2 === 1;
  const atom = (column: number, row: number): Point => ({
    x: column * width,
    y:
      (row * 1.5 - 0.75 + (isLow(column, row) ? 0.5 : 0)) * bond +
      1.6 * unit * sin(column / 7 - time * 0.9),
  });
  const charge = (column: number, row: number): number => {
    const own = stage.chance(column, row);
    const place = atom(column, row);
    const distance = hypot(place.x - center.x, place.y - center.y) / unit;
    const spark = pow(wave(time * (0.7 + 1.3 * own) + own * 40), 7);
    const ring = pow(wave(distance / 15 - time * 1.7), 10);
    return min(0.12 + 0.75 * spark + 0.6 * ring * max(1 - distance / 170, 0), 1);
  };
  const lights: EffortLight[] = [];
  for (let row = 0; row < rows; row++) {
    for (let column = floor((across * 0.26) / width); column < columns; column++) {
      const place = atom(column, row);
      const quiet = stage.quiet(place.x);
      if (quiet <= 0.02) continue;
      const value = charge(column, row);
      const color = stage.blend((place.x / across - 0.35) / 0.65);
      const right = [column + 1, row] as const;
      for (const next of isLow(column, row) ? [right, [column, row + 1] as const] : [right]) {
        const shared = min(value, charge(...next));
        const bondLine = { kind: 'line', to: atom(...next), width: 0.7 * unit } as const;
        lights.push(stage.stroke(bondLine, place, color, quiet * (0.16 + 0.5 * shared)));
      }
      if (value > 0.45)
        lights.push(stage.glow(place, 7 * unit * value, color, quiet * 0.55 * (value - 0.35)));
      const size = (0.8 + 1.1 * value) * unit;
      lights.push(
        stage.dot(place, size, whiter(color, 0.75 * value), quiet * (0.35 + 0.65 * value)),
      );
    }
  }
  return lights;
}

const GLASS = [
  { width: 14, opacity: 0.05 },
  { width: 10, opacity: 0.07 },
  { width: 7, opacity: 0.1 },
  { width: 4.6, opacity: 0.16 },
  { width: 2.8, opacity: 0.7 },
];

/** Neon: two tubes that hum, and what runs inside of them, each way. */
export function tubes(stage: Stage): EffortLight[] {
  const { unit, center, time, width, isSmall } = stage;
  const lights: EffortLight[] = [];
  for (let tube = 0; tube < 2; tube++) {
    const color = stage.color(tube);
    const side = tube === 0 ? 1 : -1;
    const point = (x: number): Point => ({
      x,
      y: center.y + side * 9.5 * unit * sin(x / (23 * unit) + 0.5 * sin(time * 0.35)),
    });
    const points: Point[] = [];
    for (let x = width * 0.24; x <= width + 4; x += 3 * unit) points.push(point(x));
    const hum = 0.93 + 0.07 * sin(time * 9 + tube * 2) * sin(time * 3.1 + tube);
    const [from, to] = [width * (isSmall ? 0.36 : 0.28), width * (isSmall ? 0.8 : 0.66)];
    for (const layer of GLASS) {
      const glass = { kind: 'curve', points, width: layer.width * unit, from, to } as const;
      lights.push(stage.stroke(glass, center, color, layer.opacity * hum));
    }
    const [start, end] = [width * (isSmall ? 0.4 : 0.3), width * (isSmall ? 0.86 : 0.72)];
    const gas = { kind: 'curve', points, width: 1.1 * unit, from: start, to: end } as const;
    lights.push(stage.stroke(gas, center, whiter(color, 0.8), 0.9 * hum));
    for (let index = 0; index < 9; index++) {
      const pace = 0.16 + 0.12 * stage.chance(index, tube);
      const way = life(time * pace + stage.chance(index, tube, 3)).age;
      const place = point(width * (tube === 0 ? 0.25 + 0.8 * way : 1.05 - 0.8 * way));
      const quiet = stage.quiet(place.x);
      if (quiet <= 0.03) continue;
      lights.push(stage.glow(place, 9 * unit, whiter(color, 0.25), quiet * 0.7));
      lights.push(stage.dot(place, 1.9 * unit, white, quiet));
    }
  }
  return lights;
}

/** Helium: light bubbles that go up and sway. */
export function bubbles(stage: Stage): EffortLight[] {
  const { unit, time, width, height, chance } = stage;
  const lights = [
    stage.glow({ x: width * 0.8, y: height * 1.15 }, 64 * unit, stage.color(0), 0.28),
  ];
  for (let index = 0; index < 30; index++) {
    const { turn, age } = life(time / (3.4 + 3.6 * chance(index, 1)) + chance(index, 2));
    const volume = pow(chance(index, turn, 5), 2);
    const radius = (1.1 + 5.6 * volume) * unit * (0.7 + 0.3 * age);
    const sway = (2 + 2.5 * chance(index, 4)) * unit * sin(time * (0.9 + chance(index, 6)) + index);
    const place = {
      x: width * (0.36 + 0.64 * sqrt(chance(index, turn, 7))) + sway,
      y: height + radius - (height + 2 * radius) * age,
    };
    const quiet = stage.quiet(place.x);
    if (quiet <= 0.03) continue;
    const color = stage.blend(chance(index, 9));
    const opacity = quiet * (0.55 + 0.45 * chance(index, 8));
    lights.push(stage.glow(place, radius, color, opacity * 0.32));
    const skin = { kind: 'ring', width: max(0.55 * unit, 0.16 * radius) } as const;
    lights.push({ ...stage.stroke(skin, place, color, opacity * 0.85), radius });
    if (radius > 2 * unit) {
      const shine = { x: place.x - radius * 0.36, y: place.y - radius * 0.38 };
      lights.push(stage.dot(shine, radius * 0.2, white, opacity * 0.95));
    }
  }
  return lights;
}

/** Hydrogen: one electron around its nucleus, in the cloud of where it could be. */
export function orbit(stage: Stage): EffortLight[] {
  const { unit, center, time, width, height, chance } = stage;
  const color = stage.color(0);
  const lights = [stage.glow(center, 58 * unit, color, 0.3)];
  for (let index = 0; index < 120; index++) {
    const far = chance(index, 2);
    const angle = chance(index, 1) * 2 * PI + time * 0.1 * (1.4 - far);
    const distance = (9 + 120 * pow(far, 1.5)) * unit;
    const place = {
      x: center.x + cos(angle) * distance * 1.35,
      y: center.y + sin(angle) * distance * 0.62,
    };
    if (place.y < 0 || place.y > height || place.x > width) continue;
    const pulse = wave(time * (0.8 + 1.6 * chance(index, 3)) + index);
    const size = (0.45 + 0.65 * chance(index, 4)) * unit;
    lights.push(stage.dot(place, size, color, stage.quiet(place.x) * pulse * 0.75));
  }
  const tilt = -0.32 + 0.1 * sin(time * 0.4);
  const way = time * 2.6;
  const point = (angle: number): Point => {
    const [x, y] = [36 * unit * cos(angle), 11.5 * unit * sin(angle)];
    return {
      x: center.x + x * cos(tilt) - y * sin(tilt),
      y: center.y + x * sin(tilt) + y * cos(tilt),
    };
  };
  const points = Array.from({ length: 49 }, (_, step) => point((step * 2 * PI) / 48));
  const path = { kind: 'curve', points, width: 0.7 * unit, from: 0, to: 0 } as const;
  lights.push(stage.stroke(path, center, color, 0.38));
  lights.push(stage.glow(center, 15 * unit * (1 + 0.06 * sin(time * 2)), color, 0.95));
  lights.push(stage.dot(center, 3.6 * unit, whiter(color, 0.8), 1));
  for (let step = 26; step > 0; step--) {
    const value = 1 - step / 27;
    const end = point(way - (step - 1) * 0.07);
    const trail = { kind: 'line', to: end, width: (0.5 + 2.9 * value) * unit } as const;
    const from = point(way - step * 0.07);
    lights.push(stage.stroke(trail, from, whiter(color, value), 0.85 * value * value));
  }
  lights.push(stage.glow(point(way), 10 * unit, color, 0.9));
  lights.push(stage.dot(point(way), 2.2 * unit, white, 1));
  return lights;
}
