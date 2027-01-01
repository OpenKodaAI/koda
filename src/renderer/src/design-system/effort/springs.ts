/*
 * Adapted from Nocthly (https://github.com/ryan-mf-eloy/nocthly), Theme/NMotion.swift and Controls/NStepSlider.swift.
 * Copyright (c) 2026 Ryan Eloy. MIT License: the whole notice is in ./LICENSE-nocthly.txt.
 */
import type { Transition } from 'motion/react';

/** A SwiftUI spring in the terms of `motion`: mass 1, so the stiffness is the square of its pace. */
function spring(response: number, damping: number): Transition {
  const pace = (2 * Math.PI) / response;
  return { type: 'spring', stiffness: pace ** 2, damping: 2 * damping * pace, mass: 1 };
}

const fade: Transition = { duration: 0.15, ease: 'easeOut' };
const control = spring(0.28, 0.88);
const press = spring(0.18, 0.9);

/** Small things: the selection, and the band that opens. With reduced motion, a short fade. */
export const controlMotion = (reduced: boolean) => (reduced ? fade : control);
/** The knob under the pointer. */
export const pressMotion = (reduced: boolean) => (reduced ? fade : press);
