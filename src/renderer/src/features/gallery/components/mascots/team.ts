import type { AgentMood, MascotSpec } from '@/domain';

/** The seven agents of the mock workspace (same specs as the fixtures). */
export const team: { name: string; mascot: MascotSpec; mood: AgentMood }[] = [
  {
    name: 'Nova',
    mascot: { seed: 'nova', shape: 'diamond', hue: 'tangerine', accessory: 'crown' },
    mood: 'working',
  },
  {
    name: 'Rune',
    mascot: { seed: 'rune', shape: 'square', hue: 'moss', accessory: 'beanie' },
    mood: 'waiting',
  },
  {
    name: 'Echo',
    mascot: { seed: 'echo', shape: 'drop', hue: 'sky', accessory: 'glasses' },
    mood: 'idle',
  },
  {
    name: 'Juno',
    mascot: { seed: 'juno', shape: 'cloud', hue: 'iris', accessory: 'monocle' },
    mood: 'success',
  },
  {
    name: 'Pixel',
    mascot: { seed: 'pixel', shape: 'star', hue: 'orchid', accessory: 'earring' },
    mood: 'error',
  },
  {
    name: 'Sage',
    mascot: { seed: 'sage', shape: 'capsule', hue: 'lagoon', accessory: 'scarf' },
    mood: 'sleeping',
  },
  {
    name: 'Bolt',
    mascot: { seed: 'bolt', shape: 'bean', hue: 'coral', accessory: 'headphones' },
    mood: 'thinking',
  },
];
