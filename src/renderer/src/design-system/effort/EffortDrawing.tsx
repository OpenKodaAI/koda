/*
 * Adapted from Nocthly (https://github.com/ryan-mf-eloy/nocthly), Models/EffortEffect.swift and Models/ModelChip.swift.
 * Copyright (c) 2026 Ryan Eloy. MIT License: the whole notice is in ./LICENSE-nocthly.txt.
 */
import './EffortDrawing.css';
import { useEffect, useMemo, useRef } from 'react';
import { cn } from '@/shared/lib/cn';
import { useReducedMotion } from '@/shared/preferences';
import { drawBand, drawChip } from './draw';
import { effortEffect, ultraEffect, type EffortModel } from './effect';
import { css } from './ink';
import { play } from './play';

/** Without motion, a moment in which the drawing is whole. */
const WHOLE = 4;

const looks = {
  band: { draw: drawBand, start: 0, interval: 1 / 30 },
  // Half the pace of the band: this one stays for as long as the person writes. It starts from the
  // moment that stays without motion.
  chip: { draw: drawChip, start: WHOLE, interval: 1 / 16 },
} as const;

export interface EffortDrawingProps {
  /** Decides the drawing: every maker and every line of models has its own. */
  model?: EffortModel | undefined;
  /** `band` for the slider, `chip` behind the name of the model. */
  look: keyof typeof looks;
  /** The level above `max`: helpers at work, in the colours of the model. */
  isUltra?: boolean | undefined;
  className?: string;
}

/**
 * What moves at the last level of a model. It fills its parent, runs only while it is in sight and
 * stands still with reduced motion.
 */
export function EffortDrawing({ model, look, isUltra = false, className }: EffortDrawingProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const reduced = useReducedMotion();
  const slug = model?.slug ?? '';
  const provider = model?.provider;
  const effect = useMemo(() => {
    const own = effortEffect({ slug, provider });
    return isUltra ? ultraEffect(own) : own;
  }, [slug, provider, isUltra]);

  useEffect(() => {
    if (!canvas.current) return;
    const { draw, start, interval } = looks[look];
    return play(canvas.current, {
      ...{ interval, start: reduced ? WHOLE : start, isStill: reduced },
      draw: (pen, size, time, makeLayer) => draw(pen, effect, size, time, makeLayer),
    });
  }, [effect, look, reduced]);

  const [from, to] = effect.ground;
  return (
    <span
      aria-hidden
      data-effort-drawing={effect.pattern}
      data-still={reduced || undefined}
      className={cn('pointer-events-none absolute inset-0 overflow-hidden', className)}
      style={{ background: `linear-gradient(90deg, ${css(from)}, ${css(to)})` }}
    >
      <canvas ref={canvas} className="absolute inset-0 size-full" />
    </span>
  );
}
