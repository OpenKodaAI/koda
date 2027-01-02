/*
 * Adapted from Nocthly (https://github.com/ryan-mf-eloy/nocthly), Models/EffortEffect.swift and Models/GeminiEffect.swift.
 * Copyright (c) 2026 Ryan Eloy. MIT License: the whole notice is in ./LICENSE-nocthly.txt.
 */
import { ink, type Ink } from './ink';

/** What moves when a model thinks as hard as it can. */
export type EffortPattern =
  /** Pixels that light up, with a face of pixels among them. */
  | 'mosaic'
  /** A screen of dots, by what it shows. */
  | 'ripple'
  | 'rays'
  | 'hills'
  | 'moon'
  /** Particles of light, by what the model is named after. */
  | 'lattice'
  | 'tubes'
  | 'bubbles'
  | 'orbit'
  | 'streaks'
  | 'sparkler'
  | 'aurora'
  /** The level above `max`, which is not of Nocthly: one light and its helpers. */
  | 'swarm';

export interface EffortEffect {
  pattern: EffortPattern;
  /** Both ends of the ground. */
  ground: readonly [Ink, Ink];
  /** The lights of what moves, at least one. */
  lights: readonly [Ink, ...Ink[]];
}

/** The model in use: its name at the vendor, and who serves it. */
export interface EffortModel {
  slug: string;
  provider?: string | undefined;
}

type Has = (...names: string[]) => boolean;

function effect(
  pattern: EffortPattern,
  from: string,
  to: string,
  light: string,
  ...more: string[]
): EffortEffect {
  return { pattern, ground: [ink(from), ink(to)], lights: [ink(light), ...more.map(ink)] };
}

function claude(has: Has): EffortEffect {
  if (has('fable', 'mythos')) return effect('mosaic', '#2B1230', '#5A2456', '#F2A6C8', '#F6C98A');
  if (has('sonnet')) return effect('mosaic', '#101F45', '#22407E', '#8FB7FF', '#F0A88C');
  if (has('haiku')) return effect('mosaic', '#0C2A2A', '#17504A', '#7FE0C2', '#F0C48C');
  return effect('mosaic', '#231A4D', '#40318A', '#A99BFF', '#F0A88C');
}

function gpt(has: Has): EffortEffect {
  if (has('sol')) return effect('rays', '#1B1206', '#2A1C08', '#FFD48A');
  if (has('terra')) return effect('hills', '#0A1710', '#10261A', '#9BE8B4');
  if (has('luna')) return effect('moon', '#0C1220', '#141D33', '#C6D8FF');
  return effect('ripple', '#0D0D0F', '#17171B', '#FFFFFF');
}

function gemini(has: Has): EffortEffect {
  if (has('carbon'))
    return effect('lattice', '#0F1535', '#231F5C', '#7FB0FF', '#A78BFF', '#FF9C8C');
  if (has('neon')) return effect('tubes', '#170A34', '#331050', '#FF5FC8', '#6FA8FF');
  if (has('helium')) return effect('bubbles', '#07303F', '#0E5468', '#A6F5E6', '#8FD0FF');
  if (has('hydrogen')) return effect('orbit', '#0A1638', '#142C6B', '#8FC0FF');
  if (has('lite')) return effect('sparkler', '#0A2740', '#124A68', '#A8E6FF', '#FFE3A0');
  if (has('flash')) return effect('streaks', '#0B255C', '#1746A0', '#8FD0FF', '#FFE08A');
  return effect('aurora', '#0D1533', '#1B2350', '#5B93FF', '#A07BFF', '#F07C86', '#F7C36B');
}

/**
 * Every maker has its own drawing, and every line of models its own colours or shape in it. The
 * name decides before the provider does, since one provider can offer models of several makers.
 */
export function effortEffect(model?: EffortModel): EffortEffect {
  const words = new Set((model?.slug ?? '').toLowerCase().split(/[^\p{L}]+/u));
  const has: Has = (...names) => names.some((name) => words.has(name));
  const service = (model?.provider ?? '').toLowerCase();
  const servedBy: Has = (...names) => names.some((name) => service.includes(name));

  if (has('claude', 'fable', 'mythos', 'opus', 'sonnet', 'haiku')) return claude(has);
  if (has('gpt', 'codex', 'astra', 'sol', 'terra', 'luna')) return gpt(has);
  if (has('gemini', 'gemma')) return gemini(has);
  if (servedBy('claude', 'anthropic')) return claude(has);
  if (servedBy('codex', 'openai')) return gpt(has);
  // `google` and `vertex` are what Koda calls the services that Nocthly calls `gemini`.
  if (servedBy('gemini', 'antigravity', 'google', 'vertex')) return gemini(has);
  return effect('ripple', '#101114', '#1C1E24', '#FFFFFF');
}

/** `ultra` hands parts of the work to helpers (L04 §5.6): the same colours, and another drawing. */
export function ultraEffect({ ground, lights }: EffortEffect): EffortEffect {
  return { pattern: 'swarm', ground, lights };
}
