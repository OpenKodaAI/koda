import type { Point } from './field';
import { white } from './ink';
import { life, wave, whiter, type EffortLight, type Stage } from './stage';

const { sin, max, PI } = Math;

const HELPERS = 8;
/** Of the time of a helper: until the work is there, until it is done, until it is back. */
const [SENT, DONE, BACK] = [0.24, 0.68, 0.92];

const smooth = (value: number) => value * value * (3 - 2 * value);
const between = (from: Point, to: Point, at: number): Point => ({
  x: from.x + (to.x - from.x) * at,
  y: from.y + (to.y - from.y) * at,
});

/** Ultra: one light hands out work, each helper lights up with it and sends it back. */
export function swarm(stage: Stage): EffortLight[] {
  const { unit, center, time, width, height, chance, isSmall } = stage;
  const lights: EffortLight[] = [];
  const lead = { x: center.x - (isSmall ? 6 : 26) * unit, y: center.y + unit * sin(time * 0.7) };
  // How much of the work came back a moment ago.
  let returned = 0;
  for (let index = 0; index < HELPERS; index++) {
    const { turn, age } = life(time / (3.1 + 1.9 * chance(index, 1)) + chance(index, 2));
    const color = stage.color(index);
    const side = index % 2 === 0 ? -1 : 1;
    const place = {
      x:
        width * (0.4 + (0.56 * (index + 0.25 + 0.5 * chance(index, 3))) / HELPERS) +
        2 * unit * sin(time * 0.5 + index),
      y: height * (0.5 + side * (0.2 + 0.16 * chance(index, 4))) + unit * sin(time * 0.8 + index),
    };
    const quiet = stage.quiet(place.x);
    if (quiet <= 0.03) continue;
    const isAtWork = age >= SENT && age < DONE;
    const isOnItsWay = age < SENT || (age >= DONE && age < BACK);
    const path = { kind: 'line', to: place, width: 0.7 * unit } as const;
    lights.push(stage.stroke(path, lead, color, quiet * (isOnItsWay ? 0.5 : 0.2)));
    if (isOnItsWay) {
      const way = age < SENT ? smooth(age / SENT) : 1 - smooth((age - DONE) / (BACK - DONE));
      const parcel = between(lead, place, way);
      const shown = quiet * 0.95;
      lights.push(stage.glow(parcel, 6 * unit, whiter(color, 0.3), shown * 0.7));
      lights.push(stage.dot(parcel, 1.4 * unit, white, shown));
    }
    const work = isAtWork ? sin((PI * (age - SENT)) / (DONE - SENT)) : 0;
    if (work > 0) {
      const beat = wave(time * (5 + 3 * chance(index, turn, 5)) + index);
      lights.push(stage.glow(place, (7 + 4 * beat) * unit * work, color, quiet * 0.8 * work));
      const ring = { kind: 'ring', width: 0.7 * unit } as const;
      const radius = (3.4 + 1.6 * beat) * unit;
      lights.push({ ...stage.stroke(ring, place, color, quiet * 0.6 * work), radius });
    }
    const size = (1.5 + 0.9 * work) * unit;
    lights.push(stage.dot(place, size, whiter(color, 0.7 * work), quiet * (0.5 + 0.5 * work)));
    if (age >= BACK) returned = max(returned, 1 - (age - BACK) / (1 - BACK));
  }
  const color = stage.color(0);
  lights.push(stage.glow(lead, (15 + 7 * returned) * unit, color, 0.75 + 0.2 * returned));
  lights.push(stage.dot(lead, (3.6 + 0.9 * returned) * unit, whiter(color, 0.8), 1));
  return lights;
}
