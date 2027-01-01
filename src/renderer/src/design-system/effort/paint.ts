/*
 * Adapted from Nocthly (https://github.com/ryan-mf-eloy/nocthly), Models/EffortEffect.swift.
 * Copyright (c) 2026 Ryan Eloy. MIT License: the whole notice is in ./LICENSE-nocthly.txt.
 */
import type { EffortEffect } from './effect';
import type { Point } from './field';
import { css, withOpacity } from './ink';
import type { EffortLight, Size } from './stage';

export type Pen = CanvasRenderingContext2D;

const BLUR = 1.8;
const TIPS = [
  { x: 0, y: -1 },
  { x: 1, y: 0 },
  { x: 0, y: 1 },
  { x: -1, y: 0 },
] as const;

export function ground(pen: Pen, effect: EffortEffect, { width, height }: Size): void {
  const shade = pen.createLinearGradient(0, 0, width, 0);
  shade.addColorStop(0, css(effect.ground[0]));
  shade.addColorStop(1, css(effect.ground[1]));
  pen.fillStyle = shade;
  pen.fillRect(0, 0, width, height);
}

function trace(pen: Pen, points: readonly Point[]): void {
  pen.beginPath();
  points.forEach(({ x, y }, index) => (index === 0 ? pen.moveTo(x, y) : pen.lineTo(x, y)));
}

function starPath(pen: Pen, { x, y }: Point, radius: number): void {
  pen.beginPath();
  pen.moveTo(x, y - radius);
  TIPS.forEach((last, index) => {
    const next = TIPS[(index + 1) % 4] ?? TIPS[0];
    const pull = radius * 0.14;
    pen.quadraticCurveTo(
      x + (last.x + next.x) * pull,
      y + (last.y + next.y) * pull,
      x + next.x * radius,
      y + next.y * radius,
    );
  });
  pen.closePath();
}

function draw(pen: Pen, light: EffortLight, strength: number): void {
  const { shape, place, radius } = light;
  const opacity = light.color.opacity * strength;
  if (opacity <= 0.012) return;
  const full = css(withOpacity(light.color, opacity));
  const none = css(withOpacity(light.color, 0));
  const disc = () => {
    pen.beginPath();
    pen.arc(place.x, place.y, Math.max(radius, 0), 0, 2 * Math.PI);
  };
  const fade = (from: Point, to: Point, stops: readonly (readonly [number, string])[]) => {
    const shade = pen.createLinearGradient(from.x, from.y, to.x, to.y);
    for (const [at, color] of stops) shade.addColorStop(at, color);
    return shade;
  };
  pen.lineCap = 'butt';
  pen.lineJoin = 'miter';
  switch (shape.kind) {
    case 'dot':
      pen.fillStyle = full;
      disc();
      pen.fill();
      break;
    case 'glow': {
      if (radius <= 0) return;
      const shade = pen.createRadialGradient(place.x, place.y, 0, place.x, place.y, radius);
      shade.addColorStop(0, full);
      shade.addColorStop(0.35, css(withOpacity(light.color, opacity * 0.42)));
      shade.addColorStop(1, none);
      pen.fillStyle = shade;
      disc();
      pen.fill();
      break;
    }
    case 'star':
      pen.fillStyle = full;
      starPath(pen, place, radius);
      pen.fill();
      break;
    case 'ring':
      pen.strokeStyle = full;
      pen.lineWidth = shape.width;
      disc();
      pen.stroke();
      break;
    case 'line':
    case 'tail':
      if (shape.kind === 'tail') pen.lineCap = 'round';
      pen.strokeStyle =
        shape.kind === 'line'
          ? full
          : fade(place, shape.to, [
              [0, none],
              [1, full],
            ]);
      pen.lineWidth = shape.width;
      trace(pen, [place, shape.to]);
      pen.stroke();
      break;
    case 'curve':
      pen.lineJoin = 'round';
      pen.strokeStyle =
        shape.to > shape.from
          ? fade({ x: shape.from, y: 0 }, { x: shape.to, y: 0 }, [
              [0, none],
              [1, full],
            ])
          : full;
      pen.lineWidth = shape.width;
      trace(pen, shape.points);
      pen.stroke();
      break;
    case 'veil':
      pen.fillStyle = fade(place, { x: place.x, y: place.y + shape.height }, [
        [0, none],
        [0.78, full],
        [1, none],
      ]);
      pen.fillRect(place.x, place.y, shape.width, shape.height);
      break;
  }
}

/** A canvas of its own, as large as the one it is for. */
export type MakeLayer = (width: number, height: number) => Pen | null;

/** The strips become one curtain: the blur works on all of it at once. */
function curtain(
  pen: Pen,
  veils: readonly EffortLight[],
  strength: (place: Point) => number,
  makeLayer: MakeLayer,
): void {
  const { width, height } = pen.canvas;
  const layer = makeLayer(width, height);
  if (!layer) return;
  const scale = pen.getTransform();
  layer.setTransform(1, 0, 0, 1, 0, 0);
  layer.clearRect(0, 0, width, height);
  layer.setTransform(scale);
  layer.globalCompositeOperation = 'lighter';
  for (const light of veils) draw(layer, light, strength(light.place));
  pen.save();
  pen.setTransform(1, 0, 0, 1, 0, 0);
  if (typeof pen.filter === 'string') {
    pen.filter = `blur(${BLUR * scale.a}px)`;
    pen.drawImage(layer.canvas, 0, 0);
  } else {
    // Without filters: the same picture beside itself, with the weights of that blur.
    const reach = BLUR * scale.a;
    pen.globalAlpha = 1 / 9;
    for (const x of [-1.22, 0, 1.22])
      for (const y of [-1.22, 0, 1.22]) pen.drawImage(layer.canvas, x * reach, y * reach);
  }
  pen.restore();
}

/**
 * Adds the lights to each other over the ground, which is drawn here too: light only adds up to
 * what is below it.
 *
 * @param strength of the light at each place, from 0 to 1.
 */
export function paintLights(
  pen: Pen,
  effect: EffortEffect,
  lights: readonly EffortLight[],
  size: Size,
  strength: (place: Point) => number,
  makeLayer: MakeLayer,
): void {
  ground(pen, effect, size);
  pen.globalCompositeOperation = 'lighter';
  const veils = lights.filter(({ shape }) => shape.kind === 'veil');
  if (veils.length > 0) curtain(pen, veils, strength, makeLayer);
  for (const light of lights)
    if (light.shape.kind !== 'veil') draw(pen, light, strength(light.place));
  pen.globalCompositeOperation = 'source-over';
}
